package k8s

import (
	"context"
	"errors"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/dynamic"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The GitOps screens' lists (GET /api/v1/gitops/{tool}): the objects of Argo CD, Flux or Argo Rollouts as a summary of
// each (services/pkg/gitops, which the AI tool gitops_status uses too), read a page at a time as the person and never kept
// whole, so a cluster of hundreds of Applications sends the screen their few fields and not their status.resources.

const (
	// GitopsPageSize is how many objects one read of the cluster takes.
	GitopsPageSize = 100
	// GitopsMaxItems is the most objects one tool's answer holds; past it the answer says it is cut.
	GitopsMaxItems = 2000
)

// gitopsKinds are the CRDs each tool reads, as resolveResourceMatch is given them; the version is the one the cluster serves.
var gitopsKinds = map[string][]string{
	"argocd": {"applications.argoproj.io"},
	"flux": {
		"kustomizations.kustomize.toolkit.fluxcd.io", "helmreleases.helm.toolkit.fluxcd.io", "gitrepositories.source.toolkit.fluxcd.io",
		"ocirepositories.source.toolkit.fluxcd.io", "helmrepositories.source.toolkit.fluxcd.io", "buckets.source.toolkit.fluxcd.io",
	},
	"rollouts": {"rollouts.argoproj.io"},
}

// GitopsTool reports whether tool is one the lists know.
func GitopsTool(tool string) bool { _, ok := gitopsKinds[tool]; return ok }

// GitopsKind is what one kind's read came to. Served false is a cluster without the CRD (not "none found"); Forbidden is a
// kind the cluster refused to the caller everywhere it was asked, ForbiddenNamespaces the namespaces of a limited grant
// that refused it while others answered; Error is any other failure, in words that carry no address.
type GitopsKind struct {
	Kind                string   `json:"kind"`
	CRD                 string   `json:"crd"`
	Group               string   `json:"group,omitempty"`
	Version             string   `json:"version,omitempty"`
	Plural              string   `json:"plural,omitempty"`
	Served              bool     `json:"served"`
	Forbidden           bool     `json:"forbidden,omitempty"`
	ForbiddenNamespaces []string `json:"forbidden_namespaces,omitempty"`
	Error               string   `json:"error,omitempty"`
	// NotRead is a kind left unread because the list was already cut at GitopsMaxItems; its Count is not 0 held, it is unknown.
	NotRead bool `json:"not_read,omitempty"`
	Count   int  `json:"count"`
}

// GitopsApps is the answer: the kinds read with how each went, the summaries and whether the list was cut at GitopsMaxItems.
type GitopsApps struct {
	Tool  string       `json:"tool"`
	Kinds []GitopsKind `json:"kinds"`
	// ReadNamespaces names the namespaces a grant limited to namespaces was read in (nothing outside them was asked), left
	// out for a grant of the whole cluster.
	ReadNamespaces []string                 `json:"read_namespaces,omitempty"`
	Items          []map[string]interface{} `json:"items"`
	Total          int                      `json:"total"`
	Truncated      bool                     `json:"truncated"`
}

// GetGitopsApps lists the tool's objects as the caller. A grant limited to namespaces reads each of its namespaces; a read
// the cluster refuses is told by kind (and namespace) and the rest still shows. Only a failure to learn what the cluster serves
// is an error of the whole read.
func (s *Service) GetGitopsApps(ctx context.Context, tool string) (*GitopsApps, error) {
	crds, ok := gitopsKinds[tool]
	if !ok {
		return nil, badInput("tool must be argocd, flux or rollouts")
	}
	out := &GitopsApps{Tool: tool, Kinds: make([]GitopsKind, 0, len(crds)), Items: make([]map[string]interface{}, 0)}
	for _, crd := range crds {
		kind := GitopsKind{CRD: crd}
		m, err := s.resolveResourceMatch(ctx, crd)
		switch {
		case errors.Is(err, errResourceTypeNotServed):
			out.Kinds = append(out.Kinds, kind)
			continue
		case err != nil:
			return nil, err
		}
		kind.Kind, kind.Group, kind.Version, kind.Plural, kind.Served = m.kind, m.gvr.Group, m.gvr.Version, m.gvr.Resource, true

		targets := []string{""}
		if scope := scopeFromCtx(ctx); len(scope) > 0 && m.namespaced {
			targets = scope
			out.ReadNamespaces = scope
		}
		room := GitopsMaxItems - len(out.Items)
		if room <= 0 {
			// the list was cut before this kind: it was not read, which is not that it holds none
			kind.NotRead = true
			out.Truncated = true
			out.Kinds = append(out.Kinds, kind)
			continue
		}
		results := make([]gitopsRead, len(targets))
		sideBySide(len(targets), func(i int) { results[i] = s.readGitopsPages(ctx, m, tool, targets[i], max(room, 0)) })

		var refused []string
		var failure error
		for i, r := range results {
			switch {
			case r.err == nil:
			case apierrors.IsForbidden(r.err):
				refused = append(refused, targets[i])
				continue
			case apierrors.IsNotFound(r.err): // the kind went between discovery and the list, or the namespace is not there
				continue
			default:
				if failure == nil {
					failure = r.err
				}
				continue
			}
			for _, item := range r.items {
				if len(out.Items) >= GitopsMaxItems {
					out.Truncated = true
					break
				}
				item["group"], item["version"], item["plural"], item["kind"] = kind.Group, kind.Version, kind.Plural, kind.Kind
				out.Items = append(out.Items, item)
				kind.Count++
			}
			if r.more {
				out.Truncated = true
			}
		}
		switch {
		case len(refused) == len(targets):
			kind.Forbidden = true
		case failure != nil:
			kind.Error = response.Public(failure)
		}
		if targets[0] != "" {
			kind.ForbiddenNamespaces = refused
		}
		out.Kinds = append(out.Kinds, kind)
	}
	out.Total = len(out.Items)
	return out, nil
}

type gitopsRead struct {
	items []map[string]interface{}
	more  bool
	err   error
}

// readGitopsPages lists one namespace ("" is every namespace) of one kind GitopsPageSize at a time, keeping only each object's
// summary, until room objects are kept; more says the cluster had more.
func (s *Service) readGitopsPages(ctx context.Context, m resourceMatch, tool, namespace string, room int) gitopsRead {
	var r gitopsRead
	var res dynamic.ResourceInterface = s.dynamicCtx(ctx).Resource(m.gvr)
	if m.namespaced && namespace != "" {
		res = s.dynamicCtx(ctx).Resource(m.gvr).Namespace(namespace)
	}
	cont := ""
	for {
		page, err := res.List(ctx, metav1.ListOptions{Limit: GitopsPageSize, Continue: cont})
		if err != nil {
			r.err = laterPageFailed(err, cont)
			return r
		}
		for i := range page.Items {
			if len(r.items) >= room {
				r.more = true
				return r
			}
			r.items = append(r.items, gitops.Row(tool, page.Items[i].Object))
		}
		if cont = page.GetContinue(); cont == "" {
			return r
		}
	}
}
