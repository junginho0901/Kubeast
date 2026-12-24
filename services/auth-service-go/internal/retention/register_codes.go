package retention

import (
	"context"
	"log/slog"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
)

// RegisterCodeEvery is how often the codes of the command-line registration are swept. A code lives minutes, and the
// kubeconfig the tool sent for it is in the secret store until it is used or expires, so this is not the daily purge,
// which is off while its windows are 0.
const RegisterCodeEvery = 5 * time.Minute

// SecretDeleter is what the sweep uses of the secret store: a secret that is already gone is no error.
type SecretDeleter interface {
	DeleteSecret(ctx context.Context, name string) error
}

// RegisterCodeSweep deletes the kubeconfig secrets of expired codes and the rows that expired a day ago. Every replica
// may run it: each statement is conditional and deleting a secret twice is no error, so no lock is needed.
type RegisterCodeSweep struct {
	Store   registercode.Store
	Secrets SecretDeleter
	Now     func() time.Time
}

// RunOnce sweeps once. Errors are logged, never fatal for the service.
func (s RegisterCodeSweep) RunOnce(ctx context.Context) {
	now := time.Now()
	if s.Now != nil {
		now = s.Now()
	}
	var del func(ctx context.Context, name string) error
	if s.Secrets != nil {
		del = s.Secrets.DeleteSecret
	}
	secrets, rows, err := s.Store.Sweep(ctx, now, del)
	if err != nil {
		slog.Error("retention: register code sweep failed", "error", err, "secrets", secrets, "rows", rows)
		return
	}
	if secrets > 0 || rows > 0 {
		slog.Info("retention: register code sweep done", "secrets", secrets, "rows", rows)
	}
}

// RunRegisterCodes sweeps now and then every `every`, until ctx is done.
func RunRegisterCodes(ctx context.Context, s RegisterCodeSweep, every time.Duration) {
	s.RunOnce(ctx)
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.RunOnce(ctx)
		}
	}
}
