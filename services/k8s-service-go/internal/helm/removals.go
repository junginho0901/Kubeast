package helm

import (
	"bytes"
	"context"
	"errors"
	"slices"
	"strings"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/releaseutil"
	"helm.sh/helm/v3/pkg/storage/driver"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"sigs.k8s.io/yaml"
)

// RemovedResource is a resource of the release that a change of values would delete.
type RemovedResource struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
}

// ErrRemovesResources is a save that would delete resources the stored chart and values do not render, sent without
// ConfirmRemovals. Mapped to HTTP 409.
var ErrRemovesResources = errors.New("the save would delete resources that the stored chart does not render")

// RemovalsError is ErrRemovesResources with the resources.
type RemovalsError struct{ Removes []RemovedResource }

func (e *RemovalsError) Is(target error) bool { return target == ErrRemovesResources }

func (e *RemovalsError) Error() string {
	names := make([]string, len(e.Removes))
	for i, r := range e.Removes {
		names[i] = r.Kind + "/" + r.Name
	}
	return ErrRemovesResources.Error() + " (" + strings.Join(names, ", ") + "); a post-renderer, a lookup, or a random or time-based name can cause this. Confirm to delete them"
}

type confirmRemovalsKey struct{}

// ConfirmRemovals is ctx of a save whose caller has seen the resources it deletes (RemovalsError).
func ConfirmRemovals(ctx context.Context) context.Context {
	return context.WithValue(ctx, confirmRemovalsKey{}, true)
}

func removalsConfirmed(ctx context.Context) bool {
	ok, _ := ctx.Value(confirmRemovalsKey{}).(bool)
	return ok
}

// deployedRevision is the revision the SDK compares an upgrade of current with: the deployed one, which is not the
// newest after a failed one, else current.
func deployedRevision(cfg *action.Configuration, current *release.Release) (*release.Release, error) {
	if current.Info != nil && current.Info.Status == release.StatusDeployed {
		return current, nil
	}
	deployed, err := cfg.Releases.Deployed(current.Name)
	switch {
	case err == nil:
		return deployed, nil
	case errors.Is(err, driver.ErrNoDeployedReleases), errors.Is(err, driver.ErrReleaseNotFound):
		return current, nil
	}
	return nil, translateSDKError(err)
}

// removalGuard is the upgrade's post-renderer: it changes nothing, and sees the new manifest before anything is
// written. The chart as stored cannot tell what a post-renderer added, what a lookup found or which name was drawn
// at random, so a resource that leaves is told, not refused: one is reported when rendering the stored values again
// does not give it either. A resource the new values turn off is in the diff and is not reported.
type removalGuard struct {
	base    *release.Release
	render  func() (string, error) // the base's values rendered again
	refuse  bool
	removes []RemovedResource
}

func (g *removalGuard) Run(manifest *bytes.Buffer) (*bytes.Buffer, error) {
	next := resourcesOf(manifest.String(), g.base.Namespace)
	gone := resourcesOf(g.base.Manifest, g.base.Namespace)
	for key, r := range gone {
		if _, stays := next[key]; stays || r.keep {
			delete(gone, key)
		}
	}
	if len(gone) == 0 {
		return manifest, nil
	}
	// a render that fails explains nothing: every resource that leaves is told
	again := map[string]storedResource{}
	if text, err := g.render(); err == nil {
		again = resourcesOf(text, g.base.Namespace)
	}
	g.removes = nil
	for key, r := range gone {
		if _, renders := again[key]; !renders {
			g.removes = append(g.removes, r.RemovedResource)
		}
	}
	slices.SortFunc(g.removes, func(a, b RemovedResource) int {
		return strings.Compare(a.Kind+"/"+a.Namespace+"/"+a.Name, b.Kind+"/"+b.Namespace+"/"+b.Name)
	})
	if g.refuse && len(g.removes) > 0 {
		return nil, &RemovalsError{Removes: g.removes}
	}
	return manifest, nil
}

type storedResource struct {
	RemovedResource
	keep bool
}

// resourcesOf is a manifest's resources as Helm's update tells them apart: group, kind, namespace and name.
func resourcesOf(manifest, namespace string) map[string]storedResource {
	out := map[string]storedResource{}
	for _, doc := range releaseutil.SplitManifests(manifest) {
		var head struct {
			APIVersion string `json:"apiVersion"`
			Kind       string `json:"kind"`
			Metadata   struct {
				Name        string            `json:"name"`
				Namespace   string            `json:"namespace"`
				Annotations map[string]string `json:"annotations"`
			} `json:"metadata"`
		}
		if yaml.Unmarshal([]byte(doc), &head) != nil || head.Kind == "" || head.Metadata.Name == "" {
			continue
		}
		ns := head.Metadata.Namespace
		if ns == "" {
			ns = namespace
		}
		group := schema.FromAPIVersionAndKind(head.APIVersion, head.Kind).Group
		out[strings.Join([]string{group, head.Kind, ns, head.Metadata.Name}, "/")] = storedResource{
			RemovedResource: RemovedResource{Kind: head.Kind, Namespace: ns, Name: head.Metadata.Name},
			keep:            head.Metadata.Annotations["helm.sh/resource-policy"] == "keep",
		}
	}
	return out
}
