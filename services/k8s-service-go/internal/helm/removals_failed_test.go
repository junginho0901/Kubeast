package helm

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"

	"helm.sh/helm/v3/pkg/action"
	kubefake "helm.sh/helm/v3/pkg/kube/fake"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func withKube(svc *Service, kube *kubefake.FailingKubeClient) {
	old := svc.configOverride
	svc.configOverride = func(ctx context.Context, ns string) (*action.Configuration, error) {
		cfg, err := old(ctx, ns)
		if err != nil {
			return nil, err
		}
		c := *cfg
		c.KubeClient = kube
		return &c, nil
	}
}

func failing() *kubefake.FailingKubeClient {
	return &kubefake.FailingKubeClient{PrintingKubeClient: kubefake.PrintingKubeClient{Out: io.Discard}}
}

// The comparing render cannot run (a CRD that is gone, an API server that does not answer): the save asks, and writes
// nothing.
func TestUpgradeValuesAsksWhenTheCompareFails(t *testing.T) {
	svc, history := installPostRendered(t)
	k := failing()
	k.BuildError = errors.New(`unable to recognize "": no matches for kind "Widget" in version "x/v1"`)
	withKube(svc, k)
	if _, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", false); !errors.Is(err, ErrRemovesResources) {
		t.Errorf("not asked: %v", err)
	}
	if len(history()) != 1 {
		t.Errorf("wrote a revision")
	}
}

// What was not found is not the release: marked for the handler by the service, for both writes and both callers.
func TestAFailedWriteIsNotAMissingRelease(t *testing.T) {
	for name, cause := range map[string]error{
		"typed": apierrors.NewNotFound(schema.GroupResource{Resource: "namespaces"}, "batch"),
		"text":  errors.New(`namespaces "batch" not found`),
	} {
		svc, _ := installStored(t, testChart("parent", configMap("parent-cm")))
		k := failing()
		k.UpdateError = cause
		withKube(svc, k)
		ctx := identity("admin")
		_, err := svc.UpgradeValues(ctx, testNS, testRelease, "v: changed\n", false)
		if errors.Is(err, ErrNotFound) || !errors.Is(err, ErrActionFailed) || !strings.Contains(err.Error(), "batch") {
			t.Errorf("%s upgrade: %v", name, err)
		}
		_, err = svc.UpgradeValuesWithoutReveal(ctx, testNS, testRelease, "v: batch\n", false)
		if errors.Is(err, ErrNotFound) || !errors.Is(err, ErrActionFailed) {
			t.Errorf("%s masked upgrade: %v", name, err)
		}
		_, err = svc.Rollback(ctx, testNS, testRelease, 1, false)
		if errors.Is(err, ErrNotFound) || !errors.Is(err, ErrActionFailed) {
			t.Errorf("%s rollback: %v", name, err)
		}
	}
}

// A pre-delete hook that fails over something not found, and a release that is not there.
func TestAFailedUninstallIsNotAMissingRelease(t *testing.T) {
	svc, _, _, _ := hookedRelease(t)
	k := failing()
	k.CreateError = errors.New(`namespaces "batch" not found`)
	withKube(svc, k)
	_, err := svc.Uninstall(identity("admin"), testNS, testRelease, false, false)
	if errors.Is(err, ErrNotFound) || !errors.Is(err, ErrActionFailed) || !strings.Contains(err.Error(), "batch") {
		t.Errorf("uninstall: %v", err)
	}
	if _, err := svc.Uninstall(identity("admin"), testNS, "nope", false, false); !errors.Is(err, ErrNotFound) {
		t.Errorf("no release: %v", err)
	}
}

// A post-renderer may add a List: the SDK creates and deletes its items.
func TestUpgradeValuesAsksAboutTheItemsOfAList(t *testing.T) {
	svc, store := installStored(t, testChart("parent", configMap("parent-cm")))
	rel, err := store.Get(testRelease, 1)
	if err != nil {
		t.Fatal(err)
	}
	rel.Manifest += "---\napiVersion: v1\nkind: List\nitems:\n- apiVersion: v1\n  kind: Service\n  metadata:\n    name: added\n"
	if err := store.Update(rel); err != nil {
		t.Fatal(err)
	}
	res, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", true)
	want := RemovedResource{Kind: "Service", Namespace: testNS, Name: "added"}
	if err != nil || len(res.Removes) != 1 || res.Removes[0] != want {
		t.Fatalf("%+v, %v", res, err)
	}
}
