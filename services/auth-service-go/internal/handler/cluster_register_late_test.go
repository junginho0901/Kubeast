package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
)

// deadlineAudit refuses a row as the database does once the context of the write has ended.
type deadlineAudit struct{ memAuditStore }

func (a *deadlineAudit) Write(ctx context.Context, rec audit.Record) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	return a.memAuditStore.Write(ctx, rec)
}

// endedRequest is a request whose time is up and whose caller is gone.
func endedRequest(body string) *http.Request {
	ctx, cancel := context.WithDeadline(auth.WithPayload(context.Background(), creator), time.Now().Add(-time.Second))
	cancel()
	return httptest.NewRequest(http.MethodPost, "/api/v1/clusters", strings.NewReader(body)).WithContext(ctx)
}

// A registration that used up the request's time keeps its row, as a success or as a failure.
func TestRegisterCluster_EndedRequestKeepsTheAuditRow(t *testing.T) {
	c := newCodeHarness(t, true)
	rows := &deadlineAudit{}
	c.h.auditStore = rows
	c.h.recordRegistration(endedRequest(""), creator, nil, &cluster.Meta{ID: "prod"})
	c.h.RegisterCluster(httptest.NewRecorder(), endedRequest(`{"display_name":"prod","mode":"external","api_server_url":"ftp://x"}`))
	if len(rows.written) != 2 || rows.written[0].Result != audit.ResultSuccess || rows.written[1].Result != audit.ResultFailure {
		t.Fatalf("audit rows: %+v", rows.written)
	}
}

// limitAudit keeps the time each write was given.
type limitAudit struct {
	memAuditStore
	given []time.Duration
}

func (a *limitAudit) Write(ctx context.Context, rec audit.Record) (int64, error) {
	deadline, _ := ctx.Deadline()
	a.given = append(a.given, time.Until(deadline))
	return a.memAuditStore.Write(ctx, rec)
}

// The row has the longer of audit.WriteGrace and what is left of the request.
func TestRegisterCluster_AuditRowHasTheLongerLimit(t *testing.T) {
	c := newCodeHarness(t, true)
	rows := &limitAudit{}
	c.h.auditStore = rows
	for _, left := range []time.Duration{time.Minute, time.Second} {
		ctx, cancel := context.WithTimeout(context.Background(), left)
		defer cancel()
		c.h.audit(httptest.NewRequest(http.MethodPost, "/api/v1/clusters", nil).WithContext(ctx),
			"admin.cluster.register", creator, "prod", nil, nil, nil)
	}
	if len(rows.given) != 2 || rows.given[0] < 50*time.Second || rows.given[1] > audit.WriteGrace || rows.given[1] < audit.WriteGrace-time.Second {
		t.Fatalf("limits given: %v", rows.given)
	}
}

func TestRegisterCluster_LostAnswerIsAuditedAsUnknown(t *testing.T) {
	c := newCodeHarness(t, true)
	c.h.audit(endedRequest(""), "admin.cluster.register", creator, "prod", nil, nil,
		fmt.Errorf("insert cluster: %w", fmt.Errorf("%w: %w", cluster.ErrOutcomeUnknown, errors.New("connection lost"))))
	if got := c.audit.written; len(got) != 1 || got[0].Result != audit.ResultUnknown || got[0].Error == "" {
		t.Fatalf("audit rows: %+v", got)
	}
}

// The row is written before the store search, which leaves the answer its time and ends when the server is told to stop.
func TestRegisterCluster_StoreSearchComesAfterTheRow(t *testing.T) {
	const request, margin = 2 * time.Second, time.Second
	old := registerAnswerMargin
	registerAnswerMargin = margin
	t.Cleanup(func() { registerAnswerMargin = old })
	c := newCodeHarness(t, true)
	var rowsAtSearch atomic.Int32
	release := make(chan struct{})
	k8s := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		rowsAtSearch.Store(int32(len(c.audit.written)))
		<-release
	}))
	t.Cleanup(k8s.Close)
	t.Cleanup(func() { close(release) })
	c.h.cfg.K8sServiceURL = k8s.URL
	record := func(ctx context.Context) {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/clusters", nil).WithContext(ctx)
		c.h.recordRegistration(r, creator, &codeRun{}, &cluster.Meta{ID: "prod"})
	}

	ctx, cancel := context.WithTimeout(context.Background(), request)
	defer cancel()
	record(ctx)
	if rowsAtSearch.Load() != 1 {
		t.Fatalf("rows written when the search began: %d", rowsAtSearch.Load())
	}
	if ctx.Err() != nil {
		t.Fatal("store discovery used up the time the answer needs")
	}

	stopping, stop := context.WithCancel(context.Background())
	c.h.Stopping = stopping
	time.AfterFunc(100*time.Millisecond, stop)
	start := time.Now()
	record(context.Background())
	if took := time.Since(start); took > 5*time.Second {
		t.Fatalf("the search went on %v after the server was told to stop", took)
	}
}

// The tests above call the steps of a registration; these lines are what join them to the server.
func TestRegisterCluster_StepsAreWired(t *testing.T) {
	for file, line := range map[string]string{
		"clusters.go":              "h.recordRegistration(r, payload, via, meta)",
		"../../cmd/server/main.go": "clustersHandler.Stopping = ctx",
	} {
		src, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(src), line) {
			t.Errorf("%s does not hold %q", file, line)
		}
	}
}

// lostClaim is the code store when another request took the code between the read and the claim.
type lostClaim struct{ registercode.Store }

func (lostClaim) Claim(context.Context, string, time.Time) (bool, error) { return false, nil }

func TestRegisterCode_TakenCodeIsAudited(t *testing.T) {
	c := newCodeHarness(t, true)
	_, code := c.create(creator, "prod")
	if w := c.put(code, goodKubeconfig); w.Code != http.StatusOK {
		t.Fatalf("put: %d", w.Code)
	}
	c.h.codes = lostClaim{c.h.codes}
	before := len(c.audit.written)
	if w := c.register(creator, registerBody(code, "prod")); w.Code != http.StatusConflict {
		t.Fatalf("register: %d %s", w.Code, w.Body.String())
	}
	got := c.audit.written[before:]
	if len(got) != 1 || got[0].Action != "admin.cluster.register" || got[0].Result != audit.ResultFailure {
		t.Fatalf("audit rows: %+v", got)
	}
}
