package k8s

import (
	"context"
	"errors"
	"fmt"
	"hash/fnv"
	"math/rand/v2"
	"os"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	typedcorev1 "k8s.io/client-go/kubernetes/typed/core/v1"
	"k8s.io/client-go/tools/cache"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// The Pods list asks for one page: the server filters, sorts and counts the
// pod rows (pod_index.go) and sends the page, the number that matched and the
// counts of the namespace chosen, so the page no longer holds every pod of a
// large cluster. The rows come from the pod informer, watched as
// kubeast:cache, after the caller's own identity is asked whether it may list
// those pods; until the informer has synced, or when it cannot run, they come
// from listing the cluster as the caller, 500 pods at a time.

const (
	PodPageMaxLimit = 500
	podPageSyncWait = 5 * time.Second
	podListChunk    = 500
	podAccessTTL    = 60 * time.Second
)

// PodSortKeys are the columns the Pods list sorts by.
var PodSortKeys = []string{"name", "ready", "status", "restarts", "pod_ip", "node_name", "age", "health", "find"}

// PodHealthNames are the health filter's values: the Cluster View card colours.
var PodHealthNames = []string{"ok", "warn", "error"}

type PodPageQuery struct {
	Namespace string // "" = every namespace the caller may list
	Search    string // in name, namespace, node or pod IP
	Sort      string // one of PodSortKeys; "" = the API's order (namespace/name)
	Desc      bool
	Offset    int
	Limit     int
	Revision  string // the revision the caller's page is from
	// OwnerKind and OwnerName keep one owner's pods (the Resource Graph's pod group list); the summary
	// counts them only
	OwnerKind, OwnerName string
	Health               string // one of PodHealthNames: the rows of that card colour, counted before it
	// the Dashboard pod window and the drawers' pod lists, counted before them like the search
	Phase, RuntimeClass, PriorityClass string
	ServiceAccounts                    []string // <namespace>/<name>; a pod running as any of them
	ConfigMap, Secret                  string   // a pod naming it (podrow.ReferenceNames), with Namespace
	// Tokens: the search as the AI's find_pods matches — every word of it in the name, or in one label's key and value
	Tokens bool
	// Groups: the page counts the pods it matched per namespace, node and phase (the AI's summary and counts), the
	// GroupTop largest of each (podGroupTop when 0) and "(other)" for the rest
	Groups   bool
	GroupTop int
	// LabelSelector keeps the rows whose labels it selects (nil: no selector)
	LabelSelector     labels.Selector
	LabelSelectorText string // as asked, for the answer's filters
}

// PodGroupCount is the pods of one namespace, node or phase; "(other)" sums the ones past the largest.
type PodGroupCount struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

const (
	podGroupTop = 20
	// PodGroupTopMax caps group_top
	PodGroupTopMax = 1000
)

type PodListItem struct {
	Name              string `json:"name"`
	Namespace         string `json:"namespace"`
	Status            string `json:"status"` // the Status column (podListView)
	Phase             string `json:"phase"`
	Ready             string `json:"ready"`
	RestartCount      int32  `json:"restart_count"`
	NodeName          string `json:"node_name"`
	PodIP             string `json:"pod_ip"`
	CreatedAt         string `json:"created_at"`
	DeletionTimestamp string `json:"deletion_timestamp,omitempty"`
	ServiceAccount    string `json:"service_account_name,omitempty"`
}

type PodReasonCount struct {
	Reason string `json:"reason"`
	Count  int    `json:"count"`
}

// PodStats are the Pods list's summary cards, over the namespace chosen
// (the search does not change them).
type PodStats struct {
	Total       int              `json:"total"`
	Ready       int              `json:"ready"`
	NotReady    int              `json:"not_ready"`
	Pending     int              `json:"pending"`
	Terminating int              `json:"terminating"`
	Error       int              `json:"error"`
	Restarted   int              `json:"restarted"`
	Completed   int              `json:"completed"`
	TopReasons  []PodReasonCount `json:"top_reasons"`
	Health      PodHealthCounts  `json:"health"`
}

// PodHealthCounts counts the rows by the Cluster View card colour (podHealth).
type PodHealthCounts struct {
	OK    int `json:"ok"`
	Warn  int `json:"warn"`
	Error int `json:"error"`
}

// PodPageFilters are a drawer table's conditions as the page applied them, so a screen can tell a server that left one out.
type PodPageFilters struct {
	Namespace      string `json:"namespace,omitempty"`
	ConfigMap      string `json:"config_map,omitempty"`
	Secret         string `json:"secret,omitempty"`
	ServiceAccount string `json:"service_account,omitempty"`
	LabelSelector  string `json:"label_selector,omitempty"`
	Owner          string `json:"owner,omitempty"` // <kind>/<name>
}

type PodPage struct {
	Filters     PodPageFilters  `json:"filters"`
	ByNamespace []PodGroupCount `json:"by_namespace,omitempty"`
	ByNode      []PodGroupCount `json:"by_node,omitempty"`
	ByPhase     []PodGroupCount `json:"by_phase,omitempty"`
	Items       []PodListItem   `json:"items"`
	Total       int             `json:"total"` // rows the search matched
	// NotRunning: of those, the ones whose Status (the phase without one) is not Running, Completed or Succeeded
	NotRunning int      `json:"not_running"`
	Stats      PodStats `json:"stats"`
	// Revision changes when a row the caller may see could show something new;
	// "" when the rows were listed (no informer to say).
	Revision  string `json:"revision"`
	Unchanged bool   `json:"unchanged,omitempty"` // the caller's Revision is current: nothing else is sent
	Source    string `json:"source"`              // "index" or "list"
}

var errPodsForbidden = apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "",
	errors.New("your identity in this cluster may not list pods in every namespace"))

// GetPodPage returns one page of the Pods list, made for this caller alone.
func (s *Service) GetPodPage(ctx context.Context, q PodPageQuery) (*PodPage, error) {
	set, err := s.callerPodRows(ctx, q.Namespace, q.Revision, false)
	if err != nil {
		return nil, err
	}
	defer set.done()
	return podPageOf(set, q, s.podNow()), nil
}

// podPageOf is q's page of set's rows, or the short answer when the caller's revision is current.
func podPageOf(set *podRowSet, q PodPageQuery, now time.Time) *PodPage {
	if set.unchanged {
		return &PodPage{Filters: q.filters(), Items: []PodListItem{}, Stats: PodStats{TopReasons: []PodReasonCount{}}, Revision: set.revision, Unchanged: true, Source: set.source}
	}
	return podPageFrom(set.rows, set.revision, set.source, q, now)
}

// podPageFrom is q's page of rows under the revision rev.
func podPageFrom(rows []*podRow, rev, source string, q PodPageQuery, now time.Time) *PodPage {
	page := buildPodPage(rowsOfOwner(rows, q.OwnerKind, q.OwnerName), q, now)
	page.Filters, page.Revision, page.Source = q.filters(), rev, source
	return page
}

func (q PodPageQuery) filters() PodPageFilters {
	f := PodPageFilters{Namespace: q.Namespace, ConfigMap: q.ConfigMap, Secret: q.Secret, ServiceAccount: strings.Join(q.ServiceAccounts, ",")}
	if q.LabelSelector != nil {
		f.LabelSelector = q.LabelSelectorText
	}
	if q.OwnerKind != "" {
		f.Owner = q.OwnerKind + "/" + q.OwnerName
	}
	return f
}

// rowNeedsALook is the floating chat's podNotRunning: the Status, else the phase, is not one that asks nothing.
func rowNeedsALook(r *podRow) bool {
	word := r.status
	if word == "" {
		word = r.phase
	}
	return word != "" && word != "Running" && word != "Completed" && word != "Succeeded"
}

// searchWords splits a search as the AI's find_pods does: lower case, everything but letters and digits a separator.
func searchWords(q string) []string {
	return strings.FieldsFunc(strings.ToLower(q), func(c rune) bool { return !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9') })
}

func normalizeWords(s string) string { return strings.Join(searchWords(s), " ") }

// podRowHas is the search of the Pods list and the Cluster View map: needle (lower-case) in the pod's name, namespace,
// node or IP. Names, namespaces and nodes are lower-case DNS names.
func podRowHas(r *podRow, needle string) bool {
	return strings.Contains(r.name, needle) || strings.Contains(r.namespace, needle) ||
		strings.Contains(r.node, needle) || strings.Contains(strings.ToLower(r.podIP), needle)
}

// wordsMatchPod: every word in the pod's name, or every word in one label's "key value".
func wordsMatchPod(words []string, r *podRow) bool {
	all := func(hay string) bool {
		for _, w := range words {
			if !strings.Contains(hay, w) {
				return false
			}
		}
		return true
	}
	if all(normalizeWords(r.name)) {
		return true
	}
	if r.labels == "" {
		return false
	}
	for _, pair := range strings.Split(r.labels, "\x1e") {
		if all(normalizeWords(strings.Replace(pair, "\x1f", " ", 1))) {
			return true
		}
	}
	return false
}

func findScore(r *podRow) int32 {
	score := int32(0)
	// running and every container ready first — a Running pod not ready ranks as
	// before, when its status read NotReady
	if strings.EqualFold(r.status, "running") && (r.containers == 0 || r.ready == r.containers) {
		score = 10
	}
	if r.containers > 0 && r.ready == r.containers {
		score++
	}
	return score
}

func podGroupCounts(rows []*podRow, top int, key func(*podRow) string) []PodGroupCount {
	counts := map[string]int{}
	for _, r := range rows {
		counts[key(r)]++
	}
	out := make([]PodGroupCount, 0, len(counts))
	for k, n := range counts {
		if k == "" {
			k = "(none)"
		}
		out = append(out, PodGroupCount{Name: k, Count: n})
	}
	slices.SortFunc(out, func(a, b PodGroupCount) int {
		if a.Count != b.Count {
			return b.Count - a.Count
		}
		return strings.Compare(a.Name, b.Name)
	})
	if len(out) > top {
		rest := 0
		for _, g := range out[top:] {
			rest += g.Count
		}
		out = append(out[:top], PodGroupCount{Name: "(other)", Count: rest})
	}
	return out
}

// rowLabels reads a row's labels for a label selector (labels.Labels).
type rowLabels string

func (l rowLabels) Lookup(key string) (string, bool) {
	if l == "" {
		return "", false
	}
	for _, pair := range strings.Split(string(l), "\x1e") {
		if k, v, _ := strings.Cut(pair, "\x1f"); k == key {
			return v, true
		}
	}
	return "", false
}

func (l rowLabels) Get(key string) string {
	v, _ := l.Lookup(key)
	return v
}

func (l rowLabels) Has(key string) bool {
	_, ok := l.Lookup(key)
	return ok
}

// rowsOfOwner keeps one owner's rows; no kind keeps them all.
func rowsOfOwner(rows []*podRow, kind, name string) []*podRow {
	if kind == "" {
		return rows
	}
	out := make([]*podRow, 0)
	for _, r := range rows {
		if r.ownerKind == kind && r.ownerName == name {
			out = append(out, r)
		}
	}
	return out
}

// podRowSet is the rows a caller may see for one namespace choice.
type podRowSet struct {
	rows      []*podRow
	revision  string // "" when the rows were listed
	unchanged bool   // the caller's revision is current: no rows
	source    string // "index" or "list"
	release   func() // gives back the place the rows took, of podRowSlots or podRowLists
	// a set callerPodRows gave a caller whose answer is shared holds no rows yet: the informer set and the access
	// decision its answer's build reads them by (pods_share.go)
	ci         *clusterInformers
	all        bool
	namespaces []string
}

// done gives back the set's place; every caller defers it.
func (p *podRowSet) done() {
	if p.release != nil {
		p.release()
		p.release = nil
	}
}

// podRowSlots bounds the callers holding every pod row at once to the CPUs:
// the work on the rows is CPU-bound, so more at once only multiplied the
// copies — 400 people opening the Pods page at once took k8s-service from 93
// to 482 MiB. A place is taken after the access check, so callers waiting on
// the cluster's answer do not hold one; who lists the rows takes one of podRowLists.
var podRowSlots = make(chan struct{}, podRowConcurrency(runtime.GOMAXPROCS(0)))

// maxPodRowPlaces: the chart sets no CPU limit, so Go counts every CPU of the node, and each place holds about 2 MB of
// rows on 50 000 pods — 96 places on a big node would add some 190 MB where the measured crowd had 482 MiB of 512 Mi.
const maxPodRowPlaces = 8

// podRowConcurrency is the CPUs up to maxPodRowPlaces, or POD_ROW_CONCURRENCY when set.
func podRowConcurrency(procs int) int {
	if n, err := strconv.Atoi(os.Getenv("POD_ROW_CONCURRENCY")); err == nil && n > 0 {
		return n
	}
	return max(1, min(procs, maxPodRowPlaces))
}

func takePodRowSlot(ctx context.Context) (func(), error) {
	select {
	case podRowSlots <- struct{}{}:
		return func() { <-podRowSlots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// callerPodRows returns the pod rows the caller may see in namespace ("" =
// every namespace it may see): from the informer after podListAccess, or
// listed as the caller until the informer can serve. A revision equal to the
// current one returns unchanged and no rows. With share, the informer's set
// holds no rows and no place: its caller's answer is built for everyone with
// the same decision and query (pods_share.go), which reads them.
func (s *Service) callerPodRows(ctx context.Context, namespace, revision string, share bool) (*podRowSet, error) {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, errNotLoaded
	}
	if ci := b.overviewInformers(); ci != nil && ci.waitSynced(ctx, podPageSyncWait) {
		all, namespaces, err := s.podListAccess(ctx, b, namespace)
		if err != nil {
			return nil, err
		}
		rev := ci.podRevision() + "." + accessPrint(all, namespaces)
		if revision != "" && revision == rev {
			return &podRowSet{revision: rev, unchanged: true, source: "index"}, nil
		}
		accesstrail.Cached(ctx, "pod rows (watched as "+overviewCacheUser+")")
		if share {
			return &podRowSet{revision: rev, source: "index", ci: ci, all: all, namespaces: namespaces}, nil
		}
		release, err := takePodRowSlot(ctx)
		if err != nil {
			return nil, err
		}
		return &podRowSet{rows: ci.podRows(all, namespaces), revision: rev, source: "index", release: release}, nil
	}
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	namespaces, err := callerNamespaces(ctx, namespace)
	if err != nil {
		return nil, err
	}
	release, err := podRowLists.take(ctx, b.id)
	if err != nil {
		return nil, err
	}
	rows, err := listPodRows(ctx, cs.CoreV1(), namespaces)
	if err != nil {
		release()
		return nil, err
	}
	return &podRowSet{rows: rows, source: "list", release: release}, nil
}

// callerNamespaces is what a list as the caller covers: the namespace chosen
// (inside a namespace-scoped grant), else the grant's namespaces, else nil
// (every namespace).
func callerNamespaces(ctx context.Context, namespace string) ([]string, error) {
	scope := scopeFromCtx(ctx)
	if namespace == "" {
		return scope, nil
	}
	if len(scope) > 0 && !slices.Contains(scope, namespace) {
		return nil, apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "",
			fmt.Errorf("namespace %q is outside your grant on this cluster", namespace))
	}
	return []string{namespace}, nil
}

// podRevision names the pod rows' state: it changes when a row shows
// something new, and with every new informer set.
func (ci *clusterInformers) podRevision() string {
	return ci.epoch + "-" + strconv.FormatUint(ci.podRev.Load(), 36)
}

// podRows returns the rows of every namespace (all) or of the listed ones.
func (ci *clusterInformers) podRows(all bool, namespaces []string) []*podRow {
	ci.touch()
	var objs []interface{}
	if all {
		objs = ci.pods.List()
	} else {
		for _, ns := range namespaces {
			got, _ := ci.pods.ByIndex(cache.NamespaceIndex, ns)
			objs = append(objs, got...)
		}
	}
	rows := make([]*podRow, 0, len(objs))
	for _, o := range objs {
		if r, ok := o.(*podRow); ok {
			rows = append(rows, r)
		}
	}
	return rows
}

// podListAccess decides which pods the caller may be shown from the informer,
// asking the cluster as the caller (SelfSubjectAccessReview "list pods",
// remembered podAccessTTL): every namespace (all) for a cluster-wide grant,
// else the namespaces it may list. A namespace-scoped grant is asked per
// namespace of its scope, as its lists are made; one the cluster refuses is
// left out, as listAcrossNamespaces skips it, and only when every one is
// refused is the answer a refusal.
func (s *Service) podListAccess(ctx context.Context, b *clientBundle, namespace string) (bool, []string, error) {
	scope := scopeFromCtx(ctx)
	if len(scope) == 0 {
		ok, err := s.mayListPods(ctx, b, "")
		if err != nil {
			return false, nil, err
		}
		if ok && namespace == "" {
			return true, nil, nil
		}
		if ok {
			return false, []string{namespace}, nil
		}
		if namespace == "" {
			return false, nil, errPodsForbidden
		}
		scope = []string{namespace}
	} else if namespace != "" {
		if !slices.Contains(scope, namespace) {
			return false, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "",
				fmt.Errorf("namespace %q is outside your grant on this cluster", namespace))
		}
		scope = []string{namespace}
	}
	questions := make([]listQuestion, len(scope))
	for i, ns := range scope {
		questions[i] = listQuestion{resource: "pods", namespace: ns}
	}
	answers, err := s.mayListAll(ctx, b, questions)
	if err != nil {
		return false, nil, err
	}
	allowed := make([]string, 0, len(scope))
	for i, ns := range scope {
		if answers[i] {
			allowed = append(allowed, ns)
		}
	}
	if len(allowed) == 0 {
		return false, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "",
			errors.New("your identity in this cluster may not list pods in these namespaces"))
	}
	return false, allowed, nil
}

// accessCheckTTL is how long one answer is remembered: up to a fifth under the minute, never over it, so people who came
// together do not all ask again at one moment and a revoked permission still counts within the minute.
func accessCheckTTL() time.Duration {
	return podAccessTTL - rand.N(podAccessTTL/5)
}

// mayListPods asks whether the caller may list pods in namespace ("" = every
// namespace), from this process's answers or by a SelfSubjectAccessReview, for the rows read as kubeast:cache (mayListShown).
func (s *Service) mayListPods(ctx context.Context, b *clientBundle, namespace string) (bool, error) {
	return s.mayListShown(ctx, b, "", "pods", namespace)
}

// mayList asks whether the caller may list resource (core group) in namespace
// ("" = every namespace, or a cluster-scoped kind), remembered podAccessTTL.
func (s *Service) mayList(ctx context.Context, b *clientBundle, resource, namespace string) (bool, error) {
	return s.mayListGroup(ctx, b, "", resource, namespace)
}

// MayListKind is mayListGroup across the cluster for the live list updates (ws.ListChecker).
func (s *Service) MayListKind(ctx context.Context, group, resource string) (bool, error) {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return false, errNotLoaded
	}
	return s.mayListGroup(ctx, b, group, resource, "")
}

// mayListGroup is mayList for a resource of any API group.
func (s *Service) mayListGroup(ctx context.Context, b *clientBundle, group, resource, namespace string) (bool, error) {
	what, attrs := listCheck(group, resource, namespace)
	return s.mayDo(ctx, b, what, attrs)
}

// mayGetNamespace asks whether the caller may read the namespace name, with the attributes the API server gives that
// read (GET /api/v1/namespaces/<name> is in the namespace of its own name), remembered as mayList's answers, for the
// namespaces read as kubeast:cache (mayDoShown).
func (s *Service) mayGetNamespace(ctx context.Context, b *clientBundle, name string) (bool, error) {
	return s.mayDoShown(ctx, b, "namespaces_get_allowed:"+name, authorizationv1.ResourceAttributes{Verb: "get", Resource: "namespaces", Namespace: name, Name: name})
}

// mayDo asks whether the caller may do what attrs describe, from this process's answers or by a SelfSubjectAccessReview, remembered
// accessCheckTTL under what (with the cluster and the identity added).
func (s *Service) mayDo(ctx context.Context, b *clientBundle, what string, attrs authorizationv1.ResourceAttributes) (bool, error) {
	if b.authz == nil {
		return true, nil
	}
	key := s.clusterCacheKey(ctx, what)
	if allowed, ok := s.rememberedAccess(ctx, key, what); ok {
		return allowed, nil
	}
	if s.answered.askedAgain(key, time.Now()) {
		ctx = askingAgain(ctx)
	}
	s.grantWatchFor(ctx, b)
	who := s.whoOf(ctx, b, attrs)
	// The key holds the cluster and the identity the review goes out as, all its answer depends on.
	return s.askOnce(ctx, b, key, func(ctx context.Context) (bool, error) {
		if known, ok := s.rememberedAccess(ctx, key, what); ok {
			return known, nil
		}
		accessReviews.asPerson.Inc()
		review, err := b.authz.SelfSubjectAccessReviews().Create(ctx, &authorizationv1.SelfSubjectAccessReview{
			Spec: authorizationv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &attrs},
		}, metav1.CreateOptions{})
		if err != nil {
			return false, err
		}
		end := time.Now().Add(accessCheckTTL())
		s.accessAnswers.set(key, review.Status.Allowed, end, who)
		s.answered.answered(key, end)
		return review.Status.Allowed, nil
	})
}

// rememberedAccess is the answer this process got for key and still keeps (accessAnswers), noted for a recorded call
// as a cache hit.
func (s *Service) rememberedAccess(ctx context.Context, key, question string) (bool, bool) {
	allowed, ok := s.accessAnswers.get(key, time.Now())
	if ok {
		accesstrail.Cached(ctx, "cache "+question)
	}
	return allowed, ok
}

// askOnce is one access question to b's cluster at a time per key, whoever waits on it. A question the cluster did not
// answer in time ends the reads of everyone who waited on it (noteNoAnswer), not only of the request whose call it was.
//
// The question is one per drop of the cluster's answers too: a caller that comes after the RBAC watch dropped answers
// does not join a question that went out before it, whose answer the cluster may have given from before the change.
func (s *Service) askOnce(ctx context.Context, b *clientBundle, key string, ask func(context.Context) (bool, error)) (bool, error) {
	flightKey := key + "\x00" + strconv.FormatUint(s.accessAnswers.clusterHead(clusterKey(ctx, b)), 10)
	allowed, joined, err := s.accessChecks.Do(ctx, flightKey, ask)
	if joined && err == nil {
		accesstrail.Cached(ctx, "the same access question of another request")
	}
	noteNoAnswer(ctx, b.id, err)
	return allowed, err
}

// listQuestion is one "may the caller list this?".
type listQuestion struct{ group, resource, namespace string }

// mayListAll answers one request's questions side by side, listFanOutWorkers at a time, each by mayListShown, for what
// is read as kubeast:cache. A failed question fails the whole, the first in order as they would have failed in turn.
func (s *Service) mayListAll(ctx context.Context, b *clientBundle, questions []listQuestion) ([]bool, error) {
	answers := make([]bool, len(questions))
	errs := make([]error, len(questions))
	var wg sync.WaitGroup
	places := make(chan struct{}, listFanOutWorkers)
	for i, q := range questions {
		places <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-places }()
			answers[i], errs[i] = s.mayListShown(ctx, b, q.group, q.resource, q.namespace)
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return nil, err
		}
	}
	return answers, nil
}

// accessPrint is part of the revision, so a page is sent again when the
// namespaces the caller may see change.
func accessPrint(all bool, namespaces []string) string {
	if all {
		return "all"
	}
	h := fnv.New32a()
	for _, ns := range namespaces {
		h.Write([]byte(ns))
		h.Write([]byte{0})
	}
	return strconv.FormatUint(uint64(h.Sum32()), 36)
}

// listPodRows lists pods as the caller, podListChunk at a time, keeping only
// the rows: every namespace for nil namespaces, else each listed one, where a
// namespace the cluster refuses or does not have is skipped unless every one
// is (listAcrossNamespaces).
func listPodRows(ctx context.Context, pods typedcorev1.PodsGetter, namespaces []string) ([]*podRow, error) {
	in := newInterner()
	list := func(ns string) ([]*podRow, error) {
		var rows []*podRow
		opts := metav1.ListOptions{Limit: podListChunk}
		for {
			l, err := pods.Pods(ns).List(ctx, opts)
			if err != nil {
				return nil, fmt.Errorf("list pods: %w", err)
			}
			for i := range l.Items {
				rows = append(rows, toPodRow(&l.Items[i], in))
			}
			if l.Continue == "" {
				return rows, nil
			}
			opts.Continue = l.Continue
		}
	}
	if len(namespaces) == 0 {
		return list("")
	}
	return fanOutNamespaces(namespaces, list)
}

// buildPodPage counts, filters, sorts and cuts the rows.
func buildPodPage(rows []*podRow, q PodPageQuery, now time.Time) *PodPage {
	page := &PodPage{Stats: podStats(rows), Items: []PodListItem{}}
	matched := rows
	if words := searchWords(q.Search); q.Tokens && len(words) > 0 {
		matched = make([]*podRow, 0)
		for _, r := range rows {
			if wordsMatchPod(words, r) {
				matched = append(matched, r)
			}
		}
	} else if needle := strings.ToLower(strings.TrimSpace(q.Search)); needle != "" {
		matched = make([]*podRow, 0, len(rows))
		for _, r := range rows {
			if podRowHas(r, needle) {
				matched = append(matched, r)
			}
		}
	} else {
		matched = slices.Clone(rows)
	}
	if h := slices.Index(PodHealthNames, q.Health); h >= 0 {
		matched = slices.DeleteFunc(matched, func(r *podRow) bool { return int(r.health) != h })
	}
	if q.Phase != "" {
		// the dashboard counts a pod with no phase yet as Unknown (overviewFor), so its Unknown bar lists those too
		matched = slices.DeleteFunc(matched, func(r *podRow) bool {
			return r.phase != q.Phase && !(q.Phase == string(corev1.PodUnknown) && r.phase == "")
		})
	}
	if q.RuntimeClass != "" {
		matched = slices.DeleteFunc(matched, func(r *podRow) bool { return r.runtimeClass != q.RuntimeClass })
	}
	if q.PriorityClass != "" {
		matched = slices.DeleteFunc(matched, func(r *podRow) bool { return r.priorityClass != q.PriorityClass })
	}
	if len(q.ServiceAccounts) > 0 {
		matched = slices.DeleteFunc(matched, func(r *podRow) bool {
			return r.serviceAccount == "" || !slices.Contains(q.ServiceAccounts, r.namespace+"/"+r.serviceAccount)
		})
	}
	if q.ConfigMap != "" {
		matched = slices.DeleteFunc(matched, func(r *podRow) bool { return !refsHold(r.common().configMaps, q.ConfigMap) })
	}
	if q.Secret != "" {
		matched = slices.DeleteFunc(matched, func(r *podRow) bool { return !refsHold(r.common().secrets, q.Secret) })
	}
	if q.LabelSelector != nil {
		matched = slices.DeleteFunc(matched, func(r *podRow) bool { return !q.LabelSelector.Matches(rowLabels(r.labels)) })
	}
	if q.Groups {
		top := q.GroupTop
		if top <= 0 {
			top = podGroupTop
		}
		page.ByNamespace = podGroupCounts(matched, top, func(r *podRow) string { return r.namespace })
		page.ByNode = podGroupCounts(matched, top, func(r *podRow) string { return r.node })
		page.ByPhase = podGroupCounts(matched, top, func(r *podRow) string { return r.phase })
	}
	sortPodRows(matched, q.Sort, q.Desc, now)
	page.Total = len(matched)
	for _, r := range matched {
		if rowNeedsALook(r) {
			page.NotRunning++
		}
	}
	limit := q.Limit
	if limit <= 0 || limit > PodPageMaxLimit {
		limit = PodPageMaxLimit
	}
	start := min(max(q.Offset, 0), len(matched))
	end := min(start+limit, len(matched))
	for _, r := range matched[start:end] {
		page.Items = append(page.Items, r.item())
	}
	return page
}

func (r *podRow) item() PodListItem {
	it := PodListItem{
		Name: r.name, Namespace: r.namespace, Status: r.status, Phase: r.phase,
		Ready:        strconv.Itoa(int(r.ready)) + "/" + strconv.Itoa(int(r.containers)),
		RestartCount: r.restarts, NodeName: r.node, PodIP: r.podIP, ServiceAccount: r.serviceAccount,
	}
	if r.created != 0 {
		it.CreatedAt = time.Unix(r.created, 0).UTC().Format(time.RFC3339)
	}
	if r.deleted != 0 {
		it.DeletionTimestamp = time.Unix(r.deleted, 0).UTC().Format(time.RFC3339)
	}
	return it
}

// podStats counts the summary cards, a pod in one state card so that they add
// up to the total: Error = Failed or a status that names an error, Terminating
// = kubectl's STATUS, then Pending and Completed by the phase, Ready = Running
// with every container ready and Not Ready what is left (Running not ready, the
// phase Unknown, a lost node's pod being deleted). Restarted is what a pod went
// through, not a state, and counts apart. Then the four most common statuses
// (ties in the API's order).
func podStats(rows []*podRow) PodStats {
	st := PodStats{Total: len(rows), TopReasons: []PodReasonCount{}}
	type reason struct {
		count int
		first *podRow
	}
	reasons := map[string]*reason{}
	for _, r := range rows {
		phase := r.phase
		if phase == "" {
			phase = r.status
		}
		switch {
		case phase == string(corev1.PodFailed) || statusNamesError(r.status):
			st.Error++
		case r.status == podStatusTerminating:
			st.Terminating++
		case phase == string(corev1.PodPending):
			st.Pending++
		case phase == string(corev1.PodSucceeded):
			st.Completed++
		case phase == string(corev1.PodRunning) && r.deleted == 0 && r.containers > 0 && r.ready == r.containers:
			st.Ready++
		default:
			st.NotReady++
		}
		if r.restarts > 0 {
			st.Restarted++
		}
		switch r.health {
		case podHealthOK:
			st.Health.OK++
		case podHealthWarn:
			st.Health.Warn++
		default:
			st.Health.Error++
		}
		if c := reasons[r.status]; c != nil {
			c.count++
			if apiOrder(r, c.first) < 0 {
				c.first = r
			}
		} else {
			reasons[r.status] = &reason{count: 1, first: r}
		}
	}
	names := make([]string, 0, len(reasons))
	for n := range reasons {
		names = append(names, n)
	}
	slices.SortFunc(names, func(a, b string) int {
		if d := reasons[b].count - reasons[a].count; d != 0 {
			return d
		}
		return apiOrder(reasons[a].first, reasons[b].first)
	})
	for _, n := range names[:min(4, len(names))] {
		st.TopReasons = append(st.TopReasons, PodReasonCount{Reason: n, Count: reasons[n].count})
	}
	return st
}

func statusNamesError(status string) bool {
	s := strings.ToLower(status)
	for _, w := range []string{"error", "failed", "backoff", "errimagepull", "oomkilled"} {
		if strings.Contains(s, w) {
			return true
		}
	}
	return false
}

// sortPodRows sorts by the column, ties and no column in the API's order.
// Strings compare letters without case first, as the page's localeCompare did
// for these ASCII values.
func sortPodRows(rows []*podRow, key string, desc bool, now time.Time) {
	dir := 1
	if desc {
		dir = -1
	}
	age := func(r *podRow) int64 {
		if r.created == 0 {
			return 0
		}
		return max(0, now.Unix()-r.created)
	}
	ratio := func(r *podRow) float64 {
		if r.containers == 0 {
			return 0
		}
		return float64(r.ready) / float64(r.containers)
	}
	slices.SortFunc(rows, func(a, b *podRow) int {
		c := 0
		switch key {
		case "name":
			c = foldCompare(a.name, b.name)
		case "ready":
			c = compareOrdered(ratio(a), ratio(b))
		case "status":
			c = foldCompare(a.status, b.status)
		case "restarts":
			c = compareOrdered(a.restarts, b.restarts)
		case "pod_ip":
			c = foldCompare(a.podIP, b.podIP)
		case "node_name":
			c = foldCompare(a.node, b.node)
		case "age":
			c = compareOrdered(age(a), age(b))
		case "health":
			// errors first, then warnings
			c = compareOrdered(int32(b.health), int32(a.health))
		case "find":
			// as find_pods ranks: running and every container ready first, then fewer restarts, namespace, name
			c = compareOrdered(findScore(b), findScore(a))
			if c == 0 {
				c = compareOrdered(a.restarts, b.restarts)
			}
		}
		if c != 0 {
			return c * dir
		}
		return apiOrder(a, b)
	})
}

func compareOrdered[T int32 | int64 | float64](a, b T) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

// apiOrder is the order the API lists pods in: by the store key
// "namespace/name", byte by byte.
func apiOrder(a, b *podRow) int {
	if a.namespace == b.namespace {
		return strings.Compare(a.name, b.name)
	}
	na, nb := a.namespace, b.namespace
	switch {
	case strings.HasPrefix(nb, na): // "a/…" against "a-b/…": '/' against '-'
		return compareOrdered(int32('/'), int32(nb[len(na)]))
	case strings.HasPrefix(na, nb):
		return compareOrdered(int32(na[len(nb)]), int32('/'))
	}
	return strings.Compare(na, nb)
}

// foldCompare compares ASCII letters without case, then exactly.
func foldCompare(a, b string) int {
	for i := 0; i < len(a) && i < len(b); i++ {
		ca, cb := lowerASCII(a[i]), lowerASCII(b[i])
		if ca != cb {
			return compareOrdered(int32(ca), int32(cb))
		}
	}
	if len(a) != len(b) {
		return compareOrdered(int32(len(a)), int32(len(b)))
	}
	return strings.Compare(a, b)
}

func lowerASCII(c byte) byte {
	if 'A' <= c && c <= 'Z' {
		return c + 'a' - 'A'
	}
	return c
}
