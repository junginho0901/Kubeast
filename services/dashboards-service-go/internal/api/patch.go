package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/jsonpatch"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// A document a patch makes is held to model.MaxSpecBytes, as a create's and an update's are, so the editor can save
// again whatever a patch made. A copy doubles its value, so a small body could otherwise build a document of any size:
// jsonpatch.ApplyWithin checks it after each operation, and the document it makes is measured again as a save sends it.

// scopeKept is the problem of a patch whose document names another cluster than the stored one.
const scopeKept = "is not changed by a patch: a dashboard moves to another cluster only when its whole document is saved (PUT)"

// patchBody is what a patch sends: the version the dashboard was read at, the JSON Patch (RFC 6902) of its document and
// the new version's message.
type patchBody struct {
	Version    int                   `json:"version"`
	Operations []jsonpatch.Operation `json:"operations"`
	Message    string                `json:"message,omitempty"`
}

// patch changes a dashboard by a JSON Patch of its document (PATCH /{id}): an update whose document is the stored one
// with the operations applied, so one panel, variable or layout item changes without the rest being sent. Its checks are
// an update's — resource.dashboard.write on the dashboard's cluster, the version it was read at, the document's check —
// and its row is dashboard.dashboard.update, with the number of operations. The id and the version stay the stored ones
// whatever the operations write there; visibility is not in the document. A patch does not move the dashboard to
// another cluster (scopeKept): the AI's patch tool calls this route with the person's own token, so the service cannot
// tell its call from another, and a move stays a save of the whole document (PUT), which the settings screen sends.
func (a *API) patch(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	row := a.begin(r, p, ActionUpdate)
	current, ok := a.writeOne(w, r, p, row)
	if !ok || !readsToWrite(w, p, row, current) || refuseProvisioned(w, p, row, current) {
		return
	}
	var body patchBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	var problems []model.Problem
	if body.Version < 1 {
		problems = append(problems, model.Problem{Path: "version", Message: "is required: the version the dashboard was read at"})
	}
	if len(body.Operations) == 0 {
		problems = append(problems, model.Problem{Path: "operations", Message: "is required: at least one JSON Patch operation"})
	}
	if len(problems) > 0 {
		row.invalid(w, problems)
		return
	}
	if stored := current.Doc.Metadata.Version; body.Version != stored {
		row.store(facts(current.Doc, current.Visibility), map[string]any{"asked": body.Version, "current": stored}, errVersionConflict)
		writeError(w, http.StatusConflict, fmt.Sprintf("The dashboard is at version %d, not %d: read it again", stored, body.Version))
		return
	}
	release, ok := storedTurn(w, r, current.Doc)
	if !ok {
		return // no row, as for every request that waited for its turn and got none
	}
	defer release()
	// The operations are written against the document as it was read (library panels filled in), as the AI and the
	// editor see it; the save turns a linked panel that still matches its library panel back into the link.
	shown, err := a.resolveLinked(r.Context(), p, current.Doc, nil)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	raw, err := json.Marshal(shown)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	// The document is the one as read, with the library panels filled in: what a read adds to each link (the name,
	// the version, the use count) is not counted in MaxFilledBytes and grows with the number of links, so the room is
	// what the read is plus what a save may send. Its size as a save sends it is held below.
	// Its values are held too, before anything decodes them into a dashboard: as many as a body may hold past what the
	// read filled in from the library, which a save sends back as links; as a save sends it they are held below.
	links := valuesOf(current.Doc)
	patched, err := jsonpatch.ApplyBounded(raw, body.Operations,
		max(model.MaxSpecBytes+MaxFilledBytes+filledSlack+maxVariableLinks*maxVariableBytes, len(raw)+model.MaxSpecBytes), max(maxBodyValues+jsonValues(raw)-links, jsonValues(raw)))
	var tooMany *jsonpatch.ValuesError
	if errors.As(err, &tooMany) {
		row.fail(w, http.StatusRequestEntityTooLarge, errInvalid, tooMany.Error(), map[string]any{"limit_values": tooMany.Max})
		return
	}
	if err != nil {
		row.invalid(w, []model.Problem{{Path: "operations", Message: err.Error()}})
		return
	}
	var doc model.Dashboard
	dec := json.NewDecoder(bytes.NewReader(patched))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&doc); err != nil {
		row.invalid(w, []model.Problem{{Path: "operations", Message: "the document they make is not a dashboard: " + err.Error()}})
		return
	}
	doc.Metadata.ID, doc.Metadata.Version = current.Doc.Metadata.ID, current.Doc.Metadata.Version
	if doc.Metadata.Scope.Cluster != current.Doc.Metadata.Scope.Cluster {
		row.invalid(w, []model.Problem{{Path: "metadata.scope.cluster", Message: scopeKept}})
		return
	}
	// The document as a save sends it, which the editor would send back: its linked panels as their links, not as
	// the read filled them in.
	if n, err := model.SpecSize(linkForm(&doc)); err != nil || n > model.MaxSpecBytes {
		row.invalid(w, []model.Problem{{Path: "operations", Message: fmt.Sprintf(
			"the document they make is %d bytes as JSON, past the %d a save may send", n, model.MaxSpecBytes)}})
		return
	}
	if n := valuesOf(linkForm(&doc)); n > max(maxBodyValues, links) {
		row.fail(w, http.StatusRequestEntityTooLarge, errInvalid, fmt.Sprintf(
			"the document they make holds %d JSON values as a save sends it, past the %d a save may send", n, maxBodyValues),
			map[string]any{"limit_values": maxBodyValues})
		return
	}
	// A panel whose library panel the read left out for its size has no content to keep: unlinked alone it would be saved
	// empty. A panel of another kind that reads no query is a new one there (as in emptiedUnread).
	for k, was := range shown.Spec.Panels {
		if now, ok := doc.Spec.Panels[k]; ok && was.Library != nil && was.Library.TooLarge && now.Library == nil &&
			(now.Kind == was.Kind || !readsNoQueries[now.Kind]) && holdsNothing(now) {
			row.invalid(w, []model.Problem{{Path: "spec.panels." + k + ".libraryPanel", Message: "the library panel of this panel was not read (tooLarge), so unlinking it would leave the panel empty: give the panel its content or remove the panel"}})
			return
		}
	}
	if problems := problemsOfSaved(&doc, body.Message, &current.Doc); len(problems) > 0 {
		row.invalid(w, problems)
		return
	}
	a.save(w, r, p, row, current, body.Version, doc, current.Visibility, body.Message, map[string]any{"operations": len(body.Operations)})
}
