package helm

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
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
// is the same list of every revision decoded; GetHistory reads it a page at a time (historyPages). Helm's List decodes
// every revision of every release to keep each release's newest; ListReleases and ListManifests read the newest ones
// as the detail does (eachNewest).

// metadataListAccept asks the API server for a list's metadata only: no data.
const metadataListAccept = "application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io"

// releaseMetadataPage is how many of a release's Secrets one metadata-only list asks for (about 1 KB each).
const releaseMetadataPage = 500

// errSDKRead says the read is made through the Helm SDK instead.
var errSDKRead = errors.New("read through the Helm SDK")

// secretsClient is the client of the action config's own REST config when its storage is the Secrets driver, or false.
func secretsClient(cfg *action.Configuration) (kubernetes.Interface, bool) {
	if cfg.Releases == nil || cfg.Releases.Driver == nil || cfg.Releases.Driver.Name() != driver.SecretsDriverName || cfg.RESTClientGetter == nil {
		return nil, false
	}
	cs, err := cfg.KubernetesClientSet()
	if err != nil {
		return nil, false
	}
	return cs, true
}

// releaseSecrets is secretsClient when Helm takes the release name, or false.
func releaseSecrets(cfg *action.Configuration, name string) (kubernetes.Interface, bool) {
	if chartutil.ValidateReleaseName(name) != nil {
		return nil, false
	}
	return secretsClient(cfg)
}

// releaseSelector selects a release's revision Secrets as Helm's storage does (Storage.History).
func releaseSelector(name string) string {
	return kblabels.Set{"name": name, "owner": "helm"}.AsSelector().String()
}

// ownerSelector selects every release's revision Secrets as Helm's storage does for a list (Secrets.List).
var ownerSelector = kblabels.Set{"owner": "helm"}.AsSelector().String()

// eachSecretMetadata gives each the Secrets of namespace ("" for every namespace) the selector selects, listed as
// metadata only, releaseMetadataPage at a time. errSDKRead on an error of the API, else each's error.
func eachSecretMetadata(ctx context.Context, cs kubernetes.Interface, namespace, selector string, each func(item *metav1.PartialObjectMetadata) error) error {
	cont := ""
	for {
		req := cs.CoreV1().RESTClient().Get().Namespace(namespace).Resource("secrets").SetHeader("Accept", metadataListAccept).
			Param("labelSelector", selector).Param("limit", strconv.Itoa(releaseMetadataPage))
		if cont != "" {
			req = req.Param("continue", cont)
		}
		raw, err := req.Do(ctx).Raw()
		if err != nil {
			return errSDKRead
		}
		var page metav1.PartialObjectMetadataList
		if err := json.Unmarshal(raw, &page); err != nil {
			return errSDKRead
		}
		for i := range page.Items {
			if err := each(&page.Items[i]); err != nil {
				return err
			}
		}
		if cont = page.Continue; cont == "" {
			return nil
		}
	}
}

// newestRelease is the release's highest revision: the highest version label of its Secrets, then that Secret.
// ErrNotFound when the release has no Secret, errSDKRead when the SDK has to answer.
func newestRelease(ctx context.Context, cs kubernetes.Interface, namespace, name string) (*release.Release, error) {
	newest, found := 0, false
	err := eachSecretMetadata(ctx, cs, namespace, releaseSelector(name), func(item *metav1.PartialObjectMetadata) error {
		found = true
		v, err := strconv.Atoi(item.Labels["version"])
		if err != nil || v <= 0 {
			return errSDKRead
		}
		newest = max(newest, v)
		return nil
	})
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, ErrNotFound
	}
	return revisionSecret(ctx, cs, namespace, name, newest)
}

// releaseKey is a release as Helm's list tells releases apart: namespace and name.
type releaseKey struct{ namespace, name string }

// newestSummaries is the list action.List gives with mask, each release's newest revision kept as its summary.
func newestSummaries(ctx context.Context, cs kubernetes.Interface, namespace string, mask action.ListStates) ([]ReleaseSummary, error) {
	out := []ReleaseSummary{}
	if err := eachNewest(ctx, cs, namespace, mask, func(rel *release.Release) { out = append(out, toSummary(rel)) }); err != nil {
		return nil, err
	}
	return out, nil
}

// eachNewest gives keep the releases action.List gives with mask, in namespace and name order: every release's newest
// revision, read as newestRelease reads one. The Secrets of namespace ("" for every namespace) are listed as metadata
// only, with the selector of Helm's list, and only each release's Secret of the highest version label is read, one at
// a time, and given to keep. A newest revision whose status is outside mask is left out, as action.List leaves it out
// once it has kept the newest. errSDKRead when the SDK has to answer, after keep may have had some: a Secret whose
// labels give no release name or revision number, two Secrets of one newest revision, a newest Secret gone, not
// decoding, of another release or without a status, any error.
func eachNewest(ctx context.Context, cs kubernetes.Interface, namespace string, mask action.ListStates, keep func(rel *release.Release)) error {
	type newest struct{ version, secrets int }
	tops := map[releaseKey]newest{}
	err := eachSecretMetadata(ctx, cs, namespace, ownerSelector, func(item *metav1.PartialObjectMetadata) error {
		v, err := strconv.Atoi(item.Labels["version"])
		if item.Labels["name"] == "" || err != nil || v <= 0 {
			return errSDKRead
		}
		k := releaseKey{item.Namespace, item.Labels["name"]}
		switch top := tops[k]; {
		case v > top.version:
			tops[k] = newest{v, 1}
		case v == top.version:
			tops[k] = newest{v, top.secrets + 1}
		}
		return nil
	})
	if err != nil {
		return err
	}
	keys := make([]releaseKey, 0, len(tops))
	for k, top := range tops {
		if top.secrets > 1 {
			return errSDKRead
		}
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b releaseKey) int {
		return cmp.Or(cmp.Compare(a.namespace, b.namespace), cmp.Compare(a.name, b.name))
	})
	for _, k := range keys {
		rel, err := revisionSecret(ctx, cs, k.namespace, k.name, tops[k].version)
		if err != nil || rel.Name != k.name || rel.Namespace != k.namespace || rel.Info == nil {
			return errSDKRead
		}
		if mask&mask.FromName(rel.Info.Status.String()) != 0 {
			keep(rel)
		}
	}
	return nil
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
