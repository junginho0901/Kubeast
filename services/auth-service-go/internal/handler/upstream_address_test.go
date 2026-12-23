package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/auditchain"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// an anchor sink that cannot be reached: the answer says so without the sink's address, the audit row keeps the raw text.
type unreachableAnchorStore struct{ *chainStore }

func (unreachableAnchorStore) AnchorLocked(context.Context, func(auditchain.Store) error) error {
	return errors.New(`Put "https://10.1.2.3:9000/bucket/key?X-Amz-Signature=abc": dial tcp 10.1.2.3:9000: connect: connection refused`)
}

func TestAnchorFailureAnswerHasNoSinkAddress(t *testing.T) {
	store := unreachableAnchorStore{newChainStore()}
	audits := &memAuditStore{}
	h := &AuthHandler{auditStore: audits, cfg: config.Config{AuditIntegrity: config.AuditIntegrityConfig{Enabled: true, SealSeconds: 10, AnchorHours: 24}}}
	h.SetAuditChain(&AuditChain{Store: store, Anchorer: &auditchain.Anchorer{Store: store, Sink: "s3"}})
	w := httptest.NewRecorder()
	h.AdminAuditAnchor(w, reviewRequest(http.MethodPost, "/auth/admin/audit/integrity/anchor", auth.PermissionMatrix{"*": {"admin.audit.export"}}))
	if w.Code != http.StatusBadGateway {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if strings.Contains(body, "10.1.2.3") || strings.Contains(body, "Signature") || !strings.Contains(body, "server unreachable (connection refused)") {
		t.Errorf("answer: %s", body)
	}
	if len(audits.written) != 1 || audits.written[0].Result != audit.ResultFailure || !strings.Contains(audits.written[0].Error, "10.1.2.3:9000") {
		t.Errorf("the audit row keeps the original text: %+v", audits.written)
	}
}

// /health needs no sign-in: a database that is down is named "error" and its address stays in the log.
func TestHealthDoesNotShowTheDatabaseError(t *testing.T) {
	pool, err := pgxpool.New(context.Background(), "postgres://kubeast:pw@127.0.0.1:1/kubeast?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	w := httptest.NewRecorder()
	NewHealthHandler(pool).Health(w, httptest.NewRequest(http.MethodGet, "/health", nil))
	body := w.Body.String()
	if w.Code != http.StatusOK || !strings.Contains(body, `"status":"degraded"`) || !strings.Contains(body, `"database":"error"`) {
		t.Fatalf("answer %d: %s", w.Code, body)
	}
	for _, leak := range []string{"127.0.0.1", "dial", "connect"} {
		if strings.Contains(body, leak) {
			t.Errorf("answer holds %q: %s", leak, body)
		}
	}
}
