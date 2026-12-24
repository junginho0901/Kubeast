package api

// Temporary dashboards: a create that names expires_in_hours makes a dashboard that ends that many hours from now. Every
// read leaves it out once its time has passed (404, as a deleted one), and dashboards-service's own sweep
// (internal/temporary) marks it deleted with a dashboard.dashboard.expire row. A save does not change the end, and
// nothing in the API makes a temporary dashboard permanent; whoever may change a dashboard may delete it before its end.
// The routes and the field exist only while the module's value modules.dashboards.temporary.enabled is on.

import (
	"fmt"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// Temporary is the limits of the temporary dashboards while they are on.
type Temporary struct {
	// MaxHours is the longest a temporary dashboard lasts, in hours.
	MaxHours int
	// Now is the clock; nil is time.Now.
	Now func() time.Time
}

func (t *Temporary) now() time.Time {
	if t.Now != nil {
		return t.Now()
	}
	return time.Now()
}

// temporaryRoutes registers GET /temporary, which tells a screen that the dashboards may be made temporary and for how
// long at most; while they are off the route is not there and the answer is the router's 404.
func (a *API) temporaryRoutes(r chi.Router) {
	if a.Temporary == nil {
		return
	}
	r.Get("/temporary", a.temporaryLimits)
}

func (a *API) temporaryLimits(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if !holdsAnywhere(p, PermWrite) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermWrite+" on any cluster")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"max_hours": a.Temporary.MaxHours})
}

// expiry is the end a create asks for (nil for a dashboard that is not temporary) and what is wrong with the ask.
func (a *API) expiry(hours *int) (*time.Time, []model.Problem) {
	if hours == nil {
		return nil, nil
	}
	if a.Temporary == nil {
		return nil, []model.Problem{{Path: "expires_in_hours", Message: "temporary dashboards are not on"}}
	}
	if *hours < 1 || *hours > a.Temporary.MaxHours {
		return nil, []model.Problem{{Path: "expires_in_hours", Message: fmt.Sprintf("must be a whole number from 1 to %d", a.Temporary.MaxHours)}}
	}
	end := a.Temporary.now().Add(time.Duration(*hours) * time.Hour)
	return &end, nil
}
