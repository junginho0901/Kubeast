package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The profile store's reads (dashboards module, chart features.profileStore): the profile types, label names and values,
// a flame graph over a range, its top functions and a pod's flame chart, through the log reads' door (resource.pod.read, pod logs as the
// person, namespaces of a limited grant, the pool's minute shared with log and trace reads, the folded rows). Only
// render, top, flamechart and series are audited (k8s.profiles.query); the lists are names, not profiles. With the module off nothing here
// is registered and /cluster/features has no profileStore.

// SetProfileStore turns on profile reads (chart features.profileStore).
func (h *Handler) SetProfileStore(s *profiles.Store) { h.profileStore = s }

// profileStoreFeature is /cluster/features' profileStore: nil (no key) with the module or the store off.
func (h *Handler) profileStoreFeature(ctx context.Context) map[string]interface{} {
	if h.profileStore == nil || !h.ModuleOn("dashboards") {
		return nil
	}
	listCtx, unread := k8s.WithListMark(ctx)
	out := map[string]interface{}{"enabled": true, "clusters": h.profileStore.ClusterIDs(listCtx)}
	if unread() {
		out["clustersUnread"] = true
	}
	id, _ := cluster.FromContext(ctx)
	if stores := h.profileStore.Stores(ctx, string(id)); len(stores) > 0 {
		list := make([]map[string]interface{}, 0, len(stores))
		for _, s := range stores {
			// shared is always true: every profile read is narrowed by the cluster's label value, so a store may hold other clusters' profiles.
			list = append(list, storeFeature(s.Name, s.DisplayName, s.Kind, s.Default, true, s.Install, false))
		}
		out["stores"] = list
	}
	return out
}

func (h *Handler) openProfileDoorIn(w http.ResponseWriter, r *http.Request, action string, prepare func() error, after func() json.RawMessage, pool *logDoorPool) bool {
	var limit int
	if h.profileStore != nil {
		limit = h.profileStore.Config().PerUserPerMinute
	}
	return h.openReadDoorIn(w, r, readStore{h.profileStore, "profile store", "profile reads", limit}, "", action, prepare, after, pool)
}

// profileWindow reads start/end (RFC 3339) or since and checks them against the store's range.
func (h *Handler) profileWindow(r *http.Request) (time.Time, time.Time, error) {
	q := r.URL.Query()
	var start, end time.Time
	for key, dst := range map[string]*time.Time{"start": &start, "end": &end} {
		if v := q.Get(key); v != "" {
			t, err := time.Parse(time.RFC3339Nano, v)
			if err != nil {
				return start, end, fmt.Errorf("%s must be RFC 3339", key)
			}
			*dst = t
		}
	}
	if v := q.Get("since"); v != "" {
		if q.Get("start") != "" {
			return start, end, fmt.Errorf("since and start are exclusive")
		}
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			return start, end, fmt.Errorf("since must be a positive duration")
		}
		if end.IsZero() {
			end = time.Now()
		}
		start = end.Add(-d)
	}
	err := h.profileStore.Config().NormalizeRange(&start, &end, time.Now())
	return start, end, err
}

// profileFilter reads type, service, pod and the repeated label=name=value of a read.
func profileFilter(r *http.Request) (profiles.Filter, error) {
	q := r.URL.Query()
	f := profiles.Filter{Type: q.Get("type"), Service: q.Get("service"), Pod: q.Get("pod")}
	if f.Type == "" {
		return f, fmt.Errorf("type (a profile type ID) is required")
	}
	if all := q["label"]; len(all) > 0 {
		if len(all) > 10 {
			return f, fmt.Errorf("label may be given at most 10 times")
		}
		f.Labels = map[string]string{}
		for _, l := range all {
			name, value, ok := strings.Cut(l, "=")
			if !ok || name == "" || value == "" {
				return f, fmt.Errorf("label is name=value")
			}
			f.Labels[name] = value
		}
	}
	return f, nil
}

func profileReadStatus(err error) int {
	var se *profiles.StoreError
	switch {
	case errors.Is(err, profiles.ErrInvalidRequest), errors.Is(err, profiles.ErrTooLarge):
		return http.StatusBadRequest
	case errors.Is(err, profiles.ErrScopeUnsupported):
		return http.StatusForbidden
	case errors.As(err, &se) && se.Status == http.StatusBadRequest:
		return http.StatusBadRequest
	case errors.Is(err, profiles.ErrNotConfigured), errors.Is(err, profiles.ErrNotServed):
		return http.StatusNotFound
	case errors.Is(err, profiles.ErrFlameMoment):
		return http.StatusUnprocessableEntity
	case errors.Is(err, profiles.ErrNamesUnreadable):
		return http.StatusServiceUnavailable
	case errors.Is(err, profiles.ErrTimeout):
		return http.StatusGatewayTimeout
	}
	return http.StatusBadGateway
}

// profileSource carries ?source= (the name of one of the cluster's registered profile stores) into the request's
// context; a value that is no store name is a 400.
func profileSource(w http.ResponseWriter, r *http.Request) (*http.Request, bool) {
	source := r.URL.Query().Get("source")
	if source == "" {
		return r, true
	}
	if err := cluster.ValidSourceName(source); err != nil {
		response.Error(w, http.StatusBadRequest, "source: "+err.Error())
		return r, false
	}
	return r.WithContext(profiles.WithSource(r.Context(), source)), true
}

func profileAudit(kind string, f profiles.Filter, effective string, start, end time.Time, source string, counts map[string]interface{}) json.RawMessage {
	after := map[string]interface{}{"kind": kind, "type": f.Type, "range_seconds": int64(end.Sub(start).Seconds())}
	if r := []rune(effective); len(r) > 1200 {
		effective = string(r[:1200])
	}
	if effective != "" {
		after["effective"] = effective
	}
	if source != "" {
		after["source"] = source
	}
	for k, v := range counts {
		after[k] = v
	}
	b, _ := json.Marshal(after)
	return b
}

// profileReadIn runs one audited profile read (render, top, flamechart, series): the door, the read, the audit row, the answer. The
// read takes the context it is given, which names the store ?source= asked for; the caller's own request does not.
func (h *Handler) profileReadIn(w http.ResponseWriter, r *http.Request, kind string, p *QueryPool, read func(ctx context.Context, sc profiles.Scope, f profiles.Filter, start, end time.Time) (interface{}, string, map[string]interface{}, error)) {
	r, ok := profileSource(w, r)
	if !ok {
		return
	}
	id, _ := cluster.FromContext(r.Context())
	source := r.URL.Query().Get("source")
	var f profiles.Filter
	var start, end time.Time
	var effective string
	var counts map[string]interface{}
	var scoped []string
	after := func() json.RawMessage {
		if len(scoped) > 0 {
			counts = withNamespaces(counts, scoped)
		}
		if k, err := h.profileStore.Kind(r.Context(), string(id)); err == nil && k == profiles.KindParca {
			if counts == nil {
				counts = map[string]interface{}{}
			}
			counts["store_kind"] = k
		}
		return profileAudit(kind, f, effective, start, end, source, counts)
	}
	prepare := func() (err error) {
		if f, err = profileFilter(r); err != nil {
			return err
		}
		if err = profiles.CheckType(f.Type); err != nil {
			return err
		}
		start, end, err = h.profileWindow(r)
		return err
	}
	payload, _ := auth.FromContext(r.Context())
	door := p.door(func(ns []string) { scoped = ns }, func() logRead {
		return logRead{person: payload.UserID, cluster: string(id), route: "profiles " + kind, namespaces: scoped, query: profileFoldTarget(r, f, source), start: start, end: end}
	})
	if !h.openProfileDoorIn(w, r, "k8s.profiles.query", prepare, after, door) {
		return
	}
	out, eff, c, rerr := read(r.Context(), profiles.Scope{Cluster: string(id), Namespaces: scoped}, f, start, end)
	effective, counts = eff, c
	outcome := "200"
	if rerr != nil {
		outcome = strconv.Itoa(profileReadStatus(rerr))
	}
	if errors.Is(rerr, profiles.ErrScopeUnsupported) {
		outcome = "denied"
	}
	if werr := h.recordLogRead(r, p, door.readOf(), outcome, "k8s.profiles.query", auditNamespace("", scoped), rerr, after()); werr != nil {
		h.refuseUnaudited(w, r, werr)
		return
	}
	if rerr != nil {
		response.Error(w, profileReadStatus(rerr), response.Public(rerr))
		return
	}
	response.JSON(w, http.StatusOK, out)
}

// profileFoldTarget is what tells two profile reads apart in the audit fold, beyond the range: the filter, the store, the
// limit, and the two parameters that change what is read from the same filter and range — the label a series is split by
// and how far back a top is compared with. Two reads that differ in either are two rows, not one.
func profileFoldTarget(r *http.Request, f profiles.Filter, source string) string {
	q := r.URL.Query()
	target := f.Type + "|" + f.Service + "|" + f.Pod + "|" + source + "|" + q.Get("limit")
	for _, l := range q["label"] {
		target += "|" + l
	}
	if by := q.Get("by"); by != "" {
		target += "|by=" + by
	}
	if before := q.Get("compare_before"); before != "" {
		target += "|compare_before=" + before
	}
	return target
}

func (h *Handler) serveProfileRender(w http.ResponseWriter, r *http.Request, p *QueryPool) {
	h.profileReadIn(w, r, "render", p, func(ctx context.Context, sc profiles.Scope, f profiles.Filter, start, end time.Time) (interface{}, string, map[string]interface{}, error) {
		res, err := h.profileStore.Render(ctx, sc, f, start, end)
		counts := map[string]interface{}{"levels": len(res.Levels)}
		if res.Cut {
			counts["levels_cut"] = res.LevelsCut
		}
		return res, res.EffectiveQuery, counts, err
	})
}

func (h *Handler) serveProfileFlameChart(w http.ResponseWriter, r *http.Request, p *QueryPool) {
	h.profileReadIn(w, r, "flamechart", p, func(ctx context.Context, sc profiles.Scope, f profiles.Filter, start, end time.Time) (interface{}, string, map[string]interface{}, error) {
		res, err := h.profileStore.FlameChart(ctx, sc, f, start, end)
		counts := map[string]interface{}{"lanes": len(res.Lanes), "bars": len(res.Bars)}
		if res.Truncated {
			counts["bars_cut"], counts["lanes_cut"] = res.BarsCut, res.LanesCut
		}
		if res.StepMs > 0 {
			counts["step_ms"] = res.StepMs
		}
		return res, res.EffectiveQuery, counts, err
	})
}

// maxCompareBefore is the furthest back compare_before may reach.
const maxCompareBefore = 90 * 24 * time.Hour

// compareBefore reads ?compare_before= (a whole number and m, h or d: 30m, 1h, 1d); "" is no comparison.
func compareBefore(v string) (time.Duration, error) {
	if v == "" {
		return 0, nil
	}
	if len(v) < 2 || len(v) > 4 {
		return 0, fmt.Errorf("compare_before is a number and m, h or d, such as 1h or 1d")
	}
	n, err := strconv.Atoi(v[:len(v)-1])
	unit := map[byte]time.Duration{'m': time.Minute, 'h': time.Hour, 'd': 24 * time.Hour}[v[len(v)-1]]
	if err != nil || n < 1 || v[0] == '+' || unit == 0 {
		return 0, fmt.Errorf("compare_before is a number and m, h or d, such as 1h or 1d")
	}
	if d := time.Duration(n) * unit; d <= maxCompareBefore {
		return d, nil
	}
	return 0, fmt.Errorf("compare_before is at most 90d")
}

func (h *Handler) serveProfileTop(w http.ResponseWriter, r *http.Request, p *QueryPool) {
	shift, err := compareBefore(r.URL.Query().Get("compare_before"))
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	h.profileReadIn(w, r, "top", p, func(ctx context.Context, sc profiles.Scope, f profiles.Filter, start, end time.Time) (interface{}, string, map[string]interface{}, error) {
		res, err := h.profileStore.TopCompared(ctx, sc, f, start, end, queryParamInt(r, "limit", 10), shift)
		counts := map[string]interface{}{"functions": len(res.Functions)}
		if shift > 0 {
			counts["compare_before_seconds"] = int64(shift.Seconds())
		}
		return res, res.EffectiveQuery, counts, err
	})
}

// serveProfileList answers the profile types (kind types) or the label names, or with ?label= its values (kind labels):
// names, not profiles, so the read takes the door but writes no row.
func (h *Handler) serveProfileList(w http.ResponseWriter, r *http.Request, kind string, p *QueryPool) {
	r, ok := profileSource(w, r)
	if !ok {
		return
	}
	id, _ := cluster.FromContext(r.Context())
	var start, end time.Time
	var scoped []string
	prepare := func() (err error) {
		start, end, err = h.profileWindow(r)
		if err == nil && kind == "labels" {
			if l := r.URL.Query().Get("label"); l != "" && !profileLabelOK(l) {
				err = fmt.Errorf("label %q is not a label name", l)
			}
		}
		return err
	}
	if !h.openProfileDoorIn(w, r, "", prepare, nil, p.door(func(ns []string) { scoped = ns }, nil)) {
		return
	}
	var out interface{}
	var err error
	var cut bool
	sc := profiles.Scope{Cluster: string(id), Namespaces: scoped}
	if kind == "types" {
		out, err = h.profileStore.Types(r.Context(), sc, start, end)
	} else {
		out, cut, err = h.profileStore.LabelsOfType(r.Context(), sc, r.URL.Query().Get("type"), r.URL.Query().Get("label"), start, end)
	}
	if err != nil {
		response.Error(w, profileReadStatus(err), response.Public(err))
		return
	}
	answer := map[string]interface{}{kind: out}
	if cut {
		answer["truncated"] = true
	}
	response.JSON(w, http.StatusOK, answer)
}

func profileLabelOK(l string) bool {
	if l == "" || len(l) > 100 {
		return false
	}
	for i, c := range l {
		switch {
		case c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'):
		case i > 0 && c >= '0' && c <= '9':
		default:
			return false
		}
	}
	return true
}

// serveProfileStatus answers whether the cluster's profile store is read and answers: 404 when the cluster has none;
// while its settings cannot be read, available false with the refusal, as Configured counts such a cluster as having one.
func (h *Handler) serveProfileStatus(w http.ResponseWriter, r *http.Request) {
	r, ok := profileSource(w, r)
	if !ok {
		return
	}
	id, _ := cluster.FromContext(r.Context())
	if h.profileStore == nil || !h.profileStore.Configured(r.Context(), string(id)) {
		response.Error(w, http.StatusNotFound, "profile store is not configured for this cluster")
		return
	}
	if err := h.requirePermissionForCluster(r, "resource.pod.read"); err != nil {
		h.handleError(w, err)
		return
	}
	// the kind is not known while the cluster's settings cannot be read
	kind, err := h.profileStore.Kind(r.Context(), string(id))
	if err != nil {
		kind = profiles.KindPyroscope
	}
	out := map[string]interface{}{"available": true, "kind": kind}
	if err := h.profileStore.Ready(r.Context(), string(id)); err != nil && !errors.Is(err, profiles.ErrNotServed) {
		out["available"], out["message"] = false, response.Public(err)
	}
	response.JSON(w, http.StatusOK, out)
}

// ProfileStatus, ProfileTypes, ProfileLabels, ProfileRender and ProfileTop back GET /api/v1/profiles/{status,types,
// labels,render,top} of the whole service (with the module on and the query pool off).
func (h *Handler) ProfileStatus(w http.ResponseWriter, r *http.Request) { h.serveProfileStatus(w, r) }
func (h *Handler) ProfileTypes(w http.ResponseWriter, r *http.Request) {
	h.serveProfileList(w, r, "types", nil)
}
func (h *Handler) ProfileLabels(w http.ResponseWriter, r *http.Request) {
	h.serveProfileList(w, r, "labels", nil)
}
func (h *Handler) ProfileRender(w http.ResponseWriter, r *http.Request) {
	h.serveProfileRender(w, r, nil)
}
func (h *Handler) ProfileTop(w http.ResponseWriter, r *http.Request) { h.serveProfileTop(w, r, nil) }
func (h *Handler) ProfileFlameChart(w http.ResponseWriter, r *http.Request) {
	h.serveProfileFlameChart(w, r, nil)
}

// The query pool's own: a read made for a dashboard the person may read takes the pool's log minute and folds its rows.

func (p *QueryPool) ProfileStatus(w http.ResponseWriter, r *http.Request) {
	p.h.serveProfileStatus(w, r)
}
func (p *QueryPool) ProfileTypes(w http.ResponseWriter, r *http.Request) {
	p.h.serveProfileList(w, r, "types", p.forLogRead(r))
}
func (p *QueryPool) ProfileLabels(w http.ResponseWriter, r *http.Request) {
	p.h.serveProfileList(w, r, "labels", p.forLogRead(r))
}
func (p *QueryPool) ProfileRender(w http.ResponseWriter, r *http.Request) {
	p.h.serveProfileRender(w, r, p.forLogRead(r))
}
func (p *QueryPool) ProfileTop(w http.ResponseWriter, r *http.Request) {
	p.h.serveProfileTop(w, r, p.forLogRead(r))
}
func (p *QueryPool) ProfileFlameChart(w http.ResponseWriter, r *http.Request) {
	p.h.serveProfileFlameChart(w, r, p.forLogRead(r))
}
