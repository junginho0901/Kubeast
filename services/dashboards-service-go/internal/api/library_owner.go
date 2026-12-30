package api

// The change of owner of a shared library panel or variable: by its owner or an administrator of its cluster.

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The audit actions of the change of owner of a library item (docs/audit-log-plan.md §5-2).
const (
	ActionLibraryTransfer  = "dashboard.library_panel.transfer"
	ActionVariableTransfer = "dashboard.library_variable.transfer"
)

// maxVariableName is the length of model.VariableNamePattern.
const maxVariableName = 64

// libraryItem is what a change of owner reads of a library panel or variable.
type libraryItem struct {
	variable                                     bool
	noun, gone                                   string
	id, name, folder, cluster, owner, visibility string
}

// mayTransferItem is whether the screen offers p a change of owner of a library item.
func (a *API) mayTransferItem(p auth.TokenPayload, owner, visibility, cluster string) bool {
	return a.Admin != nil && a.Grants != nil && visibility == store.Shared && may(p, PermWrite, cluster) && !limitedTo(p, cluster) &&
		(owner == p.UserID || manages(p, cluster))
}

// numberedName is name with the number n, cut so that it stays a name a save takes. A variable's name takes "_" and
// no dash (model's rule of a variable's name).
func numberedName(name string, n int, variable bool) string {
	suffix := fmt.Sprintf("-%d", n)
	if variable {
		suffix = fmt.Sprintf("_%d", n)
	}
	limit := maxTitle
	if variable {
		limit = maxVariableName
	}
	if r := []rune(name); len(r)+len(suffix) > limit {
		name = string(r[:limit-len(suffix)])
	}
	return name + suffix
}

func (a *API) libraryTransfer(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.libraryOff(w) || a.adminOff(w) {
		return
	}
	row := a.beginLibrary(r, p, ActionLibraryTransfer)
	l, ok := a.writeLibrary(w, r, p, row)
	if !ok {
		return
	}
	a.transferItem(w, r, p, row, libraryItem{noun: "panel", gone: noLibraryPanelID, id: l.ID, name: l.Name, folder: l.Folder, cluster: l.Cluster, owner: l.Owner, visibility: l.Visibility})
}

func (a *API) variableTransfer(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.variablesOff(w) || a.adminOff(w) {
		return
	}
	row := a.beginVariable(r, p, ActionVariableTransfer)
	v, ok := a.writeVariable(w, r, p, row)
	if !ok {
		return
	}
	a.transferItem(w, r, p, row, libraryItem{variable: true, noun: "variable", gone: noLibraryVariableID, id: v.ID, name: v.Name, folder: v.Folder, cluster: v.Cluster, owner: v.Owner, visibility: v.Visibility})
}

func (a *API) transferItem(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write, it libraryItem) {
	owner := it.owner == p.UserID
	if !owner && !manages(p, it.cluster) {
		row.fail(w, http.StatusForbidden, errPermission, "Only its owner or an administrator of its cluster gives a library "+it.noun+" another owner",
			map[string]any{"permission": PermManage, "cluster": it.cluster})
		return
	}
	// the body is read before what the item is like, and after who may ask
	var body transferBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	if it.visibility != store.Shared {
		row.fail(w, http.StatusBadRequest, errInvalid, "Only a shared library "+it.noun+" is given another owner", nil)
		return
	}
	to := body.Owner
	switch {
	case to == "" || utf8.RuneCountInString(to) > maxAuthor || !utf8.ValidString(to) || strings.ContainsRune(to, 0):
		row.fail(w, http.StatusBadRequest, errInvalid, "owner_user_id is a user's id", nil)
		return
	case to == it.owner:
		row.fail(w, http.StatusBadRequest, errInvalid, "Its owner has it already", nil)
		return
	}
	people, err := a.Grants.People(r.Context(), []string{to})
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	found, there := people[to]
	if !there {
		row.fail(w, http.StatusBadRequest, errInvalid, "No user has this id", nil)
		return
	}
	names := []string{it.name}
	for n := 2; n <= nameTries; n++ {
		names = append(names, numberedName(it.name, n, it.variable))
	}
	name, err := a.Admin.FreeLibraryName(r.Context(), it.variable, to, it.folder, names)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	taken := "The new owner's library " + it.noun + "s of this folder have the name and its numbered ones"
	if name == "" {
		row.fail(w, http.StatusConflict, errNameTaken, taken, nil)
		return
	}
	before := map[string]any{"owner": it.owner}
	after := map[string]any{"owner": to, "by_admin": !owner}
	if name != it.name {
		after["name"] = name
	}
	a.readTeamsAhead(r.Context(), p)
	err = a.Admin.TransferLibrary(r.Context(), it.variable, it.id, to, name, checked(func(h store.Held) *refusal {
		if e := a.libraryStillWritable(r.Context(), p, h, it.gone); e != nil {
			return e
		}
		if h.Owner != it.owner || h.Cluster != it.cluster || h.Visibility != it.visibility || h.Name != it.name || h.Folder != it.folder {
			return &refusal{http.StatusConflict, errVersionConflict, "The library " + it.noun + " changed while this was asked: try again", nil}
		}
		return nil
	}))
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, after)
	case errors.Is(err, store.ErrNameTaken):
		row.fail(w, http.StatusConflict, errNameTaken, taken, after)
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, it.gone, after)
	case err != nil:
		row.store(before, after, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(before, after, "")
		found.ID = to
		answer := transferAnswer{Owner: personEnvelope(found), Name: name}
		if name != it.name {
			answer.RenamedFrom = it.name
		}
		writeJSON(w, http.StatusOK, answer)
	}
}
