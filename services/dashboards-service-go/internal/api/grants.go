package api

// One dashboard given to a person or a team, "view" or "edit", beside its visibility. Its owner and the administrators of
// its cluster who manage it give and take back (access.go mayGive), and read who has it (GET /{id}/access); the people
// to name are searched by those who write a dashboard somewhere (GET /people). Each change leaves a
// dashboard.dashboard.grant or .revoke row, on success and on failure.

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The audit actions of the grants (docs/audit-log-plan.md §5-2).
const (
	ActionGrant  = "dashboard.dashboard.grant"
	ActionRevoke = "dashboard.dashboard.revoke"
)

const (
	errGrantLimit = "grant_limit"
	noGivingHere  = "Only its owner or an administrator of its cluster gives others a dashboard and sees who has it"
	// The shortest and longest search of people, and the most it answers.
	peopleSearchMin = 2
	peopleSearchMax = 100
	peopleChoices   = 20
)

func (a *API) grantRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/people", a.people)
	r.Get("/{id}/access", a.accessRead)
	r.With(writable).Put("/{id}/grants/{kind}/{principal}", a.grantPut)
	r.With(writable).Delete("/{id}/grants/{kind}/{principal}", a.grantRemove)
}

func (a *API) grantsOff(w http.ResponseWriter) bool {
	if a.Grants == nil {
		writeError(w, http.StatusNotFound, "Giving a dashboard to people is not served here")
		return true
	}
	return false
}

type personEnvelope struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
}

// people is GET /people?q=: up to 20 users whose name or email holds q, for those who write a dashboard on some cluster.
func (a *API) people(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.grantsOff(w) {
		return
	}
	if c := writableClusters(p); !c.Every && len(c.Only) == 0 {
		writeError(w, http.StatusForbidden, "You do not hold "+PermWrite+" on any cluster")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if n := utf8.RuneCountInString(q); n < peopleSearchMin || n > peopleSearchMax {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("q is %d to %d characters", peopleSearchMin, peopleSearchMax))
		return
	}
	found, err := a.Grants.PeopleSearch(r.Context(), q, peopleChoices)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	out := make([]personEnvelope, 0, len(found))
	for _, one := range found {
		out = append(out, personEnvelope(one))
	}
	writeJSON(w, http.StatusOK, map[string]any{"people": out})
}

type grantEnvelope struct {
	Kind      string     `json:"kind"`
	Principal string     `json:"principal"`
	Name      string     `json:"name"`
	Email     string     `json:"email,omitempty"`
	Level     string     `json:"level"`
	Origin    string     `json:"origin"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	CreatedBy string     `json:"created_by_user_id"`
	CreatedAt time.Time  `json:"created_at"`
}

// accessRead is GET /{id}/access: who owns the dashboard, its visibility and whom it is given to. A passed row is left
// out, an administrator's and a former owner's apart: they say when one last opened it and who transferred it.
func (a *API) accessRead(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.grantsOff(w) {
		return
	}
	d, ok := a.readOne(w, r, p)
	if !ok {
		return
	}
	if !a.mayGive(r.Context(), p, dashboardFacts(d)) {
		writeError(w, http.StatusForbidden, noGivingHere)
		return
	}
	rows, err := a.Grants.GrantList(r.Context(), d.Doc.Metadata.ID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	found, err := a.Grants.People(r.Context(), []string{d.Owner})
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	now := time.Now()
	grants := []grantEnvelope{}
	for _, g := range rows {
		if !g.Live(now) && g.Origin != store.OriginAdmin && g.Origin != store.OriginTransfer {
			continue
		}
		grants = append(grants, grantEnvelope{Kind: g.Kind, Principal: g.Principal, Name: g.Name, Email: g.Email, Level: g.Level,
			Origin: g.Origin, ExpiresAt: g.ExpiresAt, CreatedBy: g.CreatedBy, CreatedAt: g.CreatedAt})
	}
	owner := found[d.Owner]
	owner.ID = d.Owner
	answer := map[string]any{"owner": personEnvelope(owner), "visibility": d.Visibility, "teams": d.Teams,
		"edit_access": d.EditAccess, "grants": grants}
	// the folder's list that holds for a shared dashboard, so its owner knows who else sees it
	if d.Visibility == store.Shared && a.Folders != nil {
		lists, ok := a.folderLists(r.Context(), p)
		if !ok {
			writeError(w, http.StatusInternalServerError, foldersUnreadDetail)
			return
		}
		if list := store.Governing(lists, d.Doc.Metadata.Folder); list != nil {
			named, err := a.Folders.Folder(r.Context(), list.ID)
			if err != nil && !errors.Is(err, store.ErrNotFound) {
				response.InternalError(w, r, err)
				return
			}
			if err == nil {
				answer["folder"] = folderEnvelopeOf(named)
			}
		}
	}
	writeJSON(w, http.StatusOK, answer)
}

// grantFacts is what an audit row holds of a grant: ids alone, no name.
func grantFacts(g store.Grant) map[string]any {
	return map[string]any{"kind": g.Kind, "principal": g.Principal, "level": g.Level, "origin": g.Origin}
}

// giving is the dashboard of the route's id for a grant or its removal, and the kind and principal of the route: the
// refusals of a write of the dashboard, then of one who does not give it.
func (a *API) giving(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write) (d store.Dashboard, kind, principal string, ok bool) {
	current, ok := a.writeOne(w, r, p, row)
	if !ok || !readsToWrite(w, p, row, current) {
		return d, "", "", false
	}
	if !a.mayGive(r.Context(), p, dashboardFacts(current)) {
		row.fail(w, http.StatusForbidden, errPermission, noGivingHere, map[string]any{"permission": "owner", "cluster": current.Doc.Metadata.Scope.Cluster})
		return d, "", "", false
	}
	kind, principal = chi.URLParam(r, "kind"), chi.URLParam(r, "principal")
	if kind != store.GrantUser && kind != store.GrantTeam || principal == "" || utf8.RuneCountInString(principal) > maxAuthor ||
		!utf8.ValidString(principal) || strings.ContainsRune(principal, 0) {
		row.fail(w, http.StatusBadRequest, errInvalid, `A grant names a "user" or a "team" by its id`, nil)
		return d, "", "", false
	}
	return current, kind, principal, true
}

// stillGives is a grant's check of the row it holds.
func (a *API) stillGives(r *http.Request, p auth.TokenPayload, h store.Held) *refusal {
	if e := a.stillWritable(r.Context(), p, h); e != nil {
		return e
	}
	if !a.mayGive(r.Context(), p, heldFacts(h)) {
		return &refusal{http.StatusForbidden, errPermission, noGivingHere, map[string]any{"permission": "owner", "cluster": h.Cluster}}
	}
	return nil
}

// grantSubject checks that the named one is there and is not the caller or the owner; the refusal is answered.
func (a *API) grantSubject(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write, owner, kind, principal string) bool {
	refuse := func(msg string) bool {
		row.fail(w, http.StatusBadRequest, errInvalid, msg, nil)
		return false
	}
	if kind == store.GrantUser {
		switch principal {
		case p.UserID:
			return refuse("You cannot give a dashboard to yourself")
		case owner:
			return refuse("Its owner has it already")
		}
		found, err := a.Grants.People(r.Context(), []string{principal})
		if err != nil {
			row.store(nil, nil, err.Error())
			response.InternalError(w, r, err)
			return false
		}
		if _, ok := found[principal]; !ok {
			return refuse("No user has this id")
		}
		return true
	}
	id, err := strconv.Atoi(principal)
	if a.Teams == nil || err != nil || id < 1 || strconv.Itoa(id) != principal {
		return refuse("No team has this id")
	}
	known, err := a.Teams.TeamsOffered(r.Context(), []int{id})
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return false
	}
	if !slices.Contains(known, id) {
		return refuse("No team has this id")
	}
	return true
}

// givenReach refuses the giving of a dashboard that names what p may not give others to read; the refusal is answered.
func (a *API) givenReach(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write, current store.Dashboard) bool {
	filled, err := a.resolveLinked(r.Context(), p, current.Doc, nil)
	if err == nil {
		var reach []model.Problem
		if reach, err = a.reachProblems(r.Context(), p, &filled, store.Shared, nil); err == nil {
			if len(reach) > 0 {
				row.invalid(w, reach)
				return false
			}
			return true
		}
	}
	row.store(nil, nil, err.Error())
	response.InternalError(w, r, err)
	return false
}

type grantBody struct {
	Level string `json:"level"`
	// Was is the level the screen showed, "" for no line: another there now is 409 line_changed. A body without it is
	// written whatever is there.
	Was *string `json:"was"`
}

const (
	errLineChanged    = "line_changed"
	lineChangedDetail = "Someone else changed this line: read it again"
)

func (a *API) grantPut(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.grantsOff(w) {
		return
	}
	row := a.begin(r, p, ActionGrant)
	current, kind, principal, ok := a.giving(w, r, p, row)
	if !ok || refuseProvisioned(w, p, row, current) {
		return
	}
	var body grantBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	if body.Level != store.LevelView && body.Level != store.LevelEdit {
		row.fail(w, http.StatusBadRequest, errInvalid, `level is "view" or "edit"`, nil)
		return
	}
	if !a.grantSubject(w, r, p, row, current.Owner, kind, principal) {
		return
	}
	// A new reader: what the dashboard names is checked as a save that others read is, all of it. A shared one is read
	// already, and a change of the level of a live row makes no reader.
	had := store.GivenAlready(current.Grants, kind, principal)
	if current.Visibility != store.Shared && !had && !a.givenReach(w, r, p, row, current) {
		return
	}
	g := store.Grant{Kind: kind, Principal: principal, Origin: store.OriginShare, Level: body.Level, CreatedBy: p.UserID, Was: body.Was}
	asked := current.Doc.Metadata.Version
	was, err := a.Grants.GrantPut(r.Context(), current.Doc.Metadata.ID, g, func(h store.Held) error {
		if e := a.stillGives(r, p, h); e != nil {
			return e
		}
		if h.Provision != nil {
			return provisionedRefusal(p, h.Cluster, h.Provision)
		}
		if had && !store.GivenAlready(h.Grants, kind, principal) {
			return &refusal{http.StatusConflict, errVersionConflict, "It was taken back while you changed it: try again", nil}
		}
		// what was checked above is what is given
		if h.Version != asked {
			return &store.VersionConflict{Asked: asked, Current: h.Version}
		}
		return nil
	})
	var refused *refusal
	var conflict *store.VersionConflict
	var private *store.PrivateVariables
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.As(err, &conflict):
		row.fail(w, http.StatusConflict, errVersionConflict, "The dashboard was saved while you gave it: try again",
			map[string]any{"asked": conflict.Asked, "current": conflict.Current})
	case errors.As(err, &private):
		row.fail(w, http.StatusConflict, errInvalid, fmt.Sprintf("The dashboard uses private library variables (%s), which only their owner reads: share or unlink them first",
			strings.Join(private.Names, ", ")), map[string]any{"private_variables": len(private.Names)})
	case errors.Is(err, store.ErrLineChanged):
		row.fail(w, http.StatusConflict, errLineChanged, lineChangedDetail, nil)
	case errors.Is(err, store.ErrGrantLimit):
		row.fail(w, http.StatusConflict, errGrantLimit, fmt.Sprintf("The dashboard is given to %d people and teams, the most it may be", store.MaxGrantsPerDashboard), nil)
	case errors.Is(err, store.ErrNotFound):
		row.store(nil, nil, errNotFound)
		notFound(w)
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		var before any
		if was != nil {
			before = grantFacts(*was)
		}
		row.store(before, grantFacts(g), "")
		writeJSON(w, http.StatusOK, map[string]any{"kind": g.Kind, "principal": g.Principal, "level": g.Level, "origin": g.Origin})
	}
}

func (a *API) grantRemove(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.grantsOff(w) {
		return
	}
	row := a.begin(r, p, ActionRevoke)
	current, kind, principal, ok := a.giving(w, r, p, row)
	if !ok {
		return
	}
	// A removal reads no body: a body that is not empty or {} is refused, with its row.
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	gone, err := a.Grants.GrantRemove(r.Context(), current.Doc.Metadata.ID, kind, principal, checked(func(h store.Held) *refusal { return a.stillGives(r, p, h) }))
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, "The dashboard is not given to this one", map[string]any{"kind": kind, "principal": principal})
	case errors.Is(err, store.ErrGrantAdmin):
		row.fail(w, http.StatusForbidden, errPermission, "An administrator's own access ends by itself or by that administrator", map[string]any{"kind": kind, "principal": principal})
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(grantFacts(gone), nil, "")
		w.WriteHeader(http.StatusNoContent)
	}
}
