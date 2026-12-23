package api

// The templates: dashboards Kubeast ships as starting points (internal/templates). The route is under
// /api/v1/dashboards/templates, so the gateway's location for the module takes it. It reads nothing from the store and
// from no cluster: the person needs resource.dashboard.read on some cluster, and the answer is the same for everyone.
// A dashboard made from a template is an ordinary create (resource.dashboard.write, an audit row of its own); the tab
// reads which clusters have the data the template draws from the query pool, once, and not here.

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/templates"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func (a *API) templateRoutes(r chi.Router) {
	r.Get("/templates", a.templateList)
}

func (a *API) templateList(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if !holdsAnywhere(p, PermRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": templates.All(), "tag_prefix": templates.TagPrefix})
}
