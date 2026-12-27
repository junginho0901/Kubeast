package helm

import (
	"bytes"
	"context"
	"encoding/json"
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

// ConfirmRemovals is ctx of a save whose caller has seen these resources (RemovalsError) and deletes them. A save that
// would delete any other is refused again.
func ConfirmRemovals(ctx context.Context, shown ...RemovedResource) context.Context {
	return context.WithValue(ctx, confirmRemovalsKey{}, shown)
}

func confirmedRemovals(ctx context.Context) []RemovedResource {
	shown, _ := ctx.Value(confirmRemovalsKey{}).([]RemovedResource)
	return shown
}

// ConfirmedRemovals is a save's confirmRemoved: the resources the caller was shown. A true or false, which names none,
// confirms none, so the save asks again.
type ConfirmedRemovals []RemovedResource

func (c *ConfirmedRemovals) UnmarshalJSON(data []byte) error {
	if s := string(data); s == "true" || s == "false" {
		*c = nil
		return nil
	}
	return json.Unmarshal(data, (*[]RemovedResource)(c))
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
	base   *release.Release
	render func() (string, error) // the base's values rendered again
	refuse bool
	// confirmed are the resources the caller was shown and deletes.
	confirmed []RemovedResource
	removes   []RemovedResource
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
	unseen := func(r RemovedResource) bool { return !slices.Contains(g.confirmed, r) }
	if g.refuse && slices.ContainsFunc(g.removes, unseen) {
		return nil, &RemovalsError{Removes: g.removes}
	}
	return manifest, nil
}

type storedResource struct {
	RemovedResource
	keep bool
}

type renderedObject struct {
	APIVersion string `json:"apiVersion"`
	Kind       string `json:"kind"`
	Metadata   struct {
		Name        string            `json:"name"`
		Namespace   string            `json:"namespace"`
		Annotations map[string]string `json:"annotations"`
	} `json:"metadata"`
	Items []renderedObject `json:"items"`
}

// resourcesOf is a manifest's resources as Helm's update tells them apart: group, kind, namespace and name. A List is
// its items, as the SDK builds it.
func resourcesOf(manifest, namespace string) map[string]storedResource {
	out := map[string]storedResource{}
	var add func(o renderedObject)
	add = func(o renderedObject) {
		if strings.HasSuffix(o.Kind, "List") && len(o.Items) > 0 {
			for _, item := range o.Items {
				add(item)
			}
			return
		}
		if o.Kind == "" || o.Metadata.Name == "" {
			return
		}
		ns := o.Metadata.Namespace
		if ns == "" {
			ns = namespace
		}
		group := schema.FromAPIVersionAndKind(o.APIVersion, o.Kind).Group
		out[strings.Join([]string{group, o.Kind, ns, o.Metadata.Name}, "/")] = storedResource{
			RemovedResource: RemovedResource{Kind: o.Kind, Namespace: ns, Name: o.Metadata.Name},
			keep:            o.Metadata.Annotations["helm.sh/resource-policy"] == "keep",
		}
	}
	for _, doc := range releaseutil.SplitManifests(manifest) {
		var o renderedObject
		if yaml.Unmarshal([]byte(doc), &o) == nil {
			add(o)
		}
	}
	return out
}
