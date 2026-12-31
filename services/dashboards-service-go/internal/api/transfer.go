package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/importer/grafana"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// MaxImportBytes is the most an import's body may hold, the Grafana dashboard and the fields around it: 1 MiB, as every
// body of the service (the largest published dashboard the importer is tested on is under half of it).
const MaxImportBytes = 1 << 20

// nameTries is how many names an import tries when the one made from the title is taken in the folder: that name, then
// it with -2, -3 and on.
const nameTries = 10

// The export formats: Grafana's classic model, the same as its export for another instance, the schema v2 resource and
// the same as its v2 export for another instance (internal/importer/grafana).
var exporters = map[string]func(*model.Dashboard) ([]byte, *grafana.ExportReport, error){
	"classic":        grafana.Export,
	"classic-shared": grafana.ExportShared,
	"v2":             grafana.ExportV2,
	"v2-shared":      grafana.ExportV2Shared,
}

// exportFormats lists them for the answer to a format that is none of them.
const exportFormats = "classic, classic-shared, v2 or v2-shared"

// importBody is what an import sends: the Grafana dashboard as Grafana exports it (the classic JSON, the same in the
// envelope of Grafana's HTTP API, a V1 Resource or a schema v2 resource) and where it goes.
type importBody struct {
	Grafana json.RawMessage `json:"grafana"`
	// Name is the dashboard's name in the folder; empty, the import makes one from the title.
	Name   string `json:"name,omitempty"`
	Folder string `json:"folder,omitempty"`
	// Cluster is the scope's cluster; empty, "*": the viewer picks it through the dashboard's cluster variable.
	Cluster    string `json:"cluster,omitempty"`
	Visibility string `json:"visibility,omitempty"`
	Message    string `json:"message,omitempty"`
	// GnetID is a dashboard number of grafana.com, read by the import itself in place of Grafana (grafanacom.go); the
	// field is unknown to a service with that import off.
	GnetID int `json:"gnet_id,omitempty"`
	// Inputs are the values for the constants a file shared for another Grafana asks for (its __inputs of type
	// constant), by name; a name the file does not ask for is a 400. One left out takes the file's default.
	Inputs map[string]string `json:"inputs,omitempty"`
}

// importReport is the conversion report an import answers: what it did with each key of the source (Report of
// internal/importer/grafana), its lists never null.
type importReport struct {
	Panels      int               `json:"panels"`
	Preserved   []string          `json:"preserved"`
	Dropped     []string          `json:"dropped"`
	Adjusted    []grafana.Finding `json:"adjusted"`
	Unsupported []grafana.Finding `json:"unsupported"`
	// Filled are the Grafana defaults and drawing switches the import wrote into the panels.
	Filled []grafana.Finding `json:"filled,omitempty"`
	// Inputs are the constants the file asked for and what was put in their place.
	Inputs []grafana.Input `json:"inputs"`
	// Locked says the dashboard comes in locked (the file's editable is false): it takes no change until it is unlocked.
	Locked bool `json:"locked"`
}

func reportOf(rep *grafana.Report) importReport {
	out := importReport{Preserved: []string{}, Dropped: []string{}, Adjusted: []grafana.Finding{}, Unsupported: []grafana.Finding{}, Inputs: []grafana.Input{}}
	if rep == nil {
		return out
	}
	out.Panels = rep.Panels
	out.Preserved = append(out.Preserved, rep.Preserved...)
	out.Dropped = append(out.Dropped, rep.Dropped...)
	out.Adjusted = sortedFindings(append(out.Adjusted, rep.Adjusted...))
	out.Unsupported = sortedFindings(append(out.Unsupported, rep.Unsupported...))
	out.Inputs = append(out.Inputs, rep.Inputs...)
	if len(rep.Filled) > 0 {
		out.Filled = sortedFindings(slices.Clone(rep.Filled))
	}
	return out
}

// sortedFindings orders findings by path, then reason, as the preserved and dropped paths are: the importer appends
// some of them as it walks the keys of an object, in no fixed order.
func sortedFindings(fs []grafana.Finding) []grafana.Finding {
	sort.SliceStable(fs, func(i, j int) bool {
		if fs[i].Path != fs[j].Path {
			return fs[i].Path < fs[j].Path
		}
		return fs[i].Reason < fs[j].Reason
	})
	return fs
}

// summaryOf is what an audit row holds of the report: how many of each, no path or reason.
func summaryOf(r importReport) map[string]int {
	out := map[string]int{"panels": r.Panels, "preserved": len(r.Preserved), "dropped": len(r.Dropped),
		"adjusted": len(r.Adjusted), "unsupported": len(r.Unsupported)}
	if len(r.Filled) > 0 {
		out["filled"] = len(r.Filled)
	}
	return out
}

// importAnswer is a dashboard an import stored, with the report and, when the name made from the title was taken, that
// name.
type importAnswer struct {
	envelope
	Report      importReport `json:"report"`
	RenamedFrom string       `json:"renamed_from,omitempty"`
}

// numbered is name with the suffix -n, cut to the name's 63 characters.
func numbered(name string, n int) string {
	suffix := fmt.Sprintf("-%d", n)
	if len(name)+len(suffix) > 63 {
		name = strings.TrimRight(name[:63-len(suffix)], "-")
	}
	return name + suffix
}

// untitledName is the name of an import whose title gives none (grafana's Report.Untitled): "imported-" and the end of
// its id, a name that depends on no other dashboard's.
func untitledName(id string) string {
	hex := strings.ToLower(strings.ReplaceAll(id, "-", ""))
	if len(hex) > 8 {
		hex = hex[len(hex)-8:]
	}
	return "imported-" + hex
}

// untitledPattern is the name a preview gives such an import: untitledName's rule, the id being made by the import.
const untitledPattern = "imported-<the last 8 hex digits of its id>"

// importGrafana stores a Grafana dashboard as a new dashboard of the caller's (POST /import): resource.dashboard.write
// on the cluster of its scope, a body of at most MaxImportBytes, and a dashboard.dashboard.import row with the report's
// counts, on success and on failure.
func (a *API) importGrafana(w http.ResponseWriter, r *http.Request) { a.importFrom(w, r, false) }

// importFrom is importGrafana, and with byID the import by number of grafana.com (grafanacom.go), which asks the number.
func (a *API) importFrom(w http.ResponseWriter, r *http.Request, byID bool) {
	p, _ := auth.FromContext(r.Context())
	row := a.begin(r, p, ActionImport)
	if !holdsAnywhere(p, PermWrite) {
		row.fail(w, http.StatusForbidden, errPermission, "You do not hold "+PermWrite+" on any cluster", map[string]any{"permission": PermWrite})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, MaxImportBytes)
	var body importBody
	if err := decode(r, &body); err != nil {
		if limits.TooLarge(err) {
			row.fail(w, http.StatusRequestEntityTooLarge, errInvalid, bodyTooLargeDetail(err, MaxImportBytes), map[string]any{"limit_bytes": MaxImportBytes})
			return
		}
		row.invalid(w, []model.Problem{{Path: "", Message: "is not a JSON body of this route: " + err.Error()}})
		return
	}
	if !a.readByID(w, r, p, row, &body, byID) {
		return
	}
	plan, problems, err := planImport(r.Context(), body)
	row.target("", plan.cluster)
	if err != nil {
		var tooLarge *grafana.TooLargeError
		var stored *storedTooLarge
		switch {
		case errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded):
			row.store(nil, nil, err.Error())
			writeError(w, http.StatusServiceUnavailable, "The import stopped before its end: "+err.Error())
		case errors.As(err, &tooLarge):
			row.tooLarge(w, tooLarge.Bytes, tooLarge.Max, tooLargeDetail(tooLarge))
		case errors.As(err, &stored):
			if stored.values > 0 {
				row.fail(w, http.StatusRequestEntityTooLarge, errInvalid, stored.Error(), map[string]any{"values": stored.values, "limit_values": maxBodyValues})
				return
			}
			row.tooLarge(w, stored.bytes, model.MaxSpecBytes, stored.Error())
		default:
			row.store(nil, nil, err.Error())
			response.InternalError(w, r, err)
		}
		return
	}
	if len(problems) > 0 {
		row.invalid(w, problems)
		return
	}
	if row.refuse(w, p, PermWrite, plan.cluster) {
		return
	}
	if err := a.matchLibrary(r.Context(), p, plan.doc, &plan.report); err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	reach, err := a.reachProblems(r.Context(), p, plan.doc, plan.visibility, nil)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(reach) > 0 {
		row.invalid(w, reach)
		return
	}
	doc, report, cluster, visibility, message, asked := plan.doc, plan.report, plan.cluster, plan.visibility, plan.message, plan.asked
	doc.Metadata.ID = a.NewID()
	doc.Metadata.Version = 1
	row.target(doc.Metadata.ID, cluster)
	if !asked && plan.untitled {
		doc.Metadata.Name = untitledName(doc.Metadata.ID)
	}
	base := doc.Metadata.Name
	var stored store.Dashboard
	for n := 1; ; n++ {
		stored, err = a.Store.Create(r.Context(), store.Dashboard{Doc: *doc, Owner: p.UserID, Visibility: visibility, EditAccess: store.EditInherit,
			CheckPlace: a.checkPlace(r.Context(), p, doc.Metadata.Folder, cluster)}, message, a.Keep)
		if !errors.Is(err, store.ErrNameTaken) || asked || n == nameTries {
			break
		}
		doc.Metadata.Name = numbered(base, n+1)
	}
	var placed *refusal
	switch {
	case errors.As(err, &placed):
		row.fail(w, placed.status, placed.code, placed.detail, placed.after)
	case errors.Is(err, store.ErrLibraryMissing):
		row.fail(w, http.StatusBadRequest, errInvalid, libraryGoneDetail, map[string]any{"report": summaryOf(report)})
	case errors.Is(err, store.ErrNameTaken):
		detail := nameTakenDetail(*doc)
		if !asked {
			detail = fmt.Sprintf("The names %q to %q are taken by your dashboards of folder %q: send the name to give it", base, doc.Metadata.Name, doc.Metadata.Folder)
		}
		row.fail(w, http.StatusConflict, errNameTaken, detail, map[string]any{"report": summaryOf(report)})
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		answer := importAnswer{envelope: a.envelopeOf(r.Context(), p, stored), Report: report}
		after := facts(stored.Doc, stored.Visibility, stored.EditAccess)
		if doc.Source != nil {
			after["source_kind"] = doc.Source.Kind
			if doc.Source.SchemaVersion > 0 {
				after["schema_version"] = doc.Source.SchemaVersion
			}
		}
		after["report"] = summaryOf(report)
		if body.GnetID != 0 {
			after["gnet_id"] = body.GnetID
		}
		if stored.Doc.Metadata.Name != base {
			answer.RenamedFrom = base
			after["renamed_from"] = base
		}
		row.store(nil, after, "")
		a.libraryLinkRows(r, p, stored.Doc.Metadata.ID, cluster, nil, linkMap(&stored.Doc))
		if shown, ok := a.resolved(w, r, stored.Doc); ok {
			answer.envelope = a.envelopeOf(r.Context(), p, store.Dashboard{Doc: shown, Owner: stored.Owner, Visibility: stored.Visibility,
				EditAccess: stored.EditAccess, Teams: stored.Teams, CreatedAt: stored.CreatedAt, UpdatedAt: stored.UpdatedAt})
			writeJSON(w, http.StatusCreated, answer)
		}
	}
}

// importPlan is the dashboard an import would store, before its id and the folder's names: what the body asks, with
// the defaults of a field it leaves out.
type importPlan struct {
	doc        *model.Dashboard
	report     importReport
	cluster    string
	visibility string
	message    string
	// asked: the body sent the name, so a taken one is not numbered.
	asked bool
	// untitled: the title gives no name (grafana's Report.Untitled), so the import names it by its id (untitledName).
	untitled bool
}

// storedTooLarge is a converted dashboard past model.MaxSpecBytes as it would be stored: one an editor, a patch or the
// AI could not save again, since each sends it back whole, so the import refuses it.
type storedTooLarge struct {
	bytes, values int
	final         bool // past the cap as the file was read: writing less cannot help
	old           bool // a panel of an old kind, whose settings can be left unmoved
}

func (e *storedTooLarge) Error() string {
	if e.values > 0 {
		return fmt.Sprintf("The dashboard would hold %d JSON values as a save sends it back, past the %d a person or the AI can change and save again", e.values, maxBodyValues)
	}
	return fmt.Sprintf("The dashboard would be %d bytes as a save sends it back, past the %d bytes a person or the AI can change and save again", e.bytes, model.MaxSpecBytes)
}

// longestName is the longest name the import can give a dashboard whose name is made: the one from the title, or
// untitledName's when the title gives none: the name as it is (the first try) or numbered for any later try, whichever
// is longer, since numbering cuts a name of 61 bytes or more to fewer.
func longestName(name string, untitled bool) string {
	if untitled {
		name = untitledName(strings.Repeat("0", 8))
	}
	longest := name
	for n := 2; n <= nameTries; n++ {
		if c := numbered(name, n); len(c) > len(longest) {
			longest = c
		}
	}
	return longest
}

// planImport converts the body's Grafana dashboard as an import does and checks the result as a save would; the
// problems of a body that is not an import, else none. The conversion stops with ctx (the request's: one that ended
// stops it), and err is that context's error, a *grafana.TooLargeError when what the importer writes out goes past
// model.MaxStoredBytes, or a *storedTooLarge when the dashboard it made is past model.MaxSpecBytes as stored.
func planImport(ctx context.Context, body importBody) (importPlan, []model.Problem, error) {
	// what the import writes besides the file must not turn a file that fits into one that does not: first without the
	// move of old panel settings, then with nothing written
	plan, problems, err := planImportAs(ctx, body, writeAll)
	var large *storedTooLarge
	if errors.As(err, &large) && !large.final && large.old {
		plan, problems, err = planImportAs(ctx, body, writeDefaults)
	}
	if errors.As(err, &large) && !large.final {
		return planImportAs(ctx, body, writeNothing)
	}
	return plan, problems, err
}

// importWrites is what planImportAs writes into the panels besides what the file holds (grafana.FillContext).
type importWrites int

const (
	writeAll      importWrites = iota // the settings of old panel kinds the new way, and the defaults
	writeDefaults                     // the defaults
	writeNothing
)

// planImportAs is planImport writing as write says.
func planImportAs(ctx context.Context, body importBody, write importWrites) (importPlan, []model.Problem, error) {
	plan := importPlan{cluster: body.Cluster, visibility: body.Visibility, message: body.Message, asked: body.Name != ""}
	if plan.cluster == "" {
		plan.cluster = "*"
	}
	if g := strings.TrimSpace(string(body.Grafana)); g == "" || g == "null" {
		return plan, []model.Problem{{Path: "grafana", Message: "is required: the dashboard JSON as Grafana exports it"}}, nil
	}
	doc, rep, err := grafana.ImportWith(ctx, body.Grafana, body.Inputs)
	var tooLarge *grafana.TooLargeError
	var unknown *grafana.UnknownInputError
	var long *grafana.InputTooLongError
	switch {
	case errors.As(err, &unknown):
		return plan, []model.Problem{{Path: "inputs." + unknown.Name, Message: err.Error()}}, nil
	case errors.As(err, &long):
		return plan, []model.Problem{{Path: "inputs." + long.Name, Message: err.Error()}}, nil
	case errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || errors.As(err, &tooLarge):
		return plan, nil, err
	case err != nil:
		return plan, []model.Problem{{Path: "grafana", Message: err.Error()}}, nil
	}
	doc.Metadata.Tags = trimmedTags(doc.Metadata.Tags)
	if plan.asked {
		doc.Metadata.Name = body.Name
	}
	doc.Metadata.Folder = body.Folder
	doc.Metadata.Scope = model.Scope{Cluster: plan.cluster}
	// measured as a save sends it back: with the id and version the store gives it and, when the name is made, the
	// longest it can be given
	measured := func() (*model.Dashboard, int, error) {
		saved := savedAs(*doc)
		if !plan.asked {
			saved.Metadata.Name = longestName(doc.Metadata.Name, rep.Untitled())
		}
		size, err := model.SpecSize(saved)
		return saved, size, err
	}
	// Fill only adds, and its cost grows with the panels: a dashboard already past the cap is refused before it
	_, size, err := measured()
	if err != nil {
		return plan, nil, err
	}
	if size > model.MaxSpecBytes {
		return plan, nil, &storedTooLarge{bytes: size, final: true}
	}
	old := false
	for _, p := range doc.Spec.Panels {
		old = old || p.Ext["legacyType"] != nil
	}
	// before the size is measured again: what Fill writes is stored with the rest
	if write == writeNothing {
		rep.Adjusted = append(rep.Adjusted, grafana.Finding{Path: "panels", Reason: "No Grafana default written (the dashboard would be too large to store)"})
	} else if err := grafana.FillContext(ctx, doc, rep, write == writeAll); err != nil {
		return plan, nil, err
	}
	plan.doc, plan.report, plan.untitled = doc, reportOf(rep), rep.Untitled()
	plan.report.Locked = doc.Locked()
	saved, size, err := measured()
	if err != nil {
		return plan, nil, err
	}
	if size > model.MaxSpecBytes {
		return plan, nil, &storedTooLarge{bytes: size, old: old}
	}
	// and a save sends it back as a body, which holds no more than maxBodyValues values
	n := 0
	err = model.Encoded(map[string]any{"dashboard": saved, "visibility": "private", "message": ""}, func(data []byte) { n = jsonValues(data) })
	if err != nil {
		return plan, nil, err
	}
	if n > maxBodyValues {
		return plan, nil, &storedTooLarge{values: n, old: old}
	}
	if plan.visibility == "" {
		plan.visibility = store.Private
	}
	if plan.message == "" {
		plan.message = "Imported from Grafana"
	}
	problems := problemsOf(doc, plan.message)
	if plan.visibility != store.Private && plan.visibility != store.Shared {
		problems = append(problems, model.Problem{Path: "visibility", Message: `must be "private" or "shared"`})
	}
	return plan, problems, nil
}

// trimmedTags is a Grafana dashboard's tags as an import stores them: each without the space around it, an empty one
// left out (the model refuses both). Their number and length are the model's to judge.
func trimmedTags(tags []string) []string {
	if len(tags) == 0 {
		return tags
	}
	out := make([]string, 0, len(tags))
	for _, tag := range tags {
		if tag = strings.TrimSpace(tag); tag != "" {
			out = append(out, tag)
		}
	}
	return out
}

// previewAnswer is what an import of the body would store and its report, or the problems that would refuse it.
type previewAnswer struct {
	Valid    bool            `json:"valid"`
	Problems []model.Problem `json:"problems"`
	// Dashboard is the document as it would be stored, without its id and version; null when the conversion failed.
	Dashboard  *model.Dashboard `json:"dashboard"`
	Visibility string           `json:"visibility"`
	Report     *importReport    `json:"report"`
	// Refusals is what the import would be refused because of its folder.
	Refusals []saveRefusal `json:"refusals"`
}

// previewImport answers what an import of the same body would store, storing nothing (POST /import/preview): the
// import's conversion, defaults, checks and size cap, but neither the write permission nor the folder's names, which
// the import itself decides; a title that gives no name reads as untitledPattern, the name the import makes from its
// id. Read on some cluster, as /validate, and no audit row (a lookup): the import screen shows it before the import is
// asked for. The AI's dashboards_import_grafana asks none before its approval card.
func (a *API) previewImport(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if !holdsAnywhere(p, PermRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, MaxImportBytes)
	var body importBody
	if err := decode(r, &body); err != nil {
		if limits.TooLarge(err) {
			writeError(w, http.StatusRequestEntityTooLarge, bodyTooLargeDetail(err, MaxImportBytes))
			return
		}
		var past numberPastRange
		if errors.As(err, &past) {
			writeError(w, http.StatusBadRequest, past.Error())
			return
		}
		writeJSON(w, http.StatusOK, previewAnswer{Problems: []model.Problem{{Path: "", Message: "is not a JSON body of this route: " + err.Error()}}})
		return
	}
	if body.GnetID != 0 {
		if a.GrafanaCom == nil {
			writeJSON(w, http.StatusOK, previewAnswer{Problems: []model.Problem{{Path: "", Message: "is not a JSON body of this route: " + unknownGnetID().Error()}}})
			return
		}
		// the preview reads nothing outside the cluster: the import, which the person approves, reads once
		writeError(w, http.StatusMethodNotAllowed, "An import by grafana.com number is not checked before it is stored: it reads grafana.com once, when it is imported")
		return
	}
	plan, problems, err := planImport(r.Context(), body)
	if err != nil {
		var tooLarge *grafana.TooLargeError
		var stored *storedTooLarge
		switch {
		case errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded):
			writeError(w, http.StatusServiceUnavailable, "The preview stopped before its end: "+err.Error())
		case errors.As(err, &tooLarge):
			writeError(w, http.StatusRequestEntityTooLarge, tooLargeDetail(tooLarge))
		case errors.As(err, &stored):
			writeError(w, http.StatusRequestEntityTooLarge, stored.Error())
		default:
			response.InternalError(w, r, err)
		}
		return
	}
	if plan.doc != nil {
		if err := a.matchLibrary(r.Context(), p, plan.doc, &plan.report); err != nil {
			response.InternalError(w, r, err)
			return
		}
	}
	if plan.doc != nil && !plan.asked && plan.untitled {
		// the import names it by the id it makes then, which a preview does not have
		plan.doc.Metadata.Name = untitledPattern
	}
	answer := previewAnswer{Valid: len(problems) == 0, Problems: problems, Dashboard: plan.doc, Visibility: plan.visibility}
	if answer.Problems == nil {
		answer.Problems = []model.Problem{}
	}
	answer.Refusals = []saveRefusal{}
	if plan.doc != nil {
		answer.Report = &plan.report
		refusals, ok := a.folderRefusals(r.Context(), p, nil, plan.doc, plan.visibility)
		if !ok {
			writeError(w, http.StatusInternalServerError, foldersUnreadDetail)
			return
		}
		answer.Refusals = refusals
	}
	writeJSON(w, http.StatusOK, answer)
}

// exportAnswer is a dashboard written as Grafana takes it, with what the writing did beyond copying.
type exportAnswer struct {
	Format  string          `json:"format"`
	Grafana json.RawMessage `json:"grafana"`
	Report  exportReport    `json:"report"`
}

// exportReport is ExportReport of internal/importer/grafana, its lists never null.
type exportReport struct {
	Inputs   []string          `json:"inputs"`
	Adjusted []grafana.Finding `json:"adjusted"`
}

// export writes a dashboard as Grafana takes it (GET /{id}/export?format=…, classic when none is asked): read on its
// cluster, as a read of the dashboard, and no audit row (a lookup). A grant limited to namespaces there, which reads
// the dashboard, exports none (403): the copy would run in a Grafana without the query pool's namespaces. A dashboard
// the format cannot hold, such as a classic one older than the v2 conversion takes, is 409 with the reason.
func (a *API) export(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	format := r.URL.Query().Get("format")
	if format == "" {
		format = "classic"
	}
	write, ok := exporters[format]
	if !ok {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("format must be %s, not %q", exportFormats, format))
		return
	}
	d, ok := a.readOne(w, r, p)
	if !ok {
		return
	}
	if c := d.Doc.Metadata.Scope.Cluster; limitedTo(p, c) {
		writeError(w, http.StatusForbidden, fmt.Sprintf("Your grant on %s is limited to namespaces: such a grant exports no dashboard", describeCluster(c)))
		return
	}
	linked, _ := store.LibraryRefs(d.Doc)
	doc, ok := a.resolved(w, r, d.Doc)
	if !ok {
		return
	}
	d.Doc = doc
	release, ok := storedTurn(w, r, d.Doc)
	if !ok {
		return
	}
	defer release()
	out, rep, err := write(&d.Doc)
	if err != nil {
		writeError(w, http.StatusConflict, fmt.Sprintf("The dashboard cannot be written as %s: %v", format, err))
		return
	}
	answer := exportReportOf(rep)
	for _, k := range linked {
		ref := d.Doc.Spec.Panels[k].Library
		var reason string
		switch {
		case ref.Missing:
			reason = "you may not read this panel's library panel, or it is gone: it is written as an empty panel"
		case ref.TooLarge:
			reason = fmt.Sprintf("library panel %q is past what a read fills in: it is written as an empty panel", ref.Name)
		default:
			reason = fmt.Sprintf("library panel %q is written as a plain panel with its content as of now: the copy is not linked to a library panel", ref.Name)
		}
		answer.Adjusted = append(answer.Adjusted, grafana.Finding{Path: "panels." + k, Reason: reason})
	}
	for _, v := range d.Doc.Spec.Variables {
		if v.Library == nil {
			continue
		}
		reason := fmt.Sprintf("library variable %q is written as a plain variable with its definition as of now: the copy is not linked to a library variable", v.Library.Name)
		if v.Library.Missing {
			reason = "you may not read this variable's library variable, or it is gone: it is written without a definition"
		}
		answer.Adjusted = append(answer.Adjusted, grafana.Finding{Path: "variables." + v.Name, Reason: reason})
	}
	answer.Adjusted = append(answer.Adjusted, leftOutSources(&d.Doc)...)
	writeJSON(w, http.StatusOK, exportAnswer{Format: format, Grafana: json.RawMessage(unescapedHTML(out)), Report: answer})
}

// leftOutSources names what no Grafana form keeps: the registered store a query or a variable names.
func leftOutSources(d *model.Dashboard) []grafana.Finding {
	var out []grafana.Finding
	left := func(path, name string) {
		out = append(out, grafana.Finding{Path: path, Reason: fmt.Sprintf(
			"the data source %q is left out: Grafana has no field for it, so this reads the data source Grafana uses for its kind", name)})
	}
	for _, k := range slices.Sorted(maps.Keys(d.Spec.Panels)) {
		for _, q := range d.Spec.Panels[k].Queries {
			if q.Source != "" {
				left("panels."+k+".queries."+q.RefID, q.Source)
			}
		}
	}
	for _, v := range d.Spec.Variables {
		if v.Source != "" {
			left("variables."+v.Name, v.Source)
		}
	}
	return out
}

// matchLibrary links the panels of an imported Grafana dashboard that are library panel references to the library panels
// of the same uid that the caller may use: the panel then is the library panel, and a change of it reaches the
// dashboard. A reference whose uid no library panel has is no failure: the dashboard keeps the copy it has (the definition
// drawn from the file, or a panel kept but not drawn) and the report says so.
func (a *API) matchLibrary(ctx context.Context, p auth.TokenPayload, doc *model.Dashboard, report *importReport) error {
	type ref struct{ key, uid, name string }
	if a.Library == nil {
		return nil
	}
	var refs []ref
	var uids []string
	for k, panel := range doc.Spec.Panels {
		if uid, name := libraryRef(panel); uid != "" {
			refs = append(refs, ref{k, uid, name})
			uids = append(uids, uid)
		}
	}
	if len(refs) == 0 {
		return nil
	}
	sort.Slice(refs, func(i, j int) bool { return refs[i].key < refs[j].key })
	var found map[string]store.LibraryPanel
	type cost struct{ bytes, values int }
	sizes := map[string]cost{}
	if a.Library != nil {
		var err error
		if found, err = a.Library.LibraryByUID(ctx, uids, func(l *store.LibraryPanel, content []byte) error {
			// sized one at a time and dropped: a link takes none of the content
			kind := l.Panel
			if err := store.DecodePanel(l, content); err != nil {
				return err
			}
			sizes[l.ID], l.Panel = cost{panelBytes(l.Panel), jsonValues(content)}, kind
			return nil
		}); err != nil {
			return err
		}
	}
	filled, values := 0, valuesOf(doc)
	for _, r := range refs {
		l, ok := found[r.uid]
		if !ok || !a.findsLibrary(ctx, p, panelRowFacts(l)) {
			report.Adjusted = append(report.Adjusted, grafana.Finding{Path: "panels." + r.key, Reason: fmt.Sprintf(
				"library panel %q (%s) is not in this Kubeast's library: the dashboard keeps its own copy of the panel", r.name, r.uid)})
			continue
		}
		// the same rules as a save's links: the dashboard's own cluster or every cluster, and what a read fills in
		if lk, dk := clusterKey(l.Cluster), clusterKey(doc.Metadata.Scope.Cluster); lk != "*" && lk != dk {
			report.Adjusted = append(report.Adjusted, grafana.Finding{Path: "panels." + r.key, Reason: fmt.Sprintf(
				"library panel %q (%s) is of another cluster than this dashboard: the dashboard keeps its own copy of the panel", l.Name, r.uid)})
			continue
		}
		// the link takes the place of the dashboard's own copy of the panel
		filled, values = filled+sizes[l.ID].bytes, values+sizes[l.ID].values-valuesOf(doc.Spec.Panels[r.key])
		if filled > MaxFilledBytes || values > maxBodyValues {
			report.Adjusted = append(report.Adjusted, grafana.Finding{Path: "panels." + r.key, Reason: fmt.Sprintf(
				"library panel %q (%s) would take the dashboard's library panels past what a read fills in: the dashboard keeps its own copy of the panel", l.Name, r.uid)})
			continue
		}
		own := doc.Spec.Panels[r.key]
		doc.Spec.Panels[r.key] = model.Panel{Kind: l.Panel.Kind, Library: &model.LibraryRef{ID: l.ID}, Repeat: own.Repeat, Show: own.Show}
		// what the report says of the dashboard's own copy goes with the copy
		at := "panels." + r.key
		// a filled line may also be under the copy's ext
		report.Filled = slices.DeleteFunc(report.Filled, func(f grafana.Finding) bool { return strings.HasPrefix(f.Path, at+".") })
		report.Unsupported = slices.DeleteFunc(report.Unsupported, func(f grafana.Finding) bool { return f.Path == at+".options" })
		report.Adjusted = append(report.Adjusted, grafana.Finding{Path: "panels." + r.key, Reason: fmt.Sprintf(
			"linked to library panel %q (%s): the panel is the library panel's, and a change of it reaches this dashboard", l.Name, r.uid)})
	}
	report.Adjusted = sortedFindings(report.Adjusted)
	return nil
}

// exportReportOf is rep with its lists never null, the inputs and findings in order.
func exportReportOf(rep *grafana.ExportReport) exportReport {
	out := exportReport{Inputs: []string{}, Adjusted: []grafana.Finding{}}
	if rep == nil {
		return out
	}
	out.Inputs = append(out.Inputs, rep.Inputs...)
	sort.Strings(out.Inputs)
	out.Adjusted = sortedFindings(append(out.Adjusted, rep.Adjusted...))
	return out
}

// tooLargeDetail says why an import stopped past its bytes.
func tooLargeDetail(e *grafana.TooLargeError) string {
	if e.Paths {
		return "The file cannot be imported: " + e.Error()
	}
	return fmt.Sprintf("The dashboard would be stored as more than %d bytes of JSON, past the %d bytes (4 MiB) a dashboard may hold: %v",
		e.Bytes, model.MaxStoredBytes, e)
}
