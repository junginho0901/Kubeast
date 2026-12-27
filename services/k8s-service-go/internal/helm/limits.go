package helm

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// The SDK's Timeout is for each wait (a hook's run, the delete of the hook before it, the delete after it), not for
// the whole action, which has none: cutting it off would stop in the middle of changing resources.

// ErrHookTimeout is a wait of an action that ran past the hook timeout. Mapped to HTTP 504.
var ErrHookTimeout = errors.New("a hook did not finish in time")

// ErrDeletedWithErrors is an uninstall that deleted the resources and then failed.
var ErrDeletedWithErrors = errors.New("the app was deleted, but what runs after the delete failed")

type hookTimeoutError struct {
	hook  string // "" when the SDK's error and the release name none
	limit time.Duration
	err   error
}

func (e *hookTimeoutError) Error() string {
	what := "a hook"
	if e.hook != "" {
		what = "the hook " + e.hook
	}
	return fmt.Sprintf("%s did not finish within %s; its Job or Pod may still be in the cluster: %v", what, e.limit, e.err)
}

func (e *hookTimeoutError) Is(target error) bool { return target == ErrHookTimeout }
func (e *hookTimeoutError) Unwrap() error        { return e.err }

// timedOut is err as a hook timeout when the action has run for the limit and the SDK's error says a wait ended: an
// API call that timed out sooner stays what it is. rel, when the action left one, names the hook from its LastRun.
func (s *Service) timedOut(err error, started time.Time, rel *release.Release) error {
	if err == nil || s.hookTimeout <= 0 || time.Since(started) < s.hookTimeout {
		return err
	}
	msg := err.Error()
	if !strings.Contains(msg, "context deadline exceeded") && !strings.Contains(msg, "timed out waiting") {
		return err
	}
	out := &hookTimeoutError{limit: s.hookTimeout, err: err}
	if rel != nil {
		for _, h := range rel.Hooks {
			// a hook run before this action keeps its own, older, start
			if h.LastRun.StartedAt.Time.Before(started) || h.LastRun.Phase == release.HookPhaseSucceeded {
				continue
			}
			out.hook = h.Name
		}
	}
	return out
}

// deletedWithErrors marks what Uninstall returns once the resources are deleted (the SDK's words).
func deletedWithErrors(sdk, err error) error {
	if sdk != nil && strings.HasPrefix(sdk.Error(), "uninstallation completed with ") {
		return fmt.Errorf("%w: %w", ErrDeletedWithErrors, err)
	}
	return err
}

// settleTimeout bounds the read and the write that mark a failed rollback.
const settleTimeout = 30 * time.Second

// settleRollback marks the revision a failed rollback created as failed when the SDK left it pending-rollback (a hook
// failed, or a manifest or the history did not read), which refuses every later change of values. Only that revision,
// and only if nothing has written it since it was read (the Secret's resourceVersion). Without it the release stays
// as the SDK left it, and another rollback frees it.
func (s *Service) settleRollback(ctx context.Context, cfg *action.Configuration, namespace, name string, revision int, why error) {
	client, ok := s.releaseClient(cfg)
	if !ok || revision <= 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), settleTimeout)
	defer cancel()
	if err := settlePending(ctx, client, namespace, name, revision, why); err != nil {
		slog.Warn("helm: a failed rollback's revision stays pending-rollback", "namespace", namespace, "release", name, "revision", revision, "error", err)
	}
}

func (s *Service) releaseClient(cfg *action.Configuration) (kubernetes.Interface, bool) {
	if s.clientOverride != nil {
		return s.clientOverride, true
	}
	return secretsClient(cfg)
}

func settlePending(ctx context.Context, cs kubernetes.Interface, namespace, name string, revision int, why error) error {
	secrets := cs.CoreV1().Secrets(namespace)
	sec, err := secrets.Get(ctx, fmt.Sprintf("%s.%s.v%d", storage.HelmStorageType, name, revision), metav1.GetOptions{})
	if err != nil {
		return err
	}
	rel, err := decodeReleaseData(sec.Data["release"])
	if err != nil {
		return err
	}
	if rel.Info == nil || rel.Info.Status != release.StatusPendingRollback {
		return nil
	}
	rel.SetStatus(release.StatusFailed, fmt.Sprintf("Rollback %q failed: %s", name, why))
	data, err := encodeStoredRelease(rel)
	if err != nil {
		return err
	}
	sec.Data["release"] = data
	sec.Labels["status"] = release.StatusFailed.String()
	sec.Labels["modifiedAt"] = strconv.FormatInt(time.Now().Unix(), 10)
	// sec keeps the resourceVersion it was read at: a write since then makes this one a conflict
	_, err = secrets.Update(ctx, sec, metav1.UpdateOptions{})
	return err
}

// encodeStoredRelease is a release as Helm's Secrets driver stores it (decodeReleaseData reads it back).
func encodeStoredRelease(rel *release.Release) ([]byte, error) {
	b, err := json.Marshal(rel)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	w, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	if _, err := w.Write(b); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return []byte(base64.StdEncoding.EncodeToString(buf.Bytes())), nil
}
