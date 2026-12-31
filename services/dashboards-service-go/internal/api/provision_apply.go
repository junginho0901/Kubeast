package api

// What a scan of the dashboard files does with each file (provision.Applier): the checks a save makes, those a file
// needs more, the write and its audit rows. A file's failure names a place and a rule, never what the file holds.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/provision"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/variables"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
)

const (
	ActionProvision        = "dashboard.dashboard.provision"
	ActionProvisionMissing = "dashboard.dashboard.provision_missing"
	// auditAfterCommit is how long a row of a write that is done is given, also while the service stops.
	auditAfterCommit = 5 * time.Second
	// maxReasonProblems is how many of a document's problems a file's failure names.
	maxReasonProblems = 5
)

// Provisioner is the provision.Applier of the API's stores.
type Provisioner struct {
	API   *API
	Store store.ProvisionStore
	// Clusters is the registered clusters' ids.
	Clusters func(ctx context.Context) (map[string]bool, error)

	mu     sync.Mutex
	failed map[string]bool // the failures that have their row from this pod
}

type scan struct {
	p        *Provisioner
	source   provision.Source
	trigger  string
	rows     []store.ProvisionRow
	seen     map[[2]string]string // (folder, name) to the file that has it
	broken   bool                 // a file whose dashboard is not known
	clusters map[string]bool
}

func (p *Provisioner) Begin(ctx context.Context, s provision.Source, trigger string) (provision.Session, error) {
	if s.Visibility == store.Team {
		ids := slices.Clone(s.Teams)
		slices.Sort(ids)
		ids = slices.Compact(ids)
		var offered []int
		if p.API.Teams != nil {
			var err error
			if offered, err = p.API.Teams.TeamsOffered(ctx, ids); err != nil {
				return nil, err
			}
		}
		if len(offered) != len(ids) {
			return nil, fmt.Errorf("%w: a team id of the source is not a team", provision.ErrSource)
		}
	}
	rows, err := p.Store.ProvisionRows(ctx, s.Name)
	if err != nil {
		return nil, err
	}
	return &scan{p: p, source: s, trigger: trigger, rows: rows, seen: map[[2]string]string{}}, nil
}

func (s *scan) Unread(ctx context.Context, f provision.File, reason string) provision.Outcome {
	s.broken = true
	return s.failure(ctx, f, nil, reason)
}

// failure is a failed file, with its audit row the first time this pod meets the same file, content and reason.
func (s *scan) failure(ctx context.Context, f provision.File, content []byte, reason string) provision.Outcome {
	sum := sha256.Sum256(content)
	key := s.source.Name + "\x00" + f.String() + "\x00" + string(sum[:]) + "\x00" + reason
	s.p.mu.Lock()
	told := s.p.failed[key]
	s.p.mu.Unlock()
	if !told {
		rec := systemRecord(ActionProvision, "dashboard", "", "")
		rec.After = payload(map[string]any{"source": s.source.Name, "file": f.String(), "outcome": provision.Failed, "trigger": s.trigger})
		rec.Result, rec.Error = audit.ResultFailure, errInvalid
		if s.p.write(ctx, rec) {
			s.p.mu.Lock()
			if s.p.failed == nil {
				s.p.failed = map[string]bool{}
			}
			s.p.failed[key] = true
			s.p.mu.Unlock()
		}
		slog.Warn("dashboards: a file made no dashboard", "source", s.source.Name, "file", f.String(), "reason", reason)
	}
	return provision.Outcome{Result: provision.Failed, Reason: reason}
}

func systemRecord(action, targetType, id, cluster string) audit.Record {
	return audit.Record{Service: audit.ServiceDashboards, Action: action, ActorUserID: "system", ActorEmail: "system",
		TargetType: targetType, TargetID: id, Cluster: auditCluster(cluster), Result: audit.ResultSuccess}
}

func (p *Provisioner) write(ctx context.Context, rec audit.Record) bool {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), auditAfterCommit)
	defer cancel()
	if _, err := p.API.Audit.Write(ctx, rec); err != nil {
		slog.ErrorContext(ctx, "dashboards: audit row not stored", "action", rec.Action, "error", err)
		return false
	}
	return true
}

func problemsReason(problems []model.Problem) string {
	var out []string
	for _, p := range problems[:min(len(problems), maxReasonProblems)] {
		out = append(out, p.Path+": "+p.Message)
	}
	return strings.Join(out, "; ")
}

func (s *scan) Apply(ctx context.Context, f provision.File, content []byte) (provision.Outcome, error) {
	out, err := s.apply(ctx, f, content)
	// a value or a rule the database refuses is the file's own: the files after it are still applied
	var refused *pgconn.PgError
	if errors.As(err, &refused) && len(refused.Code) == 5 && slices.Contains([]string{"22", "23", "54"}, refused.Code[:2]) {
		slog.Warn("dashboards: the database refused a file", "source", s.source.Name, "file", f.String(), "error", err)
		return s.failure(ctx, f, content, "the database refused a value of this file (SQLSTATE "+refused.Code+")"), nil
	}
	return out, err
}

func (s *scan) apply(ctx context.Context, f provision.File, content []byte) (provision.Outcome, error) {
	release := func() {}
	// the turn is given back before the audit row of a failure is written
	fail := func(reason string) (provision.Outcome, error) {
		release()
		return s.failure(ctx, f, content, reason), nil
	}
	// a file that is not told apart counts for no dashboard, so none of the source is said to have lost its file
	unknown := func(reason string) (provision.Outcome, error) {
		s.broken = true
		return fail(reason)
	}
	// what a save's body is held to before it is read (boundedValues)
	values := jsonValues(content)
	if values > maxBodyValues {
		return unknown(fmt.Sprintf("holds more than %d JSON values", maxBodyValues))
	}
	// what is decoded from here counts with the requests' bodies
	release, err := fileTurn(ctx, values)
	if err != nil {
		return provision.Outcome{}, err
	}
	defer release()
	left := fileHold
	db := func(call func(context.Context) error) error { return fileDB(ctx, &left, call) }
	if _, bad := model.NumberPastRange(content); bad {
		return unknown("a number is past the range of a 64-bit float")
	}
	var doc model.Dashboard
	if err := jsonbody.Decode(bytes.NewReader(content), &doc); err != nil {
		var field *jsonbody.UnknownFieldError
		if errors.As(err, &field) {
			return unknown(field.Error())
		}
		return unknown("not one dashboard document: it is not JSON, or a value has the wrong kind")
	}
	doc.Metadata.ID, doc.Metadata.Version = "", 0
	// before anything of it is kept by name or asked of the database, which holds no U+0000
	if problems := model.NulProblems(&doc); len(problems) > 0 {
		return unknown(problemsReason(problems))
	}
	if !model.ValidName(doc.Metadata.Name) || utf8.RuneCountInString(doc.Metadata.Folder) > maxFolder {
		return unknown(problemsReason(problemsOf(&doc, "")))
	}
	key := [2]string{doc.Metadata.Folder, doc.Metadata.Name}
	if first, ok := s.seen[key]; ok {
		return fail("the file " + first + " has the same folder and name")
	}
	s.seen[key] = f.String()

	doc = lowerLibraryIDs(doc)
	var pairs []string
	var problems, variableProblems []model.Problem
	if err := db(func(ctx context.Context) (err error) {
		problems, err = s.p.linkFilePanels(ctx, &doc, &pairs)
		return err
	}); err != nil {
		return provision.Outcome{}, err
	}
	var filled model.Dashboard
	if err := db(func(ctx context.Context) (err error) {
		filled, variableProblems, err = s.p.linkFileVariables(ctx, &doc, &pairs)
		return err
	}); err != nil {
		return provision.Outcome{}, err
	}
	if problems = append(problems, variableProblems...); len(problems) > 0 {
		return fail(problemsReason(problems))
	}
	if problems := problemsOf(&doc, ""); len(problems) > 0 {
		return fail(problemsReason(problems))
	}
	// the id and version the stored document has count in its size
	sized := doc
	sized.Metadata.ID, sized.Metadata.Version = s.p.API.NewID(), 1
	spec, err := model.SpecSize(&sized)
	if err != nil {
		return fail("the document cannot be written as JSON")
	}
	whole, err := model.StoredSize(&sized)
	if err != nil {
		return fail("the document cannot be written as JSON")
	}
	if spec > model.MaxSpecBytes || whole > model.MaxStoredBytes {
		return fail(fmt.Sprintf("the dashboard is larger than a save takes (%d bytes of spec)", model.MaxSpecBytes))
	}
	if cluster := clusterKey(doc.Metadata.Scope.Cluster); cluster != "*" {
		if s.clusters == nil {
			if err = db(func(ctx context.Context) (err error) {
				s.clusters, err = s.p.Clusters(ctx)
				return err
			}); err != nil {
				return provision.Outcome{}, err
			}
		}
		if !s.clusters[cluster] {
			return fail("metadata.scope.cluster: no registered cluster has this id")
		}
		if slices.ContainsFunc(namedClusters(filled), func(named string) bool { return named != cluster }) {
			return fail("spec.variables: a dashboard of one cluster names no other cluster in a cluster variable")
		}
	}

	hash := s.contentHash(content, pairs)
	row, found := s.row(key)
	if found && !row.Trashed && !row.Missing && row.Same(hash) {
		return provision.Outcome{Result: provision.Unchanged}, nil
	}
	var res store.ProvisionResult
	err = db(func(ctx context.Context) (err error) {
		res, err = s.p.Store.ProvisionWrite(ctx, store.ProvisionFile{Source: s.source.Name, NewID: sized.Metadata.ID, Doc: doc,
			Visibility: s.source.Visibility, Teams: s.source.Teams, Content: hash,
			Message: cut("provisioned "+hash[:12]+" "+f.String(), maxMessage)}, s.p.API.Keep)
		return err
	})
	switch {
	case errors.Is(err, provision.ErrLate):
		return provision.Outcome{}, err
	case errors.Is(err, store.ErrLibraryMissing):
		return fail("a library panel it links is no longer there")
	case errors.Is(err, store.ErrLibraryVariableMissing):
		return fail("a library variable it links is no longer there")
	case errors.Is(err, store.ErrNameTaken):
		return fail("another dashboard of the source has this folder and name")
	case err != nil:
		return provision.Outcome{}, err
	}
	release()
	if res.Outcome != store.ProvisionUnchanged {
		s.written(ctx, f, hash, res)
	}
	// the scan counts a file that came back as it was among the unchanged
	if res.Outcome == store.ProvisionFound {
		return provision.Outcome{Result: provision.Unchanged}, nil
	}
	return provision.Outcome{Result: res.Outcome}, nil
}

// row is the row of (folder, name) as the scan began: the live one, else the latest in the trash.
func (s *scan) row(key [2]string) (store.ProvisionRow, bool) {
	for _, r := range s.rows {
		if r.Folder == key[0] && r.Name == key[1] {
			return r, true
		}
	}
	return store.ProvisionRow{}, false
}

// contentHash is what says a file needs writing: its bytes, who sees the dashboard, and what its uids name now.
func (s *scan) contentHash(content []byte, pairs []string) string {
	teams := slices.Clone(s.source.Teams)
	slices.Sort(teams)
	slices.Sort(pairs)
	h := sha256.New()
	h.Write(content)
	fmt.Fprintf(h, "\x00%s\x00%v\x00%s", s.source.Visibility, slices.Compact(teams), strings.Join(slices.Compact(pairs), ","))
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// written is the rows of a write: the dashboard's, and one for each link it gained or lost.
func (s *scan) written(ctx context.Context, f provision.File, hash string, res store.ProvisionResult) {
	doc := res.Dashboard.Doc
	id, cluster := doc.Metadata.ID, doc.Metadata.Scope.Cluster
	after := facts(doc, res.Dashboard.Visibility, res.Dashboard.EditAccess)
	after["source"], after["file"], after["hash"] = s.source.Name, f.String(), hash
	after["outcome"], after["trigger"] = res.Outcome, s.trigger
	rec := systemRecord(ActionProvision, "dashboard", id, cluster)
	rec.After = payload(after)
	s.p.write(ctx, rec)
	links := func(connect, disconnect, targetType, part string, before, now map[string]string) {
		keys := make([]string, 0, len(before)+len(now))
		for k := range before {
			keys = append(keys, k)
		}
		for k := range now {
			if _, ok := before[k]; !ok {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		for _, k := range keys {
			if before[k] == now[k] {
				continue
			}
			for _, e := range [][2]string{{disconnect, before[k]}, {connect, now[k]}} {
				if e[1] != "" {
					rec := systemRecord(e[0], targetType, e[1], cluster)
					rec.After = payload(map[string]any{"dashboard_id": id, part: k})
					s.p.write(ctx, rec)
				}
			}
		}
	}
	links(ActionLibraryConnect, ActionLibraryDisconnect, "library_panel", "panel", linkMap(res.Before), linkMap(&doc))
	links(ActionVariableConnect, ActionVariableDisconnect, "library_variable", "variable", variableLinkMap(res.Before), variableLinkMap(&doc))
}

func (s *scan) Finish(ctx context.Context, complete bool) (int, bool, error) {
	gone := 0
	for _, r := range s.rows {
		if r.Missing && !r.Trashed {
			if _, ok := s.seen[[2]string{r.Folder, r.Name}]; !ok {
				gone++
			}
		}
	}
	// only a scan that read everything can say a file is gone
	judged := complete && !s.broken
	if !judged || !slices.ContainsFunc(s.rows, func(r store.ProvisionRow) bool {
		_, ok := s.seen[[2]string{r.Folder, r.Name}]
		return !ok && !r.Trashed && !r.Missing
	}) {
		return gone, judged, nil
	}
	folders, names := make([]string, 0, len(s.seen)), make([]string, 0, len(s.seen))
	for key := range s.seen {
		folders, names = append(folders, key[0]), append(names, key[1])
	}
	marked, err := s.p.Store.ProvisionMissing(ctx, s.source.Name, folders, names)
	if err != nil {
		return gone, false, err
	}
	for _, m := range marked {
		rec := systemRecord(ActionProvisionMissing, "dashboard", m.ID, m.Cluster)
		rec.After = payload(map[string]any{"source": s.source.Name, "folder": m.Folder, "name": m.Name})
		s.p.write(ctx, rec)
	}
	return gone + len(marked), true, nil
}

// fileMayUse says whether a file of a dashboard of cluster may link a library item: shared, and of that cluster or of
// every cluster.
func fileMayUse(visibility, of, cluster string) bool {
	return visibility == store.Shared && (clusterKey(of) == "*" || clusterKey(of) == clusterKey(cluster))
}

const (
	noPanelForUID    = "no library panel this file may use has this uid or id: a panel that holds the uid may be private or of another cluster, so use another uid"
	noPanelForID     = "no shared library panel of this cluster has this id"
	noVariableForUID = "no library variable this file may use has this uid or id: a variable that holds the uid may be private or of another cluster, so use another uid"
	noVariableForID  = "no shared library variable of this cluster has this id"
)

// linkFilePanels makes each linked panel of doc its link: the library panel is the one of the link's uid, else of its
// id. pairs takes each uid and the id it named.
func (p *Provisioner) linkFilePanels(ctx context.Context, doc *model.Dashboard, pairs *[]string) ([]model.Problem, error) {
	keys, ids := store.LibraryRefs(*doc)
	if len(keys) == 0 {
		return nil, nil
	}
	refused := func(key, message string) model.Problem {
		return model.Problem{Path: "spec.panels." + model.ShortName(key) + ".libraryPanel", Message: message}
	}
	if p.API.Library == nil {
		return []model.Problem{refused(keys[0], "library panels are not served here")}, nil
	}
	type held struct {
		id, kind, visibility, cluster, name string
		version, bytes, values              int
		content                             string
	}
	sent := map[string]bool{} // by uid and id: some panel of the file has content to compare
	var uids []string
	for _, k := range keys {
		own := doc.Spec.Panels[k]
		differs := contentOf(own) != contentOf(model.Panel{Kind: own.Kind})
		if own.Library.UID != "" {
			uids = append(uids, own.Library.UID)
			sent["uid:"+own.Library.UID] = sent["uid:"+own.Library.UID] || differs
		}
		sent[own.Library.ID] = sent[own.Library.ID] || differs
	}
	// one library panel is decoded at a time and only what the checks ask of it is kept
	byUID, byID := map[string]held{}, map[string]held{}
	keep := func(into map[string]held, key func(*store.LibraryPanel) string, compare func(*store.LibraryPanel) bool) store.LibraryRead {
		return func(l *store.LibraryPanel, content []byte) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			kind := l.Panel
			if err := store.DecodePanel(l, content); err != nil {
				return err
			}
			h := held{id: l.ID, kind: l.Panel.Kind, visibility: l.Visibility, cluster: l.Cluster, name: l.Name,
				version: l.Version, bytes: panelBytes(l.Panel), values: jsonValues(content)}
			if compare(l) {
				h.content = contentOf(l.Panel)
			}
			into[key(l)], l.Panel = h, kind
			return nil
		}
	}
	if len(uids) > 0 {
		if _, err := p.API.Library.LibraryByUID(ctx, provision.Unique(uids), keep(byUID, func(l *store.LibraryPanel) string { return l.UID },
			func(l *store.LibraryPanel) bool { return sent["uid:"+l.UID] })); err != nil {
			return nil, err
		}
	}
	if _, err := p.API.Library.LibraryMany(ctx, ids, keep(byID, func(l *store.LibraryPanel) string { return l.ID },
		func(l *store.LibraryPanel) bool { return sent[l.ID] || slices.Contains(uids, l.UID) })); err != nil {
		return nil, err
	}
	cluster := doc.Metadata.Scope.Cluster
	var problems []model.Problem
	bytesIn, valuesIn := 0, valuesOf(linkForm(doc))
	for _, k := range keys {
		own := doc.Spec.Panels[k]
		uid := own.Library.UID
		l, ok := byUID[uid]
		ok = ok && uid != "" && fileMayUse(l.visibility, l.cluster, cluster)
		content := l.content
		if !ok {
			l, ok = byID[own.Library.ID]
			ok = ok && fileMayUse(l.visibility, l.cluster, cluster)
			content = l.content
		}
		if !ok {
			message := noPanelForID
			if uid != "" {
				message = noPanelForUID
			}
			problems = append(problems, refused(k, message))
			continue
		}
		if content != "" && panelDiffers(own, l.version, content) {
			problems = append(problems, refused(k, fmt.Sprintf("the panel differs from library panel %q: change the library panel, or drop the link", l.name)))
			continue
		}
		bytesIn, valuesIn = bytesIn+l.bytes, valuesIn+l.values
		if uid != "" {
			*pairs = append(*pairs, uid+"="+l.id)
		}
		doc.Spec.Panels[k] = model.Panel{Kind: l.kind, Library: &model.LibraryRef{ID: l.id}, Repeat: own.Repeat, Show: own.Show}
	}
	if len(problems) == 0 && (bytesIn > MaxFilledBytes || valuesIn > maxBodyValues) {
		problems = append(problems, model.Problem{Path: "spec.panels", Message: "the library panels this dashboard links hold more than a read fills in"})
	}
	return problems, nil
}

// linkFileVariables is linkFilePanels for the variables, with the rules a save holds a new link to. filled is doc with
// the definitions in.
func (p *Provisioner) linkFileVariables(ctx context.Context, doc *model.Dashboard, pairs *[]string) (filled model.Dashboard, problems []model.Problem, err error) {
	_, ids := store.LibraryVariableRefs(*doc)
	if len(ids) == 0 {
		return *doc, nil, nil
	}
	if p.API.LibraryVariables == nil {
		return *doc, []model.Problem{{Path: "spec.variables", Message: "library variables are not served here"}}, nil
	}
	var uids []string
	names := make([]string, len(doc.Spec.Variables))
	for i, v := range doc.Spec.Variables {
		names[i] = v.Name
		if v.Library != nil && v.Library.UID != "" {
			uids = append(uids, v.Library.UID)
		}
	}
	byUID := map[string]store.LibraryVariable{}
	if len(uids) > 0 {
		if byUID, err = p.Store.LibraryVariableByUID(ctx, provision.Unique(uids)); err != nil {
			return *doc, nil, err
		}
	}
	lower := make([]string, len(ids))
	for i, id := range ids {
		lower[i] = strings.ToLower(id)
	}
	byID, err := p.API.LibraryVariables.LibraryVariableMany(ctx, lower)
	if err != nil {
		return *doc, nil, err
	}
	cluster := doc.Metadata.Scope.Cluster
	stored, full := slices.Clone(doc.Spec.Variables), slices.Clone(doc.Spec.Variables)
	links, values := 0, 0
	for i, own := range doc.Spec.Variables {
		if own.Library == nil {
			continue
		}
		links++
		refuse := func(message string) {
			problems = append(problems, model.Problem{Path: fmt.Sprintf("spec.variables[%d].libraryVariable", i), Message: message})
		}
		uid := own.Library.UID
		l, ok := byUID[uid]
		ok = ok && uid != "" && fileMayUse(l.Visibility, l.Cluster, cluster)
		if !ok {
			l, ok = byID[strings.ToLower(own.Library.ID)]
			ok = ok && fileMayUse(l.Visibility, l.Cluster, cluster)
		}
		if !ok {
			if uid != "" {
				refuse(noVariableForUID)
			} else {
				refuse(noVariableForID)
			}
			continue
		}
		sent := definitionOf(own)
		defined := sent != definitionOf(model.Variable{Kind: own.Kind})
		v := own.Library.Version
		if defined && (v == 0 || v == l.Version) && sent != definitionOf(l.Variable) || v == l.Version && own.Kind != l.Variable.Kind {
			refuse(fmt.Sprintf("the variable differs from library variable %q: change the library variable, or drop the link", l.Name))
			continue
		}
		var expr []string
		if l.Variable.Query != nil {
			expr = variables.Names(l.Variable.Query.Expr)
		}
		for _, name := range expr {
			if !slices.Contains(names[:i], name) {
				refuse(fmt.Sprintf("it reads $%s: add a variable of that name above it first", name))
			}
		}
		for _, name := range variables.Names(l.Variable.AllValue) {
			if !slices.Contains(names, name) && !slices.Contains(expr, name) {
				refuse(fmt.Sprintf("it reads $%s: add a variable of that name", name))
			}
		}
		values += valuesOf(l.Variable)
		if uid != "" {
			*pairs = append(*pairs, uid+"="+l.ID)
		}
		linked := own
		linked.Library = &model.VariableRef{ID: l.ID}
		stored[i] = linkedVariable(linked)
		stored[i].Kind = l.Variable.Kind
		full[i] = filledVariable(linked, l)
		full[i].Kind = l.Variable.Kind
	}
	if len(problems) > 0 {
		return *doc, problems, nil
	}
	doc.Spec.Variables = stored
	if links > maxVariableLinks {
		problems = append(problems, model.Problem{Path: "spec.variables", Message: fmt.Sprintf("a dashboard links at most %d library variables", maxVariableLinks)})
	} else if valuesOf(linkForm(doc))+values > maxBodyValues {
		problems = append(problems, model.Problem{Path: "spec.variables", Message: "the dashboard and what it links hold more than a read fills in"})
	}
	filled = *doc
	filled.Spec.Variables = full
	return filled, problems, nil
}

// cut is s held to n bytes, not through a letter.
func cut(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "")
}
