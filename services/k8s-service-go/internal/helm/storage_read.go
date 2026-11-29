package helm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chartutil"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage"
	"helm.sh/helm/v3/pkg/storage/driver"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	kblabels "k8s.io/apimachinery/pkg/labels"
	"k8s.io/client-go/kubernetes"
)

// Helm's storage reads a release's newest revision (action.Get with revision 0) by listing every revision's Secret and
// decoding them all, held together until the highest is picked: one revision of a large chart is about 1 MiB decoded,
// and a release that keeps hundreds of revisions took k8s-service past its memory limit from the reads its detail page
// makes at once. From the Secrets driver Kubeast reads the Secrets itself, as the signed-in user's config: the release's
// Secrets listed as metadata only, then the one Secret of the highest version label. A read that cannot (another
// driver or the tests' in-memory storage, a release name Helm refuses, a version label that is not a revision number,
// that Secret gone or not decoding, any error) is made again through the SDK and gets its answer. As the SDK's own
// calls, these do not stop when the caller leaves: a write that starts with a read goes on as it did. Helm's History
// is the same list of every revision decoded; GetHistory reads it a page at a time (historyPages).

// metadataListAccept asks the API server for a list's metadata only: no data.
const metadataListAccept = "application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io"

// releaseMetadataPage is how many of a release's Secrets one metadata-only list asks for (about 1 KB each).
const releaseMetadataPage = 500

// errSDKRead says the read is made through the Helm SDK instead.
var errSDKRead = errors.New("read through the Helm SDK")

// releaseSecrets is the client of the action config's own REST config when its storage is the Secrets driver and Helm
// takes the release name, or false.
func releaseSecrets(cfg *action.Configuration, name string) (kubernetes.Interface, bool) {
	if cfg.Releases == nil || cfg.Releases.Driver == nil || cfg.Releases.Driver.Name() != driver.SecretsDriverName || cfg.RESTClientGetter == nil {
		return nil, false
	}
	if chartutil.ValidateReleaseName(name) != nil {
		return nil, false
	}
	cs, err := cfg.KubernetesClientSet()
	if err != nil {
		return nil, false
	}
	return cs, true
}

// releaseSelector selects a release's revision Secrets as Helm's storage does (Storage.History).
func releaseSelector(name string) string {
	return kblabels.Set{"name": name, "owner": "helm"}.AsSelector().String()
}

// newestRelease is the release's highest revision: the highest version label of its Secrets, then that Secret.
// ErrNotFound when the release has no Secret, errSDKRead when the SDK has to answer.
func newestRelease(ctx context.Context, cs kubernetes.Interface, namespace, name string) (*release.Release, error) {
	newest, found := 0, false
	opts := metav1.ListOptions{LabelSelector: releaseSelector(name), Limit: releaseMetadataPage}
	for {
		req := cs.CoreV1().RESTClient().Get().Namespace(namespace).Resource("secrets").SetHeader("Accept", metadataListAccept).
			Param("labelSelector", opts.LabelSelector).Param("limit", strconv.FormatInt(opts.Limit, 10))
		if opts.Continue != "" {
			req = req.Param("continue", opts.Continue)
		}
		raw, err := req.Do(ctx).Raw()
		if err != nil {
			return nil, errSDKRead
		}
		var page metav1.PartialObjectMetadataList
		if err := json.Unmarshal(raw, &page); err != nil {
			return nil, errSDKRead
		}
		for _, item := range page.Items {
			found = true
			v, err := strconv.Atoi(item.Labels["version"])
			if err != nil || v <= 0 {
				return nil, errSDKRead
			}
			newest = max(newest, v)
		}
		if opts.Continue = page.Continue; opts.Continue == "" {
			break
		}
	}
	if !found {
		return nil, ErrNotFound
	}
	return revisionSecret(ctx, cs, namespace, name, newest)
}

// revisionSecret reads and decodes the Secret Helm keeps the revision in, with the labels Helm's storage reads give.
func revisionSecret(ctx context.Context, cs kubernetes.Interface, namespace, name string, version int) (*release.Release, error) {
	sec, err := cs.CoreV1().Secrets(namespace).Get(ctx, fmt.Sprintf("%s.%s.v%d", storage.HelmStorageType, name, version), metav1.GetOptions{})
	if err != nil || sec.Labels["name"] != name || sec.Labels["owner"] != "helm" || sec.Labels["version"] != strconv.Itoa(version) {
		return nil, errSDKRead
	}
	rel, err := decodeReleaseData(sec.Data["release"])
	if err != nil || rel.Version != version {
		return nil, errSDKRead
	}
	rel.Labels = sec.Labels
	return rel, nil
}
