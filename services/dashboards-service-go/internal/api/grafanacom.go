package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/importer/grafanacom"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
)

// GrafanaCom reads the JSON of a dashboard of grafana.com by its number: the one read of this service outside the
// cluster (internal/importer/grafanacom), made once when a person imports by number.
type GrafanaCom interface {
	Fetch(ctx context.Context, id int) (json.RawMessage, error)
}

// grafanaComRoutes serves the import by number only with a.GrafanaCom set (the chart's modules.dashboards.grafanaCom
// on): GET /import/grafana-com answers the host it reads, which is how the screen learns the import is on, and POST
// is the import itself, the body of POST /import with gnet_id in place of grafana. With it off neither route exists.
func (a *API) grafanaComRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	if a.GrafanaCom == nil {
		return
	}
	r.Get("/import/grafana-com", a.grafanaComStatus)
	r.With(writable).Post("/import/grafana-com", func(w http.ResponseWriter, r *http.Request) { a.importFrom(w, r, true) })
}

func (a *API) grafanaComStatus(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if !holdsAnywhere(p, PermWrite) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermWrite+" on any cluster")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"host": grafanacom.Host, "max_bytes": grafanacom.MaxBytes})
}

func unknownGnetID() error { return &jsonbody.UnknownFieldError{Field: "gnet_id"} }

// readByID turns a body's gnet_id into its grafana: false when it answered (the row is written). Without gnet_id the
// body stays as it is, and that is a refusal only for the route that asks one. The write permission on the body's
// cluster is checked before the read, so a person who may not import reads nothing from outside.
func (a *API) readByID(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write, body *importBody, byID bool) bool {
	if body.GnetID == 0 && !byID {
		return true
	}
	if body.GnetID != 0 && a.GrafanaCom == nil {
		row.bodyProblem(w, unknownGnetID())
		return false
	}
	if body.GnetID == 0 {
		row.invalid(w, []model.Problem{{Path: "gnet_id", Message: "is required: the dashboard's number on grafana.com"}})
		return false
	}
	if g := strings.TrimSpace(string(body.Grafana)); g != "" && g != "null" {
		row.invalid(w, []model.Problem{{Path: "gnet_id", Message: "is read in place of grafana: send one of them"}})
		return false
	}
	cluster := body.Cluster
	if cluster == "" {
		cluster = "*"
	}
	row.target("", cluster)
	if row.refuse(w, p, PermWrite, cluster) {
		return false
	}
	raw, err := a.GrafanaCom.Fetch(r.Context(), body.GnetID)
	if err != nil {
		var e *grafanacom.Error
		if !errors.As(err, &e) {
			e = &grafanacom.Error{Kind: grafanacom.KindFailed, Detail: "grafana.com could not be read"}
		}
		after := map[string]any{"gnet_id": body.GnetID, "reason": string(e.Kind)}
		switch e.Kind {
		case grafanacom.KindInvalidID:
			row.invalid(w, []model.Problem{{Path: "gnet_id", Message: e.Detail}})
		case grafanacom.KindNotFound:
			row.fail(w, http.StatusNotFound, errNotFound, e.Detail, after)
		case grafanacom.KindTooLarge:
			row.fail(w, http.StatusRequestEntityTooLarge, errInvalid, e.Detail, after)
		default:
			row.fail(w, http.StatusBadGateway, "upstream", e.Detail, after)
		}
		return false
	}
	// the file is held to what a body of this route is: its values and the range of its numbers
	n := jsonValues(raw)
	if n > maxBodyValues {
		row.fail(w, http.StatusRequestEntityTooLarge, errInvalid,
			fmt.Sprintf("The file of grafana.com holds more than %d JSON values, the most an import takes", maxBodyValues), map[string]any{"gnet_id": body.GnetID})
		return false
	}
	if number, bad := model.NumberPastRange(raw); bad {
		row.invalid(w, []model.Problem{{Path: "gnet_id", Message: numberPastRange{number}.Error()}})
		return false
	}
	body.Grafana = raw
	return true
}
