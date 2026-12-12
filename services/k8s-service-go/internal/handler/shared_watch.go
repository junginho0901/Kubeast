package handler

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// SharedSwitch changes the shared live lists' off list (sharedwatch.Switcher): it stores it, applies it on this server
// and tells the others. version is the new one, before the list it replaced.
type SharedSwitch interface {
	SetOff(ctx context.Context, off sharedwatch.Off, reason, by string) (version int64, before sharedwatch.Off, err error)
}

const (
	actionShareSwitch = "k8s.livelist.share_switch"
	// sharedSwitchReasonMax is the longest reason, in characters, as a person's text elsewhere.
	sharedSwitchReasonMax = 500
)

type sharedSwitchRequest struct {
	Off    sharedwatch.Off `json:"off"`
	Reason string          `json:"reason"`
}

// PutSharedWatchOff turns shared live lists off, or on again within what the chart turns on, while the servers run:
// PUT /api/v1/sharedwatch/off {"off": {"all", "groups", "kinds", "clusters", "listReads", "firstRows", "checkFirstRows"}, "reason"}. Only a global admin, with a reason; the
// answer is the new version and the off list. Every replica applies it within six seconds, at once where Redis carries
// the notice. With the sharing off the route answers 404.
func (h *Handler) PutSharedWatchOff(w http.ResponseWriter, r *http.Request) {
	if h.sharedSwitch == nil {
		response.Error(w, http.StatusNotFound, "shared live lists are off (features.sharedWatch)")
		return
	}
	refuse := func(status int, message string, after any) {
		_ = h.recordAuditAs(r, audit.ServiceK8s, actionShareSwitch, "livelist", "sharedwatch", "", errors.New(message), nil, audit.MustJSON(after))
		response.Error(w, status, message)
	}
	if !isGlobalAdmin(r) {
		refuse(http.StatusForbidden, "forbidden: changing the shared live lists' off list requires a global admin", map[string]any{})
		return
	}
	var req sharedSwitchRequest
	if err := jsonbody.Decode(http.MaxBytesReader(w, r.Body, 64<<10), &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid JSON body", err))
		return
	}
	reason := strings.TrimSpace(req.Reason)
	switch {
	case reason == "":
		refuse(http.StatusBadRequest, "reason: required", map[string]any{"off": req.Off})
		return
	case utf8.RuneCountInString(reason) > sharedSwitchReasonMax:
		refuse(http.StatusBadRequest, "reason: up to "+strconv.Itoa(sharedSwitchReasonMax)+" characters", map[string]any{"off": req.Off})
		return
	}
	if err := req.Off.Check(); err != nil {
		refuse(http.StatusBadRequest, "off: "+err.Error()+" (groups: nodes, clusterScoped, namespaced; kinds: the resources of the clusterScoped and namespaced groups)", map[string]any{"off": req.Off, "reason": reason})
		return
	}
	payload, _ := auth.FromContext(r.Context())
	version, before, err := h.sharedSwitch.SetOff(r.Context(), req.Off, reason, payload.Email)
	after := map[string]any{"off": req.Off, "version": version, "reason": reason}
	_ = h.recordAuditAs(r, audit.ServiceK8s, actionShareSwitch, "livelist", "sharedwatch", "", err, audit.MustJSON(map[string]any{"off": before}), audit.MustJSON(after))
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]any{"version": version, "off": req.Off})
}
