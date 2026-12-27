package helm

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chartutil"
	"helm.sh/helm/v3/pkg/kube"
	kubefake "helm.sh/helm/v3/pkg/kube/fake"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage"
	"helm.sh/helm/v3/pkg/storage/driver"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
)

// hangingHooks is a cluster where a hook's Job never finishes: the wait for it ends when the SDK's timeout does.
type hangingHooks struct {
	kubefake.PrintingKubeClient
	gave time.Duration // the timeout the SDK waited with
	says string        // what the error quotes, if anything
}

func (h *hangingHooks) WatchUntilReady(_ kube.ResourceList, timeout time.Duration) error {
	h.gave = timeout
	time.Sleep(timeout)
	if h.says != "" {
		return fmt.Errorf("env %q: %w", h.says, context.DeadlineExceeded)
	}
	return context.DeadlineExceeded
}

const hookLimit = 50 * time.Millisecond

// hookedRelease is a release with a hook that never finishes for every write, stored in the Secrets driver over cs.
// values, when given, are its stored values.
func hookedRelease(t *testing.T, values ...map[string]interface{}) (*Service, *storage.Storage, *fake.Clientset, *hangingHooks) {
	t.Helper()
	files := configMap("cm")
	files["templates/hook.yaml"] = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: migrate\n  annotations:\n    helm.sh/hook: pre-upgrade,pre-rollback,pre-delete,test\n"
	cs := fake.NewSimpleClientset()
	store := storage.Init(driver.NewSecrets(cs.CoreV1().Secrets(testNS)))
	hang := &hangingHooks{PrintingKubeClient: kubefake.PrintingKubeClient{Out: io.Discard}}
	cfg := &action.Configuration{Releases: store, KubeClient: hang, Capabilities: chartutil.DefaultCapabilities, Log: func(string, ...interface{}) {}}
	install := action.NewInstall(cfg)
	install.ReleaseName, install.Namespace = testRelease, testNS
	var stored map[string]interface{}
	if len(values) > 0 {
		stored = values[0]
	}
	if _, err := install.Run(testChart("parent", files), stored); err != nil {
		t.Fatal(err)
	}
	svc := NewService(nil, cache.New("", 0, 0, ""), 10, hookLimit)
	svc.clientOverride = cs
	svc.configOverride = func(context.Context, string) (*action.Configuration, error) { return cfg, nil }
	return svc, store, cs, hang
}

// After a failed upgrade the SDK compares with the deployed revision, whose values the newest one need not hold.
func TestAnUpgradeAfterAFailedOneQuotesNeitherRevisionsValues(t *testing.T) {
	ctx := identity("admin")
	password := func(v string) map[string]interface{} {
		return map[string]interface{}{"auth": map[string]interface{}{"password": v}}
	}
	svc, store, _, hang := hookedRelease(t, password("fake-deployed-password"))
	if _, err := svc.UpgradeValues(ctx, testNS, testRelease, "auth:\n  password: fake-failed-password\n", false); !errors.Is(err, ErrHookTimeout) {
		t.Fatalf("first: %v", err)
	}
	if status(t, store, 1) != release.StatusDeployed || status(t, store, 2) != release.StatusFailed {
		t.Fatal("the deployed revision is not the older one")
	}
	hang.says = "fake-deployed-password and fake-failed-password"
	_, err := svc.UpgradeValuesWithoutReveal(ctx, testNS, testRelease, "v: changed\n", false)
	if !errors.Is(err, ErrHookTimeout) {
		t.Fatalf("err: %v", err)
	}
	for _, text := range []string{err.Error(), Recorded(err).Error()} {
		if strings.Contains(text, "fake-deployed-password") || strings.Contains(text, "fake-failed-password") {
			t.Fatalf("text: %s", text)
		}
	}
}

func assertHookTimeout(t *testing.T, err error, hang *hangingHooks) {
	t.Helper()
	if !errors.Is(err, ErrHookTimeout) || !strings.Contains(err.Error(), "the hook migrate did not finish within 50ms") || !strings.Contains(err.Error(), "may still be in the cluster") {
		t.Fatalf("err: %v", err)
	}
	if hang.gave != hookLimit {
		t.Fatalf("the SDK waited %s", hang.gave)
	}
}

func status(t *testing.T, store *storage.Storage, revision int) release.Status {
	t.Helper()
	rel, err := store.Get(testRelease, revision)
	if err != nil {
		t.Fatal(err)
	}
	return rel.Info.Status
}

func TestEveryWriteStopsWaitingForAHook(t *testing.T) {
	ctx := identity("admin")

	svc, store, _, hang := hookedRelease(t)
	_, err := svc.UpgradeValues(ctx, testNS, testRelease, "v: changed\n", false)
	assertHookTimeout(t, err, hang)
	if got := status(t, store, 2); got != release.StatusFailed {
		t.Fatalf("after an upgrade: %s", got)
	}

	svc, _, _, hang = hookedRelease(t)
	res, err := svc.Test(ctx, testNS, testRelease)
	assertHookTimeout(t, err, hang)
	if res == nil || len(res.Hooks) != 1 {
		t.Fatalf("test result: %+v", res)
	}

	svc, store, _, hang = hookedRelease(t)
	_, err = svc.Uninstall(ctx, testNS, testRelease, false, false)
	assertHookTimeout(t, err, hang)
	if errors.Is(err, ErrDeletedWithErrors) {
		t.Fatalf("nothing was deleted: %v", err)
	}
	if got := status(t, store, 1); got != release.StatusDeployed && got != release.StatusUninstalling {
		t.Fatalf("after an uninstall: %s", got)
	}
}

// The SDK records no failure for a rollback whose hook fails; a pending release refuses every later change.
func TestAFailedRollbackDoesNotStayPending(t *testing.T) {
	ctx := identity("admin")
	svc, store, _, hang := hookedRelease(t)
	_, err := svc.Rollback(ctx, testNS, testRelease, 1, false)
	assertHookTimeout(t, err, hang)
	rel, getErr := store.Get(testRelease, 2)
	if getErr != nil || rel.Info.Status != release.StatusFailed || !strings.Contains(rel.Info.Description, `Rollback "web" failed`) {
		t.Fatalf("revision 2: %+v, %v", rel, getErr)
	}
	// the next change of values is taken: it reaches its own hook
	_, err = svc.UpgradeValues(ctx, testNS, testRelease, "v: changed\n", false)
	assertHookTimeout(t, err, hang)
}

// Only the revision the rollback made, and only as it was read: another write since is left as it is.
func TestAFailedRollbackLeavesWhatItDidNotReadLast(t *testing.T) {
	svc, store, cs, _ := hookedRelease(t)
	other, err := store.Get(testRelease, 1)
	if err != nil {
		t.Fatal(err)
	}
	other.Version, other.Info.Status = 2, release.StatusPendingRollback
	if err := store.Create(other); err != nil {
		t.Fatal(err)
	}
	var wrote string
	cs.PrependReactor("update", "secrets", func(a k8stesting.Action) (bool, runtime.Object, error) {
		sec := a.(k8stesting.UpdateAction).GetObject().(metav1.Object)
		wrote = sec.GetName() + "@" + sec.GetResourceVersion()
		return true, nil, apierrors.NewConflict(schema.GroupResource{Resource: "secrets"}, sec.GetName(), errors.New("changed since"))
	})
	sec, err := cs.CoreV1().Secrets(testNS).Get(context.Background(), "sh.helm.release.v1.web.v2", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	sec.ResourceVersion = "7"
	if err := cs.Tracker().Update(schema.GroupVersionResource{Version: "v1", Resource: "secrets"}, sec, testNS); err != nil {
		t.Fatal(err)
	}
	svc.settleRollback(context.Background(), nil, testNS, testRelease, 2, errors.New("x"))
	if wrote != "sh.helm.release.v1.web.v2@7" {
		t.Fatalf("the write does not carry the version it was read at: %q", wrote)
	}
	if got := status(t, store, 2); got != release.StatusPendingRollback {
		t.Fatalf("after a conflict: %s", got)
	}
}

func TestATimeoutSoonerThanTheLimitStaysWhatItIs(t *testing.T) {
	svc := &Service{hookTimeout: time.Minute}
	err := context.DeadlineExceeded
	if got := svc.timedOut(err, time.Now(), nil); got != err {
		t.Fatalf("got %v", got)
	}
}

func TestDeletedWithErrorsIsToldApart(t *testing.T) {
	sdk := errors.New("uninstallation completed with 1 error(s): job failed")
	if err := deletedWithErrors(sdk, sdk); !errors.Is(err, ErrDeletedWithErrors) {
		t.Fatalf("got %v", err)
	}
	if err := deletedWithErrors(errors.New("pre-delete failed"), sdk); errors.Is(err, ErrDeletedWithErrors) {
		t.Fatalf("got %v", err)
	}
}

// The hook's error can quote what the release stores. The answer and the audit row's text hide it, and the handler still
// tells what happened.
func TestAWaitThatEndedDoesNotQuoteStoredValues(t *testing.T) {
	ctx := identity("admin")
	const kept = "fake-old-password"
	for name, act := range map[string]struct {
		want error
		run  func(*Service, *storage.Storage) error
	}{
		"upgrade": {ErrHookTimeout, func(svc *Service, _ *storage.Storage) error {
			_, err := svc.UpgradeValuesWithoutReveal(ctx, testNS, testRelease, "v: changed\n", false)
			return err
		}},
		"rollback": {ErrHookTimeout, func(svc *Service, _ *storage.Storage) error {
			_, err := svc.Rollback(ctx, testNS, testRelease, 1, false)
			return err
		}},
		"test": {ErrHookTimeout, func(svc *Service, _ *storage.Storage) error {
			_, err := svc.Test(ctx, testNS, testRelease)
			return err
		}},
		"uninstall": {ErrHookTimeout, func(svc *Service, _ *storage.Storage) error {
			_, err := svc.Uninstall(ctx, testNS, testRelease, false, false)
			return err
		}},
		"after the delete": {ErrDeletedWithErrors, func(svc *Service, store *storage.Storage) error {
			rel, err := store.Get(testRelease, 1)
			if err != nil {
				return err
			}
			rel.Hooks[0].Events = []release.HookEvent{release.HookPostDelete}
			if err := store.Update(rel); err != nil {
				return err
			}
			_, err = svc.Uninstall(ctx, testNS, testRelease, false, false)
			return err
		}},
	} {
		t.Run(name, func(t *testing.T) {
			svc, store, _, hang := hookedRelease(t, map[string]interface{}{"auth": map[string]interface{}{"password": kept}})
			hang.says = kept
			err := act.run(svc, store)
			if !errors.Is(err, act.want) || !errors.Is(err, ErrHookTimeout) {
				t.Fatalf("err: %v", err)
			}
			if name != "test" && !errors.Is(err, ErrActionFailed) {
				t.Fatalf("not told from a missing release: %v", err)
			}
			for _, text := range []string{err.Error(), Recorded(err).Error()} {
				if strings.Contains(text, kept) || !strings.Contains(text, "did not finish within 50ms") {
					t.Fatalf("text: %s", text)
				}
			}
		})
	}
}

// The read before the delete fails: the release the SDK gives back names the values.
func TestAnUninstallWhoseFirstReadFailedHidesTheValues(t *testing.T) {
	svc, _, _, hang := hookedRelease(t, map[string]interface{}{"auth": map[string]interface{}{"password": "fake-old-password"}})
	hang.says = "fake-old-password"
	old, calls := svc.configOverride, 0
	svc.configOverride = func(ctx context.Context, ns string) (*action.Configuration, error) {
		if calls++; calls == 2 {
			return nil, errors.New("one read failed")
		}
		return old(ctx, ns)
	}
	_, err := svc.Uninstall(identity("admin"), testNS, testRelease, false, false)
	if calls != 2 || !errors.Is(err, ErrHookTimeout) {
		t.Fatalf("calls %d, err %v", calls, err)
	}
	if strings.Contains(err.Error(), "fake-old-password") {
		t.Fatalf("text: %s", err)
	}
}

// base stays through both, whichever revision it is.
func TestTheComparedRevisionsValuesStayWithTheError(t *testing.T) {
	base := map[string]interface{}{"password": "fake-base-value"}
	err := error(&recordedError{error: errors.New("cannot use fake-base-value"), base: base, recorded: errors.New("x")})
	k := &keptValues{texts: []string{"cannot"}}
	for name, got := range map[string]error{
		"answeredTo then scrubBoth": k.scrubBoth(answeredTo(err, releaseRef{"web", testNS}, nil, nil)),
		"scrubBoth then answeredTo": answeredTo(k.scrubBoth(err), releaseRef{"web", testNS}, nil, nil),
	} {
		var both *recordedError
		if !errors.As(got, &both) || both.base["password"] != "fake-base-value" || strings.Contains(got.Error(), "fake-base-value") {
			t.Errorf("%s: %v", name, got)
		}
	}
}

// The preview of the same values after an upgrade that failed differs in nothing from the failed revision, which holds
// them: its status says so, and the values can be sent again.
func TestAPreviewSaysTheStatusOfTheRevisionItIsMadeFrom(t *testing.T) {
	ctx := identity("admin")
	svc, _, _, _ := hookedRelease(t)
	for _, reveal := range []bool{true, false} {
		up := svc.UpgradeValuesWithoutReveal
		if reveal {
			up = svc.UpgradeValues
		}
		first, err := up(ctx, testNS, testRelease, "v: changed\n", true)
		if err != nil {
			t.Fatal(err)
		}
		want := "failed"
		if reveal {
			want = "deployed"
			if first.FromStatus != want {
				t.Fatalf("before the write: %q", first.FromStatus)
			}
			if _, err := up(ctx, testNS, testRelease, "v: changed\n", false, first.FromRevision); !errors.Is(err, ErrHookTimeout) {
				t.Fatalf("write: %v", err)
			}
			want = "failed"
		}
		again, err := up(ctx, testNS, testRelease, "v: changed\n", true)
		if err != nil {
			t.Fatal(err)
		}
		if again.FromStatus != want || again.Diff != "" || again.ValuesChanged {
			t.Fatalf("reveal %v: from %d %q, diff %q, values changed %v", reveal, again.FromRevision, again.FromStatus, again.Diff, again.ValuesChanged)
		}
	}
}
