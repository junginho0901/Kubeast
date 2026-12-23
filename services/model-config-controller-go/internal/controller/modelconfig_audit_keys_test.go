package controller

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

// The values here are made up.
const (
	fakePrefixed = "sk-madeup-value-for-this-test-0001"
	fakeBare     = "madeupValueForThisTestOnly0042"
)

// execRecorder is a database that only keeps what was written to it.
type execRecorder struct{ args []string }

func (e *execRecorder) Connect(context.Context) (driver.Conn, error) { return e, nil }
func (e *execRecorder) Driver() driver.Driver                        { return nil }
func (e *execRecorder) Prepare(string) (driver.Stmt, error)          { return nil, driver.ErrSkip }
func (e *execRecorder) Close() error                                 { return nil }
func (e *execRecorder) Begin() (driver.Tx, error)                    { return nil, driver.ErrSkip }

func (e *execRecorder) ExecContext(_ context.Context, _ string, args []driver.NamedValue) (driver.Result, error) {
	for _, a := range args {
		if b, ok := a.Value.([]byte); ok {
			e.args = append(e.args, string(b))
			continue
		}
		e.args = append(e.args, fmt.Sprint(a.Value))
	}
	return driver.RowsAffected(1), nil
}

func TestARowKeepsOnlyAVariableNameAiServiceTakes(t *testing.T) {
	for _, secret := range []string{fakePrefixed, fakeBare} {
		d := modelConfigData{Name: "m", APIKeyEnv: secret, SecretName: secret, SecretKey: secret}
		raw, _ := json.Marshal(rowOf(viewOf(d)))
		if strings.Contains(string(raw), secret) || strings.Contains(string(raw), secret[:10]) {
			t.Fatalf("the row says the value: %s", raw)
		}
		for _, want := range []string{`"api_key_env":"` + notAVariable + `"`, `"api_key_secret_key":"` + notAVariable + `"`,
			`"api_key_secret_name":"` + secretNameSet + `"`} {
			if !strings.Contains(string(raw), want) {
				t.Fatalf("want %s in %s", want, raw)
			}
		}
	}
	kept := rowOf(viewOf(modelConfigData{APIKeyEnv: "KUBEAST_AI_KEY_GROQ_2", SecretKey: "ANTHROPIC_API_KEY"}))
	if kept["api_key_env"] != "KUBEAST_AI_KEY_GROQ_2" || kept["api_key_secret_key"] != "ANTHROPIC_API_KEY" || kept["api_key_secret_name"] != "" {
		t.Fatalf("allowed names stay: %v", kept)
	}
}

// Two values a row does not show read the same in it, and one replacing the other is still a change.
func TestOneUnshownValueReplacingAnotherIsAChange(t *testing.T) {
	for _, set := range []func(*modelConfigData, string){
		func(d *modelConfigData, s string) { d.APIKeyEnv = s },
		func(d *modelConfigData, s string) { d.SecretName = s },
		func(d *modelConfigData, s string) { d.SecretKey = s },
	} {
		var a, b modelConfigData
		set(&a, fakePrefixed)
		set(&b, fakeBare)
		if !changed(viewOf(a), viewOf(b)) {
			t.Fatal("not seen as a change")
		}
	}
}

func TestRecordSyncWritesAndLogsWhatARowKeeps(t *testing.T) {
	var logged bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(old)

	rec := &execRecorder{}
	r := &ModelConfigReconciler{db: sql.OpenDB(rec)}
	before := viewOf(modelConfigData{APIKeyEnv: fakePrefixed, SecretName: fakeBare})
	after := viewOf(modelConfigData{APIKeyEnv: fakeBare, SecretKey: fakePrefixed})
	r.recordSync(context.Background(), "m", "upsert", before, after, nil)

	written := strings.Join(rec.args, "\n")
	if !strings.Contains(written, notAVariable) {
		t.Fatalf("no row: %s", written)
	}
	for _, secret := range []string{fakePrefixed, fakeBare} {
		if strings.Contains(written+logged.String(), secret) {
			t.Fatalf("the value was written or logged: %s %s", written, logged.String())
		}
	}
}
