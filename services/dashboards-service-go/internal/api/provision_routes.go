package api

// The routes of the dashboard files (modules.dashboards.provisioning): what this pod's last scan found, and a scan
// now. Both answer of the pod that answers, and 404 while the files are off.

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/provision"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// PermProvisioning is seeing and re-reading the dashboard files; it also removes a team source's dashboard whose file
// is gone.
const PermProvisioning = "admin.dashboards.provisioning"

// reloadWait is how long a reload waits for its scan, under the server's write timeout.
const reloadWait = 20 * time.Second

// Provisioning is the scans of this pod (provision.Runner).
type Provisioning interface {
	Status() provision.Status
	Reload(ctx context.Context) bool
}

func (a *API) provisionRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/provisioning/status", a.provisioningStatus)
	r.With(writable).Post("/provisioning/reload", a.provisioningReload)
}

type provisioningAnswer struct {
	Pod string `json:"pod"`
	provision.Status
}

func (a *API) provisioningNow() provisioningAnswer {
	pod, _ := os.Hostname()
	return provisioningAnswer{Pod: pod, Status: a.Provisioning.Status()}
}

const noProvisionPermission = "You do not hold " + PermProvisioning

func (a *API) provisioningStatus(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.Provisioning == nil {
		writeError(w, http.StatusNotFound, "Dashboard files are not on")
		return
	}
	if !p.HasPermission(PermProvisioning) {
		writeError(w, http.StatusForbidden, noProvisionPermission)
		return
	}
	writeJSON(w, http.StatusOK, a.provisioningNow())
}

func (a *API) provisioningReload(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.Provisioning == nil {
		writeError(w, http.StatusNotFound, "Dashboard files are not on")
		return
	}
	row := a.begin(r, p, ActionProvision)
	row.rec.TargetType = "dashboard"
	if !p.HasPermission(PermProvisioning) {
		row.fail(w, http.StatusForbidden, errPermission, noProvisionPermission, map[string]any{"permission": PermProvisioning, "trigger": provision.TriggerReload})
		return
	}
	// A reload reads no body.
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), reloadWait)
	defer cancel()
	done := a.Provisioning.Reload(ctx)
	answer := a.provisioningNow()
	sources := make([]map[string]any, len(answer.Sources))
	for i, s := range answer.Sources {
		sources[i] = map[string]any{"source": s.Name, "files": s.Files, "unchanged": s.Unchanged, "created": s.Created,
			"updated": s.Updated, "restored": s.Restored, "missing": s.Missing, "ignored": s.Ignored, "failed": s.Failed}
	}
	row.store(nil, map[string]any{"trigger": provision.TriggerReload, "done": done, "sources": sources}, "")
	status := http.StatusOK
	if !done {
		status = http.StatusAccepted
	}
	writeJSON(w, status, answer)
}

// clearsSource says whether p removes a team source's dashboard whose file is gone, a member of its teams or not:
// nobody owns it, and its teams may be gone with the source.
func (a *API) clearsSource(p auth.TokenPayload, visibility string, from *store.Provision) bool {
	return from != nil && visibility == store.Team && p.HasPermission(PermProvisioning) && a.sourceGone(from)
}
