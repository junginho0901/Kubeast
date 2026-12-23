"""SIGTERM while a chat answer is streaming: uvicorn cancels the request once its graceful wait is over and ends the
lifespan at once; the answer so far is in the database when the process has gone."""
import os
import signal
import socket
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]


def test_the_answer_being_written_at_sigterm_is_saved(tmp_path):
    database = tmp_path / "chat.db"
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-m", "tests.shutdown_cut_app", str(database), str(port)], cwd=ROOT,
                              env={**os.environ, "PYTHONPATH": str(ROOT)}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        url = f"http://127.0.0.1:{port}/api/v1/ai/sessions/s1/chat"
        deadline = time.monotonic() + 60
        while True:
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
                break
            except OSError:
                assert server.poll() is None and time.monotonic() < deadline, server.stdout.read().decode()
                time.sleep(0.1)
        with httpx.stream("POST", url, json={"message": "well?"}, headers={"Authorization": "Bearer t"}, timeout=30) as response:
            lines = response.iter_lines()
            assert any("Two pods are" in line for line in lines), response.status_code
            server.send_signal(signal.SIGTERM)
            try:
                for _ in lines:
                    pass
            except httpx.HTTPError:
                pass
        out = server.communicate(timeout=30)[0].decode()
    finally:
        if server.poll() is None:
            server.kill()
            server.communicate()
    with sqlite3.connect(database) as db:
        rows = db.execute("SELECT role, content FROM messages ORDER BY id").fetchall()
    assert rows == [("user", "well?"), ("assistant", "Two pods are\n\n")] or rows == [
        ("user", "well?"), ("assistant", "Two pods are")], out[-3000:]
