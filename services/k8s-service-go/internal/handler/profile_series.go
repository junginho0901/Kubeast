package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
)

// ProfileSeries handles GET /api/v1/profiles/series?by=<label>: one profile (type, service, pod, label as the render
// read takes them) split by the values of a label, each with its share of the range, the largest first, at most 50.
// The read, the door, the per-person minute, the namespaces of a limited grant and the audit row are those of render
// and top. A store that cannot split answers the label's values with noTotals.
func (h *Handler) ProfileSeries(w http.ResponseWriter, r *http.Request) {
	h.serveProfileSeries(w, r, nil)
}

// ProfileSeries is the query pool's own door of the read above.
func (p *QueryPool) ProfileSeries(w http.ResponseWriter, r *http.Request) {
	p.h.serveProfileSeries(w, r, p.forLogRead(r))
}

func (h *Handler) serveProfileSeries(w http.ResponseWriter, r *http.Request, p *QueryPool) {
	h.profileReadIn(w, r, "series", p, func(ctx context.Context, sc profiles.Scope, f profiles.Filter, start, end time.Time) (interface{}, string, map[string]interface{}, error) {
		by := r.URL.Query().Get("by")
		res, err := h.profileStore.Series(ctx, sc, f, by, start, end)
		counts := map[string]interface{}{"values": len(res.Items)}
		if profileLabelOK(by) {
			counts["by"] = by
		}
		return res, res.EffectiveQuery, counts, err
	})
}
