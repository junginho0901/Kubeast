package handler_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// leakyError is a driver's connect error as pgx words it: the host and port, the user and the database name.
const leakyError = "failed to connect to `user=leak_user database=leak_db`: 10.99.88.77:5432 (leak-rds.internal.example): dial error"

type leakyStore struct{ audit.Store }

func (leakyStore) Write(context.Context, audit.Record) (int64, error) {
	return 0, errors.New(leakyError)
}

type leakyPinger struct{}

func (leakyPinger) Ping(context.Context) error { return errors.New(leakyError) }

// /health has no sign-in at the gateway, so what a failed audit write says stays out of its answer: the status is there
// (ready, the count, when), the driver's text is not.
func TestHealthAnswerHoldsNoTextOfAFailedAuditWrite(t *testing.T) {
	svc, err := k8s.NewService(context.Background(), &healthRegistry{}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{})
	if err != nil {
		t.Fatal(err)
	}
	g := audit.Guard(leakyStore{}, leakyPinger{}, true)
	if _, err := g.Write(context.Background(), audit.Record{Action: "k8s.pod.delete"}); err == nil {
		t.Fatal("the write should fail")
	}
	w := httptest.NewRecorder()
	handler.New(svc, config.Config{}, g).HealthCheck(w, httptest.NewRequest(http.MethodGet, "/health", nil))
	body := w.Body.String()
	for _, secret := range []string{"leak_user", "leak_db", "10.99.88.77", "leak-rds", "dial error", "failed to connect", "last_error\""} {
		if strings.Contains(body, secret) {
			t.Errorf("/health answers %q: %s", secret, body)
		}
	}
	for _, want := range []string{`"write_failures":1`, `"last_error_at"`, `"ready":false`} {
		if !strings.Contains(body, want) {
			t.Errorf("/health lacks %s: %s", want, body)
		}
	}
}
