package helm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"runtime/metrics"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage"
	"helm.sh/helm/v3/pkg/storage/driver"
	helmtime "helm.sh/helm/v3/pkg/time"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/cli-runtime/pkg/genericclioptions"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
)

// The reads of a release's newest revision against a stand-in API server holding the release Secrets as Helm's own
// Secrets driver writes them, through the Helm SDK's real Secrets storage: the detail, its sections, resources and
// images read the release's Secrets as metadata and one Secret, and give the answer action.Get gives.

const apiNS = "apps"

type apiAsk struct {
	method, path string
	metadata     bool // a list asked as PartialObjectMetadataList
	selector     string
	limit, cont  string
}

type releaseAPI struct {
	srv *httptest.Server
	mu  sync.Mutex
	// secrets by namespace/name
	secrets map[string]*corev1.Secret
	asks    []apiAsk
	// page is the most items a list with a limit answers (0: the limit), as an API server may answer fewer.
	page int
	// afterMetadataList runs once, after the first metadata-only list was answered.
	afterMetadataList func(a *releaseAPI)
	// expired answers a list it is true for 410 Expired, as a continue token the API server no longer keeps.
	expired func(ask apiAsk) bool
	// forbidGets answers a Secret read by name 403, as to a user who may list Secrets and not get one.
	forbidGets bool
	// versionDown answers /version 503, as a cluster that does not answer.
	versionDown bool
}

func newReleaseAPI(t *testing.T) *releaseAPI {
	t.Helper()
	// the getter's raw kubeconfig loader reads no file of the machine running the tests
	t.Setenv("KUBECONFIG", filepath.Join(t.TempDir(), "none"))
	a := &releaseAPI{secrets: map[string]*corev1.Secret{}}
	a.srv = httptest.NewServer(a)
	t.Cleanup(a.srv.Close)
	return a
}

func revisionOf(name string, version int, status release.Status) *release.Release {
	return &release.Release{
		Name:      name,
		Namespace: apiNS,
		Version:   version,
		Info: &release.Info{
			Status:        status,
			Description:   fmt.Sprintf("Upgrade %d complete", version),
			FirstDeployed: helmtime.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC),
			LastDeployed:  helmtime.Date(2026, 11, 1, 0, version%60, version/60, 0, time.UTC),
		},
		Chart:    &chart.Chart{Metadata: &chart.Metadata{APIVersion: "v2", Name: name + "-chart", Version: fmt.Sprintf("1.%d.0", version), AppVersion: "2.0"}},
		Manifest: fmt.Sprintf("apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: %s\nspec:\n  template:\n    spec:\n      containers:\n      - name: app\n        image: shop:%d\n", name, version),
		Config:   map[string]interface{}{"replicas": version},
	}
}

// revisions are a release's revisions 1 to n as helm upgrade leaves them: the last deployed, the others superseded.
func revisions(name string, n int) []*release.Release {
	out := make([]*release.Release, 0, n)
	for v := 1; v <= n; v++ {
		status := release.StatusSuperseded
		if v == n {
			status = release.StatusDeployed
		}
		out = append(out, revisionOf(name, v, status))
	}
	return out
}

// store writes the revisions through Helm's Secrets driver, each in its release's namespace, and keeps the Secrets it
// made.
func (a *releaseAPI) store(t *testing.T, rels ...*release.Release) {
	t.Helper()
	cs := fake.NewClientset()
	for _, r := range rels {
		key := fmt.Sprintf("%s.%s.v%d", storage.HelmStorageType, r.Name, r.Version)
		if err := driver.NewSecrets(cs.CoreV1().Secrets(r.Namespace)).Create(key, r); err != nil {
			t.Fatalf("store %s: %v", key, err)
		}
		sec, err := cs.CoreV1().Secrets(r.Namespace).Get(context.Background(), key, metav1.GetOptions{})
		if err != nil {
			t.Fatal(err)
		}
		sec.Namespace = r.Namespace
		a.put(sec)
	}
}

// put keeps a Secret, in apiNS when it names no namespace.
func (a *releaseAPI) put(sec *corev1.Secret) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if sec.Namespace == "" {
		sec.Namespace = apiNS
	}
	a.secrets[sec.Namespace+"/"+sec.Name] = sec
}

func (a *releaseAPI) secret(name string) *corev1.Secret {
	return a.secretIn(apiNS, name)
}

func (a *releaseAPI) secretIn(namespace, name string) *corev1.Secret {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.secrets[namespace+"/"+name]
}

func (a *releaseAPI) reset() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.asks = nil
}

func (a *releaseAPI) asked() []apiAsk {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.asks)
}

// lists are the lists asked, metadata only or with the data.
func (a *releaseAPI) lists(metadata bool) []apiAsk {
	var out []apiAsk
	for _, ask := range a.asked() {
		if strings.HasSuffix(ask.path, "/secrets") && ask.metadata == metadata {
			out = append(out, ask)
		}
	}
	return out
}

// gets are the names of the Secrets of apiNS asked one by one.
func (a *releaseAPI) gets() []string {
	var out []string
	prefix := "/api/v1/namespaces/" + apiNS + "/secrets/"
	for _, ask := range a.asked() {
		if name, ok := strings.CutPrefix(ask.path, prefix); ok {
			out = append(out, name)
		}
	}
	return out
}

// getsIn are the namespace/name of every Secret asked one by one.
func (a *releaseAPI) getsIn() []string {
	var out []string
	for _, ask := range a.asked() {
		if namespace, name, ok := secretPath(ask.path); ok && name != "" {
			out = append(out, namespace+"/"+name)
		}
	}
	return out
}

// secretPath is the namespace ("" for every namespace) and the name ("" for a list) a path of Secrets names, or false.
func secretPath(path string) (namespace, name string, ok bool) {
	if path == "/api/v1/secrets" {
		return "", "", true
	}
	rest, ok := strings.CutPrefix(path, "/api/v1/namespaces/")
	if !ok {
		return "", "", false
	}
	namespace, rest, ok = strings.Cut(rest, "/")
	if !ok || namespace == "" {
		return "", "", false
	}
	if rest == "secrets" {
		return namespace, "", true
	}
	name, ok = strings.CutPrefix(rest, "secrets/")
	return namespace, name, ok && name != ""
}

func writeJSON(w http.ResponseWriter, code int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func (a *releaseAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	q := r.URL.Query()
	ask := apiAsk{method: r.Method, path: r.URL.Path, metadata: strings.Contains(r.Header.Get("Accept"), "as=PartialObjectMetadataList"),
		selector: q.Get("labelSelector"), limit: q.Get("limit"), cont: q.Get("continue")}
	a.asks = append(a.asks, ask)
	namespace, name, secrets := secretPath(r.URL.Path)
	secrets = secrets && r.Method == http.MethodGet
	switch {
	case r.URL.Path == "/version" && a.versionDown:
		a.mu.Unlock()
		writeJSON(w, http.StatusServiceUnavailable, metav1.Status{TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}, Status: metav1.StatusFailure,
			Reason: metav1.StatusReasonServiceUnavailable, Code: http.StatusServiceUnavailable, Message: "the server is not answering"})
	case r.URL.Path == "/version":
		a.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]string{"major": "1", "minor": "35", "gitVersion": "v1.35.0"})
	case secrets && name == "" && a.expired != nil && a.expired(ask):
		a.mu.Unlock()
		writeJSON(w, http.StatusGone, metav1.Status{TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}, Status: metav1.StatusFailure,
			Reason: metav1.StatusReasonExpired, Code: http.StatusGone, Message: "The provided continue parameter is too old"})
	case secrets && name == "":
		body := a.listLocked(ask, namespace)
		after := a.afterMetadataList
		if ask.metadata && after != nil {
			a.afterMetadataList = nil
		} else {
			after = nil
		}
		a.mu.Unlock()
		if secrets, ok := body.(corev1.SecretList); ok {
			writeSecretList(w, secrets)
		} else {
			writeJSON(w, http.StatusOK, body)
		}
		if after != nil {
			after(a)
		}
	case secrets && a.forbidGets:
		a.mu.Unlock()
		writeJSON(w, http.StatusForbidden, metav1.Status{TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}, Status: metav1.StatusFailure,
			Reason: metav1.StatusReasonForbidden, Code: http.StatusForbidden, Message: fmt.Sprintf("secrets %q is forbidden: cannot get resource \"secrets\"", name),
			Details: &metav1.StatusDetails{Name: name, Kind: "secrets"}})
	case secrets:
		sec, ok := a.secrets[namespace+"/"+name]
		a.mu.Unlock()
		if !ok {
			writeJSON(w, http.StatusNotFound, metav1.Status{TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}, Status: metav1.StatusFailure,
				Reason: metav1.StatusReasonNotFound, Code: http.StatusNotFound, Message: fmt.Sprintf("secrets %q not found", name),
				Details: &metav1.StatusDetails{Name: name, Kind: "secrets"}})
			return
		}
		out := sec.DeepCopy()
		out.TypeMeta = metav1.TypeMeta{Kind: "Secret", APIVersion: "v1"}
		writeJSON(w, http.StatusOK, out)
	default:
		a.mu.Unlock()
		writeJSON(w, http.StatusNotFound, metav1.Status{TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}, Status: metav1.StatusFailure,
			Reason: metav1.StatusReasonNotFound, Code: http.StatusNotFound, Message: "not served here"})
	}
}

// writeSecretList writes a list of Secrets an item at a time: the stand-in holds one Secret's JSON at once, not the
// page's, which the heap tests would count with the reads they measure.
func writeSecretList(w http.ResponseWriter, list corev1.SecretList) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	cont, _ := json.Marshal(list.Continue)
	_, _ = fmt.Fprintf(w, `{"kind":"SecretList","apiVersion":"v1","metadata":{"continue":%s},"items":[`, cont)
	for i := range list.Items {
		if i > 0 {
			_, _ = io.WriteString(w, ",")
		}
		b, _ := json.Marshal(&list.Items[i])
		_, _ = w.Write(b)
	}
	_, _ = io.WriteString(w, "]}")
}

// listLocked answers a list of namespace ("" for every namespace) by the label selector, in namespace and name order, a
// page by limit and continue (the next index).
func (a *releaseAPI) listLocked(ask apiAsk, namespace string) interface{} {
	sel, err := labels.Parse(ask.selector)
	if err != nil {
		sel = labels.Nothing()
	}
	var names []string
	for name, sec := range a.secrets {
		if (namespace == "" || sec.Namespace == namespace) && sel.Matches(labels.Set(sec.Labels)) {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	start, _ := strconv.Atoi(ask.cont)
	n, _ := strconv.Atoi(ask.limit)
	if a.page > 0 && n > 0 && a.page < n {
		n = a.page
	}
	end := len(names)
	if n > 0 && start+n < end {
		end = start + n
	}
	start = min(start, end)
	next := ""
	if end < len(names) {
		next = strconv.Itoa(end)
	}
	if ask.metadata {
		out := metav1.PartialObjectMetadataList{TypeMeta: metav1.TypeMeta{Kind: "PartialObjectMetadataList", APIVersion: "meta.k8s.io/v1"}, ListMeta: metav1.ListMeta{Continue: next}}
		for _, name := range names[start:end] {
			out.Items = append(out.Items, metav1.PartialObjectMetadata{TypeMeta: metav1.TypeMeta{Kind: "PartialObjectMetadata", APIVersion: "meta.k8s.io/v1"}, ObjectMeta: a.secrets[name].ObjectMeta})
		}
		return out
	}
	out := corev1.SecretList{TypeMeta: metav1.TypeMeta{Kind: "SecretList", APIVersion: "v1"}, ListMeta: metav1.ListMeta{Continue: next}}
	for _, name := range names[start:end] {
		out.Items = append(out.Items, *a.secrets[name])
	}
	return out
}

// service reads the stand-in as the production path does: the Secrets driver over a REST config of its address.
func (a *releaseAPI) service() *Service {
	s := &Service{cache: cache.New("", 0, 0, "")}
	s.getterFactory = func(_ context.Context, namespace string) (genericclioptions.RESTClientGetter, error) {
		return &restConfigGetter{cfg: &rest.Config{Host: a.srv.URL, QPS: 1000, Burst: 1000}, namespace: namespace}, nil
	}
	return s
}

// sdkNewest is what action.Get answers for revision 0 on the same storage, the answer before Kubeast read it itself.
func sdkNewest(t *testing.T, s *Service, name string) (*release.Release, error) {
	t.Helper()
	cfg, err := s.actionConfig(context.Background(), apiNS)
	if err != nil {
		t.Fatal(err)
	}
	rel, err := action.NewGet(cfg).Run(name)
	return rel, translateSDKError(err)
}

func detailJSON(t *testing.T, rel *release.Release) string {
	t.Helper()
	b, err := json.Marshal(buildDetail(rel))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestReleaseDetailReadsOneRevision(t *testing.T) {
	a := newReleaseAPI(t)
	a.store(t, revisions("shop", 157)...)
	a.store(t, revisions("other", 3)...)
	s := a.service()
	ctx := context.Background()

	reads := map[string]func() (interface{}, error){
		"detail":    func() (interface{}, error) { return s.GetRelease(ctx, apiNS, "shop") },
		"manifest":  func() (interface{}, error) { return s.GetSection(ctx, apiNS, "shop", SectionManifest) },
		"values":    func() (interface{}, error) { return s.GetSection(ctx, apiNS, "shop", SectionValues) },
		"resources": func() (interface{}, error) { return s.GetResources(ctx, apiNS, "shop") },
		"images":    func() (interface{}, error) { return s.GetImages(ctx, apiNS, "shop") },
	}
	for what, read := range reads {
		a.reset()
		if _, err := read(); err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		meta, data, gets := a.lists(true), a.lists(false), a.gets()
		if len(meta) != 1 || meta[0].selector != "name=shop,owner=helm" || meta[0].limit != strconv.Itoa(releaseMetadataPage) {
			t.Errorf("%s: metadata lists %+v, want one of name=shop,owner=helm", what, meta)
		}
		if len(data) != 0 {
			t.Errorf("%s: %d lists with the data, want none", what, len(data))
		}
		if want := []string{"sh.helm.release.v1.shop.v157"}; !slices.Equal(gets, want) {
			t.Errorf("%s: read the Secrets %v, want %v", what, gets, want)
		}
	}

	got, err := s.GetRelease(ctx, apiNS, "shop")
	if err != nil {
		t.Fatal(err)
	}
	want, err := sdkNewest(t, s, "shop")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(got)
	if string(b) != detailJSON(t, want) || got.Revision != 157 || got.Status != "deployed" {
		t.Errorf("detail %s\nthe SDK's %s", b, detailJSON(t, want))
	}
}

func TestNewestRevisionIsTheHighestVersionLabel(t *testing.T) {
	cases := []struct {
		name   string
		make   func(t *testing.T, a *releaseAPI)
		want   int  // the revision answered, 0 for ErrNotFound
		viaSDK bool // the answer had to come from the SDK
		gets   []string
		pages  int // metadata-only lists, when more than one
	}{
		{name: "the highest number, not the last name", make: func(t *testing.T, a *releaseAPI) { a.store(t, revisions("shop", 12)...) },
			want: 12, gets: []string{"sh.helm.release.v1.shop.v12"}},
		{name: "a list the server answers in pages", make: func(t *testing.T, a *releaseAPI) {
			a.page = 5
			a.store(t, revisions("shop", 23)...)
		}, want: 23, gets: []string{"sh.helm.release.v1.shop.v23"}, pages: 5},
		{name: "stored out of order", make: func(t *testing.T, a *releaseAPI) {
			rels := revisions("shop", 40)
			rand.New(rand.NewSource(7)).Shuffle(len(rels), func(i, j int) { rels[i], rels[j] = rels[j], rels[i] })
			a.store(t, rels...)
		}, want: 40, gets: []string{"sh.helm.release.v1.shop.v40"}},
		{name: "uninstalled with its history kept", make: func(t *testing.T, a *releaseAPI) {
			rels := revisions("shop", 3)
			rels[2].Info.Status = release.StatusUninstalled
			a.store(t, rels...)
		}, want: 3, gets: []string{"sh.helm.release.v1.shop.v3"}},
		{name: "no Secret of the release", make: func(t *testing.T, a *releaseAPI) { a.store(t, revisions("other", 2)...) }, want: 0},
		{name: "a version label that is not a number", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 4)...)
			a.secret("sh.helm.release.v1.shop.v2").Labels["version"] = "two"
		}, want: 4, viaSDK: true},
		{name: "a version label edited to a revision with no Secret", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 3)...)
			a.secret("sh.helm.release.v1.shop.v1").Labels["version"] = "9"
		}, want: 3, viaSDK: true, gets: []string{"sh.helm.release.v1.shop.v9"}},
		{name: "the newest does not decode", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 5)...)
			a.secret("sh.helm.release.v1.shop.v5").Data["release"] = []byte("not a release")
		}, want: 4, viaSDK: true, gets: []string{"sh.helm.release.v1.shop.v5"}},
		{name: "the newest deleted after the list", make: func(t *testing.T, a *releaseAPI) {
			a.store(t, revisions("shop", 6)...)
			a.afterMetadataList = func(a *releaseAPI) {
				a.mu.Lock()
				defer a.mu.Unlock()
				delete(a.secrets, apiNS+"/sh.helm.release.v1.shop.v6")
			}
		}, want: 5, viaSDK: true, gets: []string{"sh.helm.release.v1.shop.v6"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newReleaseAPI(t)
			tc.make(t, a)
			s := a.service()
			got, err := s.GetRelease(context.Background(), apiNS, "shop")
			asked := a.asked()
			viaSDK := len(a.lists(false)) > 0
			gets, meta := a.gets(), a.lists(true)
			sdk, sdkErr := sdkNewest(t, s, "shop")

			if tc.want == 0 {
				if !errors.Is(err, ErrNotFound) || !errors.Is(sdkErr, ErrNotFound) {
					t.Fatalf("err %v, the SDK's %v, want ErrNotFound from both", err, sdkErr)
				}
			} else {
				if err != nil || sdkErr != nil {
					t.Fatalf("err %v, the SDK's %v", err, sdkErr)
				}
				if b, _ := json.Marshal(got); got.Revision != tc.want || string(b) != detailJSON(t, sdk) {
					t.Errorf("revision %d, want %d; detail %s, the SDK's %s", got.Revision, tc.want, b, detailJSON(t, sdk))
				}
			}
			if viaSDK != tc.viaSDK {
				t.Errorf("read through the SDK: %v, want %v (%+v)", viaSDK, tc.viaSDK, asked)
			}
			if !slices.Equal(gets, tc.gets) {
				t.Errorf("read the Secrets %v, want %v", gets, tc.gets)
			}
			if tc.pages > 0 && len(meta) != tc.pages {
				t.Errorf("%d metadata-only lists, want %d", len(meta), tc.pages)
			}
		})
	}
}

// A release whose revisions are each about half a MiB decoded: the newest is read with the memory one revision takes,
// however many it keeps. Helm's own read held every revision decoded at once.
func TestReleaseDetailMemoryDoesNotGrowWithRevisions(t *testing.T) {
	if testing.Short() {
		t.Skip("stores 157 revisions of a quarter MiB each")
	}
	peakAbove := func(n int) float64 {
		a := newReleaseAPI(t)
		a.store(t, bigRevisions("shop", n)...)
		s := a.service()
		ctx := context.Background()
		if _, err := s.GetRelease(ctx, apiNS, "shop"); err != nil { // the clients' first allocations are not per revision
			t.Fatal(err)
		}
		base := liveHeap()
		peak := peakLive(func() {
			for range 3 {
				if got, err := s.GetRelease(ctx, apiNS, "shop"); err != nil || got.Revision != n {
					t.Errorf("GetRelease: %v", err)
				}
			}
		})
		runtime.KeepAlive(a)
		return float64(peak-min(peak, base)) / (1 << 20)
	}
	few, many := peakAbove(10), peakAbove(157)
	t.Logf("peak live heap above the start: 10 revisions %.1f MiB, 157 revisions %.1f MiB", few, many)
	if many-few > 8 {
		t.Errorf("157 revisions took %.1f MiB more than 10 to read the newest, want under 8", many-few)
	}
}

// bigRevisions are revisions whose manifests carry a quarter MiB of letters that gzip does not shrink much.
func bigRevisions(name string, n int) []*release.Release {
	rng := rand.New(rand.NewSource(11))
	text := make([]byte, 256<<10)
	for i := range text {
		text[i] = 'a' + byte(rng.Intn(26))
	}
	rels := revisions(name, n)
	for _, r := range rels {
		r.Manifest += "# " + string(text) + "\n"
	}
	return rels
}

// markedLive is the heap the last collection marked live. HeapAlloc read after runtime.GC also counts what was
// allocated since, which with other test binaries on the CPUs held a page or two of garbage more.
func markedLive() uint64 {
	s := []metrics.Sample{{Name: "/gc/heap/live:bytes"}}
	metrics.Read(s)
	return s[0].Value.Uint64()
}

func liveHeap() uint64 {
	runtime.GC()
	runtime.GC()
	return markedLive()
}

// peakLive is the largest heap a collection marked live while fn runs, a collection forced every millisecond: what fn
// held at once.
func peakLive(fn func()) uint64 {
	var stop atomic.Bool
	var peak uint64
	done := make(chan struct{})
	go func() {
		defer close(done)
		for !stop.Load() {
			runtime.GC()
			peak = max(peak, markedLive())
			time.Sleep(time.Millisecond)
		}
	}()
	fn()
	stop.Store(true)
	<-done
	return peak
}
