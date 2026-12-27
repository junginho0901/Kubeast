"""
Database models and session management
"""
from datetime import UTC, datetime, timedelta
from typing import Any, Callable, Dict, List, Optional, Sequence
from sqlalchemy import func
from sqlalchemy import Column, String, DateTime, Text, JSON, Integer, ForeignKey, Boolean, UniqueConstraint
from sqlalchemy.orm import declarative_base, relationship
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
import asyncio
import logging

logger = logging.getLogger(__name__)

Base = declarative_base()


def utcnow() -> datetime:
    """현재 UTC 시각(naive) — DateTime 컬럼이 timezone 없이 저장된다."""
    return datetime.now(UTC).replace(tzinfo=None)


class Session(Base):
    """대화 세션"""
    __tablename__ = "sessions"
    
    id = Column(String, primary_key=True)
    user_id = Column(String, nullable=False, default="default")
    cluster_id = Column(String, nullable=True)  # step 13: per-cluster scope
    title = Column(String, nullable=False)
    created_at = Column(DateTime, nullable=False, default=utcnow)
    updated_at = Column(DateTime, nullable=False, default=utcnow, onupdate=utcnow)
    
    # Relationships
    messages = relationship("Message", back_populates="session", cascade="all, delete-orphan")
    context = relationship("SessionContext", back_populates="session", uselist=False, cascade="all, delete-orphan")


class Message(Base):
    """대화 메시지"""
    __tablename__ = "messages"
    
    id = Column(Integer, primary_key=True, autoincrement=True)
    session_id = Column(String, ForeignKey("sessions.id"), nullable=False)
    role = Column(String, nullable=False)  # user, assistant, tool
    content = Column(Text, nullable=False)
    tool_calls = Column(JSON, nullable=True)  # Function calling 정보
    # The answered turn's token usage (00018): prompt/completion/cached tokens, model calls, model
    usage = Column(JSON, nullable=True)
    created_at = Column(DateTime, nullable=False, default=utcnow)
    
    # Relationships
    session = relationship("Session", back_populates="messages")


class SessionContext(Base):
    """세션 컨텍스트 (Tool 실행 상태 저장)"""
    __tablename__ = "session_contexts"
    
    id = Column(Integer, primary_key=True, autoincrement=True)
    session_id = Column(String, ForeignKey("sessions.id"), nullable=False, unique=True)
    state = Column(JSON, nullable=False, default=dict)  # Tool 실행 상태
    cache = Column(JSON, nullable=False, default=dict)  # 조회 결과 캐시
    updated_at = Column(DateTime, nullable=False, default=utcnow, onupdate=utcnow)
    
    # Relationships
    session = relationship("Session", back_populates="context")


class ToolApproval(Base):
    """AI 쓰기 툴 승인 요청 (H2). 모델이 고른 쓰기 툴은 여기 pending 으로 남고,
    사용자가 승인해야 저장된 인자 그대로 실행된다."""
    __tablename__ = "tool_approvals"

    id = Column(String, primary_key=True)
    session_id = Column(String, ForeignKey("sessions.id"), nullable=False)
    user_id = Column(String, nullable=False)
    user_email = Column(String, nullable=True)
    cluster = Column(String, nullable=False)
    tool = Column(String, nullable=False)
    args = Column(JSON, nullable=False, default=dict)
    status = Column(String, nullable=False, default="pending")  # pending|approved|executed|failed|rejected|expired
    result = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=False, default=utcnow)
    expires_at = Column(DateTime, nullable=False)
    decided_at = Column(DateTime, nullable=True)


# An approved call's run is over this long after its approval, whichever ai-service runs it: tool-server takes the call
# while its token lasts (120 s, approval_token.sign) and answers within 60 s (tool_server_client); the rest is room for
# the database writes after the run and for the clocks of two servers.
APPROVED_RUN_LIMIT_SECONDS = 600
INTERRUPTED_RESULT = (
    "interrupted: ai-service stopped before this run's outcome was written, so whether it changed the cluster is not "
    "known; check the cluster before asking again"
)
# An approved call closed without running because its ai.tool.approve row could not be stored (fail-closed).
AUDIT_UNAVAILABLE_RESULT = "audit unavailable"
# A pending card of the dashboards builder that a newer card of the same chat replaced (dashboard_builder.supersede):
# it ended expired and can no longer be approved.
SUPERSEDED_RESULT = "replaced by a newer plan"
# The sentences ai-service itself writes into tool_approvals.result, by the catalog key the screen words them with
# (aiChat.approval.result.<key>); any other result is the tool's own output and has no key.
APPROVAL_RESULT_KEYS = {INTERRUPTED_RESULT: "interrupted", AUDIT_UNAVAILABLE_RESULT: "audit_unavailable",
                        SUPERSEDED_RESULT: "superseded"}


def late_result_note(status: str) -> str:
    """The sentence above the output of a run ("executed" or "failed") that came back after its approval was ended as
    interrupted: that result is this sentence, a blank line and the tool's output."""
    return (f"{status} after this approval was ended as interrupted: the run took longer than "
            f"{APPROVED_RUN_LIMIT_SECONDS // 60} minutes.")


# Read from a result's first paragraph, by the same catalog.
LATE_RESULT_KEYS = {late_result_note("executed"): "late_executed", late_result_note("failed"): "late_failed"}


def approval_result_key(result: Optional[str]) -> str:
    """The catalog key of a stored approval result, or "" for a tool's output. Rows stored before the key existed hold
    the same sentences, so they read the same way."""
    text = result or ""
    if text in APPROVAL_RESULT_KEYS:
        return APPROVAL_RESULT_KEYS[text]
    return LATE_RESULT_KEYS.get(text.split("\n\n", 1)[0], "")


class ModelConfig(Base):
    """모델 설정 (DB 기반)"""
    __tablename__ = "model_configs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String, nullable=False, unique=True)
    provider = Column(String, nullable=False, default="openai")
    model = Column(String, nullable=False)
    base_url = Column(String, nullable=True)

    # API key is never stored; this names the ai-service env var holding it
    api_key_env = Column(String, nullable=True)

    # Legacy K8s Secret ref (kept for backward compat)
    api_key_secret_name = Column(String, nullable=True)
    api_key_secret_key = Column(String, nullable=True)

    extra_headers = Column(JSON, nullable=False, default=dict)
    tls_verify = Column(Boolean, nullable=False, default=True)
    # 자체 서명 HTTPS 로컬 엔드포인트용 CA 인증서(PEM). 비어 있으면 시스템 CA 사용.
    ca_cert = Column(String, nullable=True)
    # 생성 옵션(temperature, top_p, seed, num_ctx ...) — 매 요청에 주입.
    # 로컬/셀프호스트(Ollama 등) 모델 튜닝용. kagent 의 ollama.options 와 동일 목적.
    options = Column(JSON, nullable=True)
    enabled = Column(Boolean, nullable=False, default=True)
    is_default = Column(Boolean, nullable=False, default=False)
    # "default" or "economy" — the cheaper model history summaries and the floating assistant use (00017)
    tier = Column(String, nullable=False, default="default", server_default="default")
    # Size of the model's context window in tokens, null when not set (00041)
    context_tokens = Column(Integer, nullable=True)

    created_at = Column(DateTime, nullable=False, default=utcnow)
    updated_at = Column(DateTime, nullable=False, default=utcnow, onupdate=utcnow)


class ModelUse(Base):
    """The model config an administrator chose for a use (00034_model_uses.sql, app/services/model_uses.py)."""
    __tablename__ = "model_uses"

    use_name = Column(String, primary_key=True)
    config_id = Column(Integer, ForeignKey("model_configs.id", ondelete="CASCADE"), nullable=False)


class ModelFallback(Base):
    """A config tried after another one's provider fails (00041_model_fallbacks.sql); lower position is tried first."""
    __tablename__ = "model_fallbacks"
    __table_args__ = (UniqueConstraint("config_id", "fallback_id", name="model_fallbacks_distinct"),)

    config_id = Column(Integer, ForeignKey("model_configs.id", ondelete="CASCADE"), primary_key=True)
    position = Column(Integer, primary_key=True)
    fallback_id = Column(Integer, ForeignKey("model_configs.id", ondelete="CASCADE"), nullable=False)


class AiAnswerFeedback(Base):
    """A person's good (up) or bad (down) mark on an answer; never sent to a model (00039_ai_answer_feedback.sql)."""
    __tablename__ = "ai_answer_feedback"

    message_id = Column(Integer, ForeignKey("messages.id", ondelete="CASCADE"), primary_key=True)
    user_id = Column(String, primary_key=True)
    value = Column(String, nullable=False)
    note = Column(Text, nullable=False, default="")
    model = Column(String, nullable=False, default="")
    created_at = Column(DateTime, nullable=False, default=utcnow)
    updated_at = Column(DateTime, nullable=False, default=utcnow, onupdate=utcnow)


class AlertIncident(Base):
    """Alerts of one cluster grouped as one problem (00040_alert_incidents.sql)."""
    __tablename__ = "alert_incidents"

    id = Column(String, primary_key=True)
    cluster = Column(String, nullable=False)
    title = Column(String, nullable=False, default="")
    state = Column(String, nullable=False, default="open", server_default="open")
    created_by = Column(String, nullable=False, default="")
    created_at = Column(DateTime, nullable=False, default=utcnow)
    updated_at = Column(DateTime, nullable=False, default=utcnow, onupdate=utcnow)
    resolved_at = Column(DateTime, nullable=True)


class AlertInvestigation(Base):
    """Alert → AI investigation (services/pkg/dbmigrate 00014_alert_investigations.sql)."""
    __tablename__ = "alert_investigations"

    id = Column(String, primary_key=True)
    cluster = Column(String, nullable=False)
    fingerprint = Column(String, nullable=False)
    alertname = Column(String, nullable=False, default="")
    severity = Column(String, nullable=False, default="")
    namespace = Column(String, nullable=False, default="")
    status = Column(String, nullable=False)
    skip_reason = Column(String, nullable=False, default="")
    labels = Column(JSON, nullable=False, default=dict)
    annotations = Column(JSON, nullable=False, default=dict)
    starts_at = Column(DateTime, nullable=True)
    generator_url = Column(Text, nullable=False, default="")
    alertmanager_url = Column(Text, nullable=False, default="")
    group_key = Column(Text, nullable=False, default="")
    received_at = Column(DateTime, nullable=False, default=utcnow)
    started_at = Column(DateTime, nullable=True)
    finished_at = Column(DateTime, nullable=True)
    repeat_count = Column(Integer, nullable=False, default=1)
    last_seen_at = Column(DateTime, nullable=False, default=utcnow)
    provider = Column(String, nullable=False, default="")
    model = Column(String, nullable=False, default="")
    prompt_tokens = Column(Integer, nullable=True)
    completion_tokens = Column(Integer, nullable=True)
    total_tokens = Column(Integer, nullable=True)
    iterations = Column(Integer, nullable=False, default=0)
    tool_calls = Column(JSON, nullable=False, default=list)
    report = Column(Text, nullable=False, default="")
    error = Column(Text, nullable=False, default="")
    # the email of the person who asked for it in the Alerts inbox, "" when the webhook queued it (00021)
    requested_by = Column(String, nullable=False, default="")
    # times a stopping ai-service put it back in the queue; a second stop ends it failed (00029)
    stop_requeues = Column(Integer, nullable=False, default=0, server_default="0")
    # what the server read of the report's rca block and the hypothesis ledger, null with both
    # features.alertInvestigation.evidenceCheck and ledger off (00031, investigation/result.py)
    result = Column(JSON, nullable=True)
    # what the alerted workload's author declared, read as the run started; null with serviceKnowledge off or nothing
    # declared (00065, investigation/service_context.py)
    service_context = Column(JSON, nullable=True)


class AlertInboxItem(Base):
    """One alert Alertmanager sent, firing or resolved, with Kubeast's handling marks (00020_alert_inbox.sql)."""
    __tablename__ = "alert_inbox"
    __table_args__ = (UniqueConstraint("cluster", "fingerprint", "starts_at", name="alert_inbox_alert"),)

    id = Column(String, primary_key=True)
    cluster = Column(String, nullable=False)
    fingerprint = Column(String, nullable=False)
    starts_at = Column(DateTime, nullable=False)
    alertname = Column(String, nullable=False, default="")
    severity = Column(String, nullable=False, default="")
    namespace = Column(String, nullable=False, default="")
    labels = Column(JSON, nullable=False, default=dict)
    annotations = Column(JSON, nullable=False, default=dict)
    state = Column(String, nullable=False)
    resolved_at = Column(DateTime, nullable=True)
    first_received_at = Column(DateTime, nullable=False, default=utcnow)
    last_received_at = Column(DateTime, nullable=False, default=utcnow)
    received_count = Column(Integer, nullable=False, default=1)
    generator_url = Column(Text, nullable=False, default="")
    alertmanager_url = Column(Text, nullable=False, default="")
    receiver = Column(String, nullable=False, default="")
    group_key = Column(Text, nullable=False, default="")
    # who sent it: "webhook" or Kubeast's own engine (00062)
    source = Column(String, nullable=False, default="webhook", server_default="webhook")
    acked_by = Column(String, nullable=False, default="")
    acked_at = Column(DateTime, nullable=True)
    assignee = Column(String, nullable=False, default="")
    note = Column(Text, nullable=False, default="")
    note_by = Column(String, nullable=False, default="")
    note_at = Column(DateTime, nullable=True)
    done_by = Column(String, nullable=False, default="")
    done_at = Column(DateTime, nullable=True)
    # the incident the alert was grouped into, and how: "", "auto", "suggested" or "accepted" (00040)
    incident_id = Column(String, ForeignKey("alert_incidents.id", ondelete="SET NULL"), nullable=True)
    incident_state = Column(String, nullable=False, default="", server_default="")


class ClaudeCodeSlot(Base):
    """One install-wide Claude Code slot (00027_claude_code_slots.sql): owner '' is free (app/services/claude_code_slots.py)."""
    __tablename__ = "claude_code_slots"

    lane = Column(String, primary_key=True)
    slot = Column(Integer, primary_key=True)
    owner = Column(String, nullable=False, default="", server_default="")
    heartbeat_at = Column(DateTime(timezone=True), nullable=True)


# Schema version this build needs — the newest file in
# services/pkg/dbmigrate/migrations (goose records it in goose_db_version).
REQUIRED_SCHEMA_VERSION = 68


async def read_schema_version(engine) -> int:
    """Applied goose version, 0 when the version table does not exist yet."""
    from sqlalchemy import text

    async with engine.connect() as conn:
        exists = (await conn.execute(text(
            "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'goose_db_version')"
        ))).scalar()
        if not exists:
            return 0
        row = (await conn.execute(text(
            "SELECT version_id FROM goose_db_version WHERE is_applied ORDER BY id DESC LIMIT 1"
        ))).scalar()
        return int(row or 0)


async def wait_for_schema(engine, required: int, timeout_seconds: float = 60.0, poll_seconds: float = 2.0) -> int:
    """Block until the database is at least at `required`; raise after the timeout."""
    import asyncio
    import time

    deadline = time.monotonic() + timeout_seconds
    while True:
        try:
            version = await read_schema_version(engine)
            error = None
        except Exception as exc:  # DB may still be starting
            version, error = 0, exc
        if error is None and version >= required:
            return version
        if time.monotonic() >= deadline:
            if error is not None:
                raise RuntimeError(f"schema version check failed: {error}") from error
            raise RuntimeError(
                f"schema version {required} required, database is at {version} — run the auth-service migrations first"
            )
        print(f"[DB] waiting for schema version {required} (current {version}, err={error})", flush=True)
        await asyncio.sleep(poll_seconds)


class DatabaseService:
    """데이터베이스 서비스"""
    
    def __init__(self, database_url: str = None):
        import os
        if database_url is None:
            database_url = os.getenv("DATABASE_URL", "sqlite+aiosqlite:///./kubeast.db")
        
        self.database_url = database_url
        # sslmode / sslrootcert are libpq parameters (shared URL with the Go
        # services); asyncpg needs them as an `ssl` connect argument instead.
        engine_url, connect_args, pool = database_url, {}, {}
        session_statements: list[str] = []
        if "postgresql" in database_url:
            from app.db_session import pool_args, statements
            from app.db_ssl import split_ssl_params

            engine_url, connect_args = split_ssl_params(database_url)
            pool = pool_args()
            session_statements = statements()
        # pool_pre_ping: a pooled connection that died with a Postgres restart
        # is replaced on checkout instead of surfacing as "connection is
        # closed" on the first request after the database is back.
        # hide_parameters: a failed statement's error goes to the log without the values it held.
        self.engine = create_async_engine(engine_url, echo=False, hide_parameters=True, pool_pre_ping=True, connect_args=connect_args, **pool)
        # The most connections the pool may hold (DB_POOL_MAX_AI), for kubeast_db_pool_max_connections; None for sqlite.
        self.pool_max = sum(pool.values()) if pool else None
        # The session limits (app/db_session.py), SET on each new connection.
        self.on_connect = None
        if session_statements:
            from sqlalchemy import event

            from app.db_session import on_connect

            self.on_connect = on_connect(session_statements)
            event.listen(self.engine.sync_engine, "connect", self.on_connect)
        self.async_session = async_sessionmaker(
            self.engine,
            class_=AsyncSession,
            expire_on_commit=False
        )
    
    async def init_db(self):
        """Make sure the schema this build needs is present.

        Postgres: the schema is owned by auth-service (services/pkg/dbmigrate,
        goose); no DDL runs here — wait for the required version and fail with
        a clear message if it does not arrive. sqlite (local dev, tests): the
        ORM models create the tables.
        """
        if "postgresql" not in str(self.database_url):
            async with self.engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            return
        await wait_for_schema(self.engine, REQUIRED_SCHEMA_VERSION)
    
    async def create_session(self, session_id: str, user_id: str = "default", title: str = "New Chat") -> Session:
        """새 세션 생성"""
        async with self.async_session() as db:
            session = Session(
                id=session_id,
                user_id=user_id,
                title=title
            )
            # 초기 컨텍스트 생성
            context = SessionContext(
                session_id=session_id,
                state={},
                cache={}
            )
            db.add(session)
            db.add(context)
            await db.commit()
            await db.refresh(session)
            return session
    
    async def get_session(self, session_id: str) -> Optional[Session]:
        """세션 조회"""
        async with self.async_session() as db:
            from sqlalchemy import select
            result = await db.execute(
                select(Session).where(Session.id == session_id)
            )
            return result.scalar_one_or_none()
    
    async def update_session_title(self, session_id: str, title: str):
        """세션 제목 업데이트"""
        async with self.async_session() as db:
            from sqlalchemy import update
            await db.execute(
                update(Session)
                .where(Session.id == session_id)
                .values(title=title, updated_at=utcnow())
            )
            await db.commit()
    
    async def add_message(
        self,
        session_id: str,
        role: str,
        content: str,
        tool_calls: Optional[List[Dict]] = None,
        usage: Optional[Dict] = None,
    ) -> Message:
        """메시지 추가"""
        async with self.async_session() as db:
            message = Message(
                session_id=session_id,
                role=role,
                content=content,
                tool_calls=tool_calls,
                usage=usage,
            )
            db.add(message)
            await self._reports_after(db, message)
            
            # 세션 updated_at 갱신
            from sqlalchemy import update
            await db.execute(
                update(Session)
                .where(Session.id == session_id)
                .values(updated_at=utcnow())
            )
            
            await db.commit()
            await db.refresh(message)
            return message
    
    async def add_answer(
        self,
        session_id: str,
        asked: tuple,
        content: str,
        tool_calls: Optional[List[Dict]] = None,
        usage: Optional[Dict] = None,
    ) -> Optional[Message]:
        """An answer to `asked`, the question's (message id, text), saved only while that question is the conversation's
        newest message, a card's run report or rejection (usage ran, rejected) apart: one decided while the answer was
        being written is saved first and dated after the answer here (_reports_after). None when it is not. The session's row is locked for the look and the insert, as
        session-service's AddAnswer locks it, so the page's save and this one cannot both go in."""
        from sqlalchemy import select, update

        question_id, question = asked
        async with self.async_session() as db:
            # FOR NO KEY UPDATE: an insert of another message is not held up by its foreign key's lock
            await db.execute(select(Session.id).where(Session.id == session_id).with_for_update(key_share=True))
            rows = (await db.execute(
                select(Message.id, Message.role, Message.content, Message.usage)
                .where(Message.session_id == session_id)
                .order_by(Message.created_at.desc(), Message.id.desc())
                .limit(20)
            )).all()
            newest = next((row for row in rows if not (row.role == "assistant" and isinstance(row.usage, dict)
                                                       and ("ran" in row.usage or "rejected" in row.usage))), None)
            if newest is None or newest.role != "user":
                return None
            if newest.id != question_id if question_id is not None else newest.content != question:
                return None
            message = Message(session_id=session_id, role="assistant", content=content, tool_calls=tool_calls, usage=usage)
            db.add(message)
            await self._reports_after(db, message)
            await db.execute(update(Session).where(Session.id == session_id).values(updated_at=utcnow()))
            await db.commit()
            return message

    async def _reports_after(self, db, answer: Message) -> None:
        """A card decided while its answer was still being written has its run's report, or the rejection, saved first, so
        "executed" read above "awaits your approval". That message is dated just after the answer that asked for it."""
        from sqlalchemy import select

        if not isinstance(answer.tool_calls, list):
            return
        asked = {tc.get("approval_id") for tc in answer.tool_calls
                 if isinstance(tc, dict) and tc.get("approval_id") and not tc.get("approval_status")}
        if answer.role != "assistant" or not asked:
            return
        await db.flush()
        rows = (await db.execute(
            select(Message)
            .where(Message.session_id == answer.session_id, Message.role == "assistant", Message.id < answer.id)
            .order_by(Message.id.desc()).limit(20)
        )).scalars().all()
        moved = 0
        for row in reversed(rows):
            first = row.tool_calls[0] if isinstance(row.tool_calls, list) and row.tool_calls else None
            about = first.get("approval_id") if isinstance(first, dict) and first.get("approval_status") else (row.usage or {}).get("rejected")
            if about in asked:
                moved += 1
                row.created_at = answer.created_at + timedelta(microseconds=moved)

    async def get_messages(self, session_id: str, limit: int = 100) -> List[Message]:
        """메시지 목록 조회"""
        async with self.async_session() as db:
            from sqlalchemy import select
            result = await db.execute(
                select(Message)
                .where(Message.session_id == session_id)
                # 최신 메시지부터 limit 만큼 가져온 뒤(내림차순), 이후 로직에서 자연스럽게 읽히도록 다시 오름차순으로 반환한다.
                .order_by(Message.created_at.desc(), Message.id.desc())
                .limit(limit)
            )
            messages = list(result.scalars().all())
            messages.reverse()
            return messages

    async def get_context(self, session_id: str) -> Optional[SessionContext]:
        """세션 컨텍스트 조회"""
        async with self.async_session() as db:
            from sqlalchemy import select
            result = await db.execute(
                select(SessionContext).where(SessionContext.session_id == session_id)
            )
            return result.scalar_one_or_none()
    
    async def update_context(self, session_id: str, state: Dict = None, cache: Dict = None):
        """세션 컨텍스트 업데이트"""
        async with self.async_session() as db:
            from sqlalchemy import update
            
            updates = {"updated_at": utcnow()}
            if state is not None:
                updates["state"] = state
            if cache is not None:
                updates["cache"] = cache
            
            await db.execute(
                update(SessionContext)
                .where(SessionContext.session_id == session_id)
                .values(**updates)
            )
            await db.commit()

    # ===== Model Configs =====
    async def list_model_configs(self, enabled_only: bool = False) -> List[ModelConfig]:
        async with self.async_session() as db:
            from sqlalchemy import select
            query = select(ModelConfig)
            if enabled_only:
                query = query.where(ModelConfig.enabled.is_(True))
            query = query.order_by(ModelConfig.is_default.desc(), ModelConfig.updated_at.desc())
            result = await db.execute(query)
            return list(result.scalars().all())

    async def get_model_config(self, config_id: int) -> Optional[ModelConfig]:
        async with self.async_session() as db:
            from sqlalchemy import select
            result = await db.execute(
                select(ModelConfig).where(ModelConfig.id == config_id)
            )
            return result.scalar_one_or_none()

    @staticmethod
    def active_model_config_query():
        """The chat's model: the default one, else a default-tier one, else the newest enabled."""
        from sqlalchemy import select
        return (
            select(ModelConfig)
            .where(ModelConfig.enabled.is_(True))
            .order_by(ModelConfig.is_default.desc(), (ModelConfig.tier == "economy").asc(),
                      ModelConfig.updated_at.desc())
            .limit(1)
        )

    async def get_active_model_config(self) -> Optional[ModelConfig]:
        async with self.async_session() as db:
            result = await db.execute(self.active_model_config_query())
            return result.scalar_one_or_none()

    async def get_economy_model_config(self) -> Optional[ModelConfig]:
        """The newest enabled economy-tier config (history summaries, the floating assistant), or None."""
        async with self.async_session() as db:
            from sqlalchemy import select
            result = await db.execute(
                select(ModelConfig)
                .where(ModelConfig.enabled.is_(True), ModelConfig.tier == "economy")
                .order_by(ModelConfig.updated_at.desc())
                .limit(1)
            )
            return result.scalar_one_or_none()

    async def get_model_uses(self) -> Dict[str, ModelConfig]:
        """The config an administrator chose for each use that has a choice, a disabled config too (app/services/model_uses.py)."""
        async with self.async_session() as db:
            return await self.read_model_uses(db)

    @staticmethod
    async def read_model_uses(session) -> Dict[str, ModelConfig]:
        from sqlalchemy import select
        rows = await session.execute(
            select(ModelUse.use_name, ModelConfig).join(ModelConfig, ModelConfig.id == ModelUse.config_id)
        )
        return {use: config for use, config in rows.all()}

    async def set_model_use(self, use: str, config_id: Optional[int]) -> bool:
        """Chooses the config of a use, or takes the choice away (None). False when that config is not there (any more)."""
        async with self.async_session() as db:
            from sqlalchemy import delete, text
            from sqlalchemy.exc import IntegrityError
            if config_id is None:
                await db.execute(delete(ModelUse).where(ModelUse.use_name == use))
                await db.commit()
                return True
            try:
                # one statement: two administrators choosing at once leave one row, and a config that is gone none
                result = await db.execute(
                    text("INSERT INTO model_uses (use_name, config_id) SELECT :use, id FROM model_configs WHERE id = :config_id "
                         "ON CONFLICT (use_name) DO UPDATE SET config_id = EXCLUDED.config_id"),
                    {"use": use, "config_id": config_id},
                )
                await db.commit()
            except IntegrityError:  # deleted between the read and the write
                return False
            return result.rowcount == 1

    async def get_model_fallbacks(self, config_id: int) -> List[ModelConfig]:
        """The configs tried after this one's provider fails, in order (app/services/ai/model_fallback.py)."""
        async with self.async_session() as db:
            from sqlalchemy import select
            rows = await db.execute(
                select(ModelConfig).join(ModelFallback, ModelFallback.fallback_id == ModelConfig.id)
                .where(ModelFallback.config_id == config_id).order_by(ModelFallback.position)
            )
            return list(rows.scalars().all())

    async def list_model_fallback_ids(self) -> Dict[int, List[int]]:
        """Every config's list as ids, in order; a config with no list is not in it."""
        async with self.async_session() as db:
            from sqlalchemy import select
            rows = await db.execute(
                select(ModelFallback.config_id, ModelFallback.fallback_id).order_by(ModelFallback.config_id, ModelFallback.position)
            )
            out: Dict[int, List[int]] = {}
            for config_id, fallback_id in rows.all():
                out.setdefault(config_id, []).append(fallback_id)
            return out

    async def set_model_fallbacks(self, config_id: int, fallback_ids: List[int]) -> bool:
        """Replaces the config's list in one transaction. False when it or a config of the list is not there (any more)."""
        async with self.async_session() as db:
            from sqlalchemy import delete, select
            from sqlalchemy.exc import IntegrityError
            if config_id in fallback_ids:  # the table's check constraint says so too; a database made without it must not differ
                return False
            wanted = {config_id, *fallback_ids}
            found = (await db.execute(select(ModelConfig.id).where(ModelConfig.id.in_(wanted)))).scalars().all()
            if len(set(found)) != len(wanted):
                return False
            try:
                await db.execute(delete(ModelFallback).where(ModelFallback.config_id == config_id))
                for position, fallback_id in enumerate(fallback_ids):
                    db.add(ModelFallback(config_id=config_id, position=position, fallback_id=fallback_id))
                await db.commit()
            except IntegrityError:  # deleted between the read and the write, or listed twice
                await db.rollback()
                return False
            return True

    # ---- tool approvals (H2) ----

    async def create_tool_approval(
        self,
        *,
        session_id: str,
        user_id: str,
        user_email: Optional[str],
        cluster: str,
        tool: str,
        args: Dict[str, Any],
        ttl_seconds: int = 600,
    ) -> ToolApproval:
        import uuid
        from datetime import timedelta

        await self._expire_waiting_tool_approvals()
        await self.close_interrupted_tool_approvals()
        async with self.async_session() as db:
            row = ToolApproval(
                id=uuid.uuid4().hex,
                session_id=session_id,
                user_id=user_id,
                user_email=user_email,
                cluster=cluster,
                tool=tool,
                args=args or {},
                status="pending",
                expires_at=utcnow() + timedelta(seconds=ttl_seconds),
            )
            db.add(row)
            await db.commit()
            await db.refresh(row)
            return row

    async def _expire_waiting_tool_approvals(self, limit: int = 50) -> None:
        """Calls nobody decided in time can no longer run, so their arguments stay only masked. A card opened later does
        this too; here those no one opens again get there. A failure here must not stop the new call."""
        from sqlalchemy import select

        from app.services.audit_target import kept_tool_args

        try:
            async with self.async_session() as db:
                now = utcnow()
                rows = await db.execute(
                    select(ToolApproval).where(ToolApproval.status == "pending", ToolApproval.expires_at < now).limit(limit)
                )
                for row in rows.scalars().all():
                    row.status, row.decided_at, row.args = "expired", now, kept_tool_args(row.args)
                await db.commit()
        except Exception as e:
            logger.warning("tool approvals: could not expire waiting calls: %s", e.__class__.__name__)

    async def supersede_tool_approvals(self, *, session_id: str, user_id: str, keep_id: str, tool: str,
                                       dashboard_id: Optional[str] = None) -> List[str]:
        """The pending cards of this conversation and person that a newer card (keep_id) replaces: the same tool and the
        same target as the newer card's own arguments (dashboard_builder.card_target: a create's name, else title, in its
        folder; a change's dashboard), and with dashboard_id the same dashboard (args id, read without case). A card of
        another target is left waiting. Each ends expired with SUPERSEDED_RESULT and a masked copy of its arguments, as a
        card nobody decided in time does; one decided meanwhile is left as it is. Returns the ids it ended, oldest first."""
        from sqlalchemy import select

        from app.services.ai.dashboard_builder import card_target
        from app.services.audit_target import kept_tool_args

        keep = await self.get_tool_approval(keep_id)
        target = card_target(tool, keep.args if keep is not None else None)
        if target is None:
            return []
        async with self.async_session() as db:
            rows = (await db.execute(
                select(ToolApproval).where(
                    ToolApproval.session_id == session_id, ToolApproval.user_id == user_id, ToolApproval.status == "pending",
                    ToolApproval.tool == tool, ToolApproval.id != keep_id,
                ).order_by(ToolApproval.created_at)
            )).scalars().all()
        ended = []
        for row in rows:
            if dashboard_id is not None and str((row.args or {}).get("id") or "").lower() != dashboard_id.lower():
                continue
            if card_target(tool, row.args) != target:
                continue
            moved = await self.transition_tool_approval(row.id, "pending", status="expired", result=SUPERSEDED_RESULT,
                                                        decided_at=utcnow(), args=kept_tool_args(row.args))
            if moved is not None:
                ended.append(row.id)
        return ended

    async def close_interrupted_tool_approvals(self, approval_id: Optional[str] = None, limit: int = 50) -> int:
        """Approved calls whose run never wrote its outcome, because the ai-service running it stopped (out of memory, a
        lost node, a shutdown whose own close of the run did not finish: close_cut_tool_approval), end failed with a
        masked copy of their arguments and an ai.tool.interrupt row. Only past APPROVED_RUN_LIMIT_SECONDS, so no server ends a run another is still on.
        The row moves and its audit row is written in one transaction: the UPDATE holds the row, so of two servers one
        ends it and writes the row, and with AUDIT_FAIL_CLOSED an audit row that cannot be stored leaves the approval
        approved for a later sweep (with it off the row is ended and the audit row written after, as elsewhere).
        approval_id: that one only. A new card and an opened card do this, and the first database use of the process.
        A failure here must not stop them. Returns how many it ended."""
        from datetime import timedelta

        from sqlalchemy import select

        from app.services import audit_writer

        strict = audit_writer.fail_closed_enabled()
        ended = 0
        try:
            if strict and not (await audit_writer.audit_ready())[0]:
                return 0  # no row could be written now
            query = select(ToolApproval).where(
                ToolApproval.status == "approved",
                ToolApproval.decided_at < utcnow() - timedelta(seconds=APPROVED_RUN_LIMIT_SECONDS),
            )
            if approval_id is not None:
                query = query.where(ToolApproval.id == approval_id)
            async with self.async_session() as db:
                rows = (await db.execute(query.order_by(ToolApproval.decided_at).limit(limit))).scalars().all()
            for row in rows:
                ended += await self._end_interrupted(row, strict, "interrupted")
        except Exception as e:
            logger.warning("tool approvals: could not end interrupted runs: %s", e.__class__.__name__)
        return ended

    async def close_cut_tool_approval(self, approval_id: str) -> bool:
        """The run of approval_id was cut on this server (the shutdown cancelled its request, app.services.approval_runs):
        it ends now, as close_interrupted_tool_approvals ends one past APPROVED_RUN_LIMIT_SECONDS, with end_reason
        shutdown. A row the run's own end, another server or a deleted conversation moved first is left as it is.
        Returns whether it ended it."""
        from app.services import audit_writer

        row = await self.get_tool_approval(approval_id)
        if row is None or row.status != "approved":
            return False
        return await self._end_interrupted(row, audit_writer.fail_closed_enabled(), "shutdown")

    async def _end_interrupted(self, row: ToolApproval, strict: bool, end_reason: str) -> bool:
        """Ends one approved row failed, masked, with its ai.tool.interrupt row, in one transaction (strict) or the
        row first and its audit row after. The row says what the run was asked to do, as ai.tool.execute does."""
        from sqlalchemy import update

        from app.services import audit_writer
        from app.services.audit_target import ToolTarget, kept_tool_args, tool_target, write_tool_input

        args = dict(row.args or {})
        try:
            target = tool_target(row.tool, args)
        except Exception:
            target = ToolTarget("tool", row.tool, None, None)
        try:
            tool_input = write_tool_input(row.tool, args)
        except Exception:
            tool_input = {}
        record = dict(
            action="ai.tool.interrupt", actor_user_id="system", actor_email="system", cluster=row.cluster,
            target_type=target.type, target_id=target.id, namespace=target.namespace,
            after={"approval_id": row.id, "session_id": row.session_id, "cluster": row.cluster, "tool": row.tool,
                   "approved_by": row.user_id, "approved_by_email": row.user_email,
                   "approved_at": row.decided_at.isoformat() + "Z", "end_reason": end_reason, **tool_input},
        )
        async with self.engine.connect() as conn:
            await conn.begin()
            moved = await conn.execute(
                update(ToolApproval)
                .where(ToolApproval.id == row.id, ToolApproval.status == "approved")
                .values(status="failed", result=INTERRUPTED_RESULT, decided_at=utcnow(), args=kept_tool_args(args))
            )
            if moved.rowcount != 1:
                await conn.rollback()
                return False  # its run ended meanwhile, or another server ended it
            if not strict:
                await conn.commit()
            elif await audit_writer.write_audit(**record, conn=conn):
                await audit_writer.commit_row(conn, **record)  # mirrored to stdout once it has landed
            else:
                await conn.rollback()
                return False  # stays approved until a sweep can write the row
        if not strict:
            await audit_writer.write_audit(**record)
        return True

    async def end_tool_run(self, approval_id: str, from_status: str, record: Dict[str, Any], also: Sequence[Dict[str, Any]] = (),
                           **fields: Any) -> Optional[ToolApproval]:
        """An approved call's end: transition_tool_approval and its outcome row (record: write_audit's arguments) in one
        transaction, so a process stopped between the two leaves the approval approved, for the interrupted sweep, never
        ended with no outcome row. also: rows of the same run that go in that transaction after it (an exec's
        k8s.pod.exec). The call has run, so a row the audit table refuses does not hold the approval: it
        moves on its own and the rows are written after it, as failed writes when they fail again. None when the row no
        longer has from_status; nothing is written then. The ended row is read after the end's connection has gone back
        to the pool, so an end never waits for a second connection while it holds one."""
        from sqlalchemy import update

        from app.services import audit_writer

        rows = [record, *also]
        async with self.engine.connect() as conn:
            await conn.begin()
            moved = await conn.execute(
                update(ToolApproval).where(ToolApproval.id == approval_id, ToolApproval.status == from_status).values(**fields)
            )
            if moved.rowcount != 1:
                await conn.rollback()
                return None
            stored = True
            for row in rows:
                if not await audit_writer.write_audit(**row, conn=conn):
                    stored = False
                    break
            if stored:
                await audit_writer.commit_rows(conn, rows)  # mirrored to stdout once they have landed
            else:
                await conn.rollback()
        if stored:
            return await self.get_tool_approval(approval_id)
        ended = await self.transition_tool_approval(approval_id, from_status, **fields)
        if ended is not None:
            for row in rows:
                await audit_writer.write_audit(**row)
        return ended

    async def get_tool_approval(self, approval_id: str) -> Optional[ToolApproval]:
        async with self.async_session() as db:
            from sqlalchemy import select

            result = await db.execute(select(ToolApproval).where(ToolApproval.id == approval_id))
            return result.scalar_one_or_none()

    async def list_tool_approvals(self, session_id: str, user_id: str, pending_only: bool = True) -> List[ToolApproval]:
        async with self.async_session() as db:
            from sqlalchemy import select

            stmt = select(ToolApproval).where(
                ToolApproval.session_id == session_id, ToolApproval.user_id == user_id
            )
            if pending_only:
                stmt = stmt.where(ToolApproval.status == "pending")
            result = await db.execute(stmt.order_by(ToolApproval.created_at))
            return list(result.scalars().all())

    async def update_tool_approval(self, approval_id: str, **fields: Any) -> Optional[ToolApproval]:
        async with self.async_session() as db:
            from sqlalchemy import select

            result = await db.execute(select(ToolApproval).where(ToolApproval.id == approval_id))
            row = result.scalar_one_or_none()
            if row is None:
                return None
            for key, value in fields.items():
                setattr(row, key, value)
            await db.commit()
            await db.refresh(row)
            return row

    async def transition_tool_approval(self, approval_id: str, from_status: str, **fields: Any) -> Optional[ToolApproval]:
        """Move an approval out of `from_status` in one statement. Two callers
        racing on the same approval cannot both win: the UPDATE matches only
        while the row still has `from_status`, and the caller whose rowcount
        is 0 gets None."""
        async with self.async_session() as db:
            from sqlalchemy import select, update

            result = await db.execute(
                update(ToolApproval)
                .where(ToolApproval.id == approval_id, ToolApproval.status == from_status)
                .values(**fields)
            )
            if result.rowcount != 1:
                await db.rollback()
                return None
            await db.commit()
            return (await db.execute(select(ToolApproval).where(ToolApproval.id == approval_id))).scalar_one_or_none()

    async def create_model_config(self, data: Dict[str, Any]) -> ModelConfig:
        async with self.async_session() as db:
            from sqlalchemy import select, update
            # 중복 이름 방지
            exists = await db.execute(
                select(ModelConfig).where(ModelConfig.name == data.get("name"))
            )
            if exists.scalar_one_or_none():
                raise ValueError("Model config name already exists")

            config = ModelConfig(**data)
            db.add(config)
            # flush to assign auto-increment id before referencing it
            await db.flush()

            if config.is_default:
                await db.execute(
                    update(ModelConfig)
                    .where(ModelConfig.id != config.id)
                    .values(is_default=False)
                )

            await db.commit()
            await db.refresh(config)
            return config

    async def update_model_config(
        self, config_id: int, data: Dict[str, Any],
        settle: Optional[Callable[[ModelConfig, Dict[str, Any]], Dict[str, Any]]] = None,
    ) -> Optional[ModelConfig]:
        """`settle` turns `data` into what is stored, from the row as it is while no other update can change it."""
        async with self.async_session() as db:
            from sqlalchemy import select, update
            if self.engine.dialect.name == "sqlite":
                # sqlite ignores FOR UPDATE; a write first holds other writers off until this one ends
                await db.execute(update(ModelConfig).where(ModelConfig.id == config_id).values(id=ModelConfig.id))
            result = await db.execute(
                select(ModelConfig).where(ModelConfig.id == config_id).with_for_update(key_share=True)
            )
            config = result.scalar_one_or_none()
            if not config:
                return None
            if settle:
                data = settle(config, data)
            # the name is unique: another config's name is refused as on create, not left to the database's constraint
            if data.get("name") and data["name"] != config.name:
                taken = await db.execute(
                    select(ModelConfig).where(ModelConfig.name == data["name"], ModelConfig.id != config_id)
                )
                if taken.scalar_one_or_none():
                    raise ValueError("Model config name already exists")

            for key, value in data.items():
                setattr(config, key, value)

            if data.get("is_default") is True:
                await db.execute(
                    update(ModelConfig)
                    .where(ModelConfig.id != config.id)
                    .values(is_default=False)
                )

            await db.commit()
            await db.refresh(config)
            return config

    async def delete_model_config(self, config_id: int) -> bool:
        async with self.async_session() as db:
            from sqlalchemy import delete, select
            result = await db.execute(
                select(ModelConfig).where(ModelConfig.id == config_id)
            )
            config = result.scalar_one_or_none()
            if not config:
                return False
            # PostgreSQL's foreign key does this too; sqlite does not enforce it and may give the id to the next config
            await db.execute(delete(ModelUse).where(ModelUse.config_id == config_id))
            await db.execute(delete(ModelFallback).where(
                (ModelFallback.config_id == config_id) | (ModelFallback.fallback_id == config_id)))
            await db.delete(config)
            await db.commit()
            return True

    async def ensure_default_model_config(self):
        """Backward compat: create a default config only if none exist AND
        a direct OPENAI_API_KEY env var is available."""
        async with self.async_session() as db:
            from sqlalchemy import select
            import os
            result = await db.execute(select(func.count(ModelConfig.id)))
            count = int(result.scalar_one() or 0)
            if count > 0:
                return

            # Only create a default if an actual API key is in env
            api_key = (os.getenv("OPENAI_API_KEY") or "").strip()
            if not api_key or api_key == "change-me":
                print("[DB] Skipping default model config (no valid OPENAI_API_KEY)", flush=True)
                return

            from app.config import settings
            base_url = (settings.OPENAI_BASE_URL or "").strip() or None

            config = ModelConfig(
                name="default-openai",
                provider="openai",
                model=settings.OPENAI_MODEL,
                base_url=base_url,
                api_key_env="OPENAI_API_KEY",
                extra_headers={},
                tls_verify=True,
                enabled=True,
                is_default=True,
            )
            db.add(config)
            await db.commit()
            print(f"[DB] Created default model config: {config.model}", flush=True)


# 전역 데이터베이스 서비스 인스턴스
db_service: Optional[DatabaseService] = None
db_initialized: bool = False
# Approved runs a stopped ai-service left, from before this version too, are ended once at the first database use.
interrupted_checked: bool = False
# Requests that arrive together on a cold service share one initialisation (two
# sqlite create_all calls collide on "table already exists"). One lock per event
# loop: a Lock that has waited on one loop cannot be awaited on another.
_init_lock: Optional[asyncio.Lock] = None
_init_lock_loop: Optional[asyncio.AbstractEventLoop] = None


def _db_init_lock() -> asyncio.Lock:
    global _init_lock, _init_lock_loop
    loop = asyncio.get_running_loop()
    if _init_lock is None or _init_lock_loop is not loop:
        _init_lock, _init_lock_loop = asyncio.Lock(), loop
    return _init_lock


async def get_db_service() -> DatabaseService:
    """데이터베이스 서비스 가져오기"""
    global db_service, db_initialized, interrupted_checked
    if db_service is None:
        db_service = DatabaseService()
        db_initialized = False
    if not db_initialized:
        async with _db_init_lock():
            if not db_initialized:
                await db_service.init_db()
                await db_service.ensure_default_model_config()
                db_initialized = True
    if not interrupted_checked:
        interrupted_checked = True  # before the call: its audit rows come back here
        await db_service.close_interrupted_tool_approvals()
    return db_service
