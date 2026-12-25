package handler

// What the alert engine holds, for reading: the series of the rules, their history, and the engine's own status.

import (
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// ListAlertInstances is GET /api/v1/alertengine/instances?cluster=&rule_id=&state=.
func (h *Handler) ListAlertInstances(w http.ResponseWriter, r *http.Request) {
	if !h.alertReady(w) {
		return
	}
	scope, ok := alertListScope(w, r)
	if !ok {
		return
	}
	limit, offset, ok := alertPage(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	ruleID, state := q.Get("rule_id"), q.Get("state")
	if ruleID != "" && !validAlertID(ruleID) {
		response.Error(w, http.StatusBadRequest, "rule_id is no rule id")
		return
	}
	if !slices.Contains([]string{"", "normal", "pending", "firing"}, state) {
		response.Error(w, http.StatusBadRequest, "state is normal, pending or firing")
		return
	}
	items, total, err := h.engineStore.Instances(r.Context(), scope, ruleID, state, limit, offset)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]any{"items": orEmpty(items), "total": total, "limit": limit, "offset": offset})
}

// historyCursorMax is the last microsecond of the year 9999.
const historyCursorMax = 253_402_300_799_999_999

// ListAlertHistory is GET /api/v1/alertengine/history?cluster=&rule_id=&fingerprint=&before=. It goes on from before,
// the "next" of the page read last.
func (h *Handler) ListAlertHistory(w http.ResponseWriter, r *http.Request) {
	if !h.alertReady(w) {
		return
	}
	scope, ok := alertListScope(w, r)
	if !ok {
		return
	}
	limit, _, ok := alertPage(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	if q.Has("offset") {
		response.Error(w, http.StatusBadRequest, "the history pages with before, not offset")
		return
	}
	ruleID, fingerprint := q.Get("rule_id"), q.Get("fingerprint")
	if (ruleID != "" && !validAlertID(ruleID)) || (fingerprint != "" && !validAlertID(fingerprint)) {
		response.Error(w, http.StatusBadRequest, "rule_id or fingerprint is no id")
		return
	}
	// a fingerprint is one alert's only within its rule
	if fingerprint != "" && ruleID == "" {
		response.Error(w, http.StatusBadRequest, "fingerprint needs rule_id")
		return
	}
	var before *alertrules.HistoryCursor
	if s := q.Get("before"); s != "" {
		at, id, found := strings.Cut(s, ":")
		micro, err1 := strconv.ParseInt(at, 10, 64)
		row, err2 := strconv.ParseInt(id, 10, 64)
		// a time past the year 9999 is one no row holds and the database may not take
		if !found || err1 != nil || err2 != nil || micro < 0 || micro > historyCursorMax || row < 0 {
			response.Error(w, http.StatusBadRequest, "before is the next of an earlier page")
			return
		}
		before = &alertrules.HistoryCursor{At: time.UnixMicro(micro).UTC(), ID: row}
	}
	items, err := h.engineStore.History(r.Context(), scope, ruleID, fingerprint, before, limit)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	next := ""
	if len(items) == limit {
		last := items[len(items)-1]
		next = strconv.FormatInt(last.At.UnixMicro(), 10) + ":" + strconv.FormatInt(last.ID, 10)
	}
	response.JSON(w, http.StatusOK, map[string]any{"items": orEmpty(items), "next": next})
}

// GetAlertEngineStatus is GET /api/v1/alertengine/status, for whoever may read the rules of some cluster.
func (h *Handler) GetAlertEngineStatus(w http.ResponseWriter, r *http.Request) {
	if !h.alertReady(w) {
		return
	}
	p, ok := alertCaller(w, r)
	if !ok {
		return
	}
	if alertScope(p).Empty() {
		refuseAlert(w, http.StatusForbidden)
		return
	}
	status, err := h.engineStore.Status(r.Context())
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, status)
}
