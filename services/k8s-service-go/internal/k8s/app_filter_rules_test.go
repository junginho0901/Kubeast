package k8s

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

type appClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *appClock) read() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *appClock) add(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func appEventually(t *testing.T, what string, done func() bool) {
	t.Helper()
	for range 300 {
		if done() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal(what)
}

func appSetItems(c *appCluster, resource string, items ...string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.items[resource] = append([]string{}, items...)
}

func appSetPod(name, kind, owner, created string) string {
	return `{"metadata":{"namespace":"shop","name":"` + name + `","creationTimestamp":"` + created +
		`","ownerReferences":[{"apiVersion":"apps/v1","kind":"` + kind + `","name":"` + owner + `","controller":true}]},"status":{"phase":"Running"}}`
}

// An owner that was not there when looked up and is made again is looked up again for the pods made since: they are
// never of no application. For the pods made before, it stays gone and is not looked up again.
func TestAppFilterGoneOwnerMadeAgain(t *testing.T) {
	c := &appCluster{items: map[string][]string{
		"statefulsets": {},
		"pods":         {appSetPod("db-0", "StatefulSet", "db", "2026-01-01T00:00:00Z")},
	}}
	s := appService(t, c)
	ctx := appAs("a")
	appEventually(t, "the pod of a gone owner is of no application", func() bool { return appPodsOf(t, s, ctx, appKeyNone).Total == 1 })
	looked := appAsked(c, "db")
	out, err := s.GetAppMembers(ctx, AppMembersQuery{Resource: "pods"})
	if err != nil || out.None != 1 || appAsked(c, "db") != looked {
		t.Fatalf("%+v %v, looked up %d then %d times", out, err, looked, appAsked(c, "db"))
	}
	appSetItems(c, "statefulsets", appJSON("shop", "db", ""))
	appSetItems(c, "pods", appSetPod("db-0", "StatefulSet", "db", time.Now().UTC().Format(time.RFC3339)))
	if got := appPodsOf(t, s, ctx, appKeyNone); got.Total != 0 {
		t.Fatalf("no application: %+v", got.Items)
	}
	appEventually(t, "the new pod is of its application", func() bool { return appPodsOf(t, s, ctx, "shop/web").Total == 1 })
}

// The same of a Deployment, whose ReplicaSet keeps its name: the answer held of the ReplicaSet does not stand for a pod
// made since the Deployment was found gone, and pods made before and since have answers of their own.
func TestAppFilterGoneDeploymentOfASet(t *testing.T) {
	s := appService(t, &appCluster{})
	table := newEmptyAppTable()
	table.answers[gitops.Owner{Group: "apps", Kind: "ReplicaSet", Namespace: "shop", Name: "web-abc"}] = appTableNone
	table.gone[gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: "shop", Name: "web"}] = time.Unix(1000, 0)
	apps := s.newPodApps(table, nil)
	k := appPodKey{namespace: "shop", group: "apps", kind: "ReplicaSet", owner: "web-abc", deployment: "web"}
	for _, c := range []struct {
		name string
		made int64
		want appAnswer
	}{{"old", 900, appNone}, {"new", 1100, appNotRead}, {"within the skew", 997, appNotRead}, {"unknown", 0, appNotRead}} {
		if got := apps.of(k, c.name, c.made).answer; got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// A claim made while the table was read, or within the clocks' difference before, may be a StatefulSet's the table does
// not know: neither it nor the volume that points to it is of no application.
func TestAppMembersClaimMadeDuringTheRead(t *testing.T) {
	clock := &appClock{now: time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)}
	claim := func(name, created string) string {
		return `{"metadata":{"namespace":"shop","name":"` + name + `","creationTimestamp":"` + created + `"}}`
	}
	var once sync.Once
	c := &appCluster{items: map[string][]string{
		"statefulsets": {},
		"persistentvolumeclaims": {claim("data-db-0", "2026-06-01T00:00:03Z"), claim("data-db-1", "2026-05-31T23:59:57Z"),
			claim("data-old-0", "2026-01-01T00:00:00Z")},
		"persistentvolumes": {`{"metadata":{"name":"pv-1"},"spec":{"claimRef":{"namespace":"shop","name":"data-db-0"}}}`},
	}}
	c.hold = func(path string) {
		if strings.HasSuffix(path, "/statefulsets") {
			once.Do(func() { clock.add(30 * time.Second) })
		}
	}
	s := appService(t, c)
	s.appTables.clock = clock.read
	claims, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "persistentvolumeclaims"})
	if err != nil || claims.NotRead != 2 || claims.None != 1 {
		t.Fatalf("claims %+v %v", claims, err)
	}
	volumes, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "persistentvolumes"})
	if err != nil || volumes.NotRead != 1 || volumes.None != 0 {
		t.Fatalf("volumes %+v %v", volumes, err)
	}
	// once the table is read again it knows the set, and the claims and the volume are of its application
	appSetItems(c, "statefulsets", appJSON("shop", "db", `,"spec":{"volumeClaimTemplates":[{"metadata":{"name":"data"}}]}`))
	clock.add(2 * time.Minute)
	appEventually(t, "the claims are of their set's application", func() bool {
		claims, err = s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "persistentvolumeclaims"})
		return err == nil && claims.NotRead == 0 && len(claims.Apps) == 1 && claims.Apps[0].Count == 2
	})
	volumes, err = s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "persistentvolumes"})
	if err != nil || len(volumes.Apps) != 1 || volumes.Apps[0].Key != "shop/web" {
		t.Fatalf("volumes %+v %v", volumes, err)
	}
}

// A StatefulSet deleted and made again after the table's read: its claims, older than the table, and their volumes are
// not of no application. They are read as not known until the table is read again.
func TestAppMembersClaimOfASetMadeAgain(t *testing.T) {
	clock := &appClock{now: time.Now()}
	c := &appCluster{items: map[string][]string{
		"statefulsets":           {},
		"persistentvolumeclaims": {appOldClaim("data-db-0")},
		"persistentvolumes":      {`{"metadata":{"name":"pv-1"},"spec":{"claimRef":{"namespace":"shop","name":"data-db-0"}}}`},
	}}
	s := appService(t, c)
	s.appTables.clock = clock.read
	ask := func(resource string) *AppMembers {
		out, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: resource})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := ask("persistentvolumeclaims"); got.None != 1 {
		t.Fatalf("%+v", got)
	}
	appSetItems(c, "statefulsets", appJSON("shop", "db", `,"spec":{"volumeClaimTemplates":[{"metadata":{"name":"data"}}]}`))
	clock.add(2 * time.Minute)
	if got := ask("persistentvolumes"); got.NotRead != 1 || got.None != 0 {
		t.Fatalf("volumes %+v", got)
	}
	for _, resource := range []string{"persistentvolumeclaims", "persistentvolumes"} {
		appEventually(t, "of the set's application: "+resource, func() bool {
			got := ask(resource)
			return got.NotRead == 0 && len(got.Apps) == 1 && got.Apps[0].Key == "shop/web"
		})
	}
}

func appOldClaim(name string) string {
	return `{"metadata":{"namespace":"shop","name":"` + name + `","creationTimestamp":"2026-01-01T00:00:00Z"}}`
}

// The StatefulSets are read again only for a claim of no application that is named like one of theirs, once a minute:
// with none of its set it stays of no application.
func TestAppMembersClaimOfNoSet(t *testing.T) {
	clock := &appClock{now: time.Now()}
	c := &appCluster{items: map[string][]string{
		"statefulsets":           {appJSON("shop", "db", "")},
		"persistentvolumeclaims": {appOldClaim("uploads")},
	}}
	s := appService(t, c)
	s.appTables.clock = clock.read
	ask := func(none, lists int) {
		t.Helper()
		got, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "persistentvolumeclaims"})
		if err != nil || got.None != none || got.NotRead != 0 {
			t.Fatalf("%+v %v", got, err)
		}
		if n := appAsked(c, "statefulsets"); n != lists {
			t.Errorf("statefulsets listed %d times, want %d", n, lists)
		}
	}
	// no claim is named like a set's: no table either
	ask(1, 0)
	appSetItems(c, "persistentvolumeclaims", appOldClaim("uploads"), appOldClaim("data-old-0"))
	ask(2, 2) // the table and the check
	ask(2, 2)
	clock.add(2 * time.Minute)
	ask(2, 3)
}

// Refused the StatefulSets, the claim keeps the table's answer, and is not asked again within the minute.
func TestAppMembersClaimSetsRefused(t *testing.T) {
	var refuse atomic.Bool
	c := &appCluster{items: map[string][]string{"statefulsets": {}, "persistentvolumeclaims": {appOldClaim("data-db-0")}}}
	c.deny = func(path string) bool { return refuse.Load() && strings.HasSuffix(path, "/statefulsets") }
	s := appService(t, c)
	if _, _, err := s.appTableFor(appAs("a"), "", false); err != nil {
		t.Fatal(err)
	}
	refuse.Store(true)
	for range 2 {
		got, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "persistentvolumeclaims"})
		if err != nil || got.None != 1 || got.NotRead != 0 {
			t.Fatalf("%+v %v", got, err)
		}
	}
	if n := appAsked(c, "statefulsets"); n != 2 {
		t.Errorf("statefulsets listed %d times", n)
	}
}

// A check that fails leaves only the claims it was for, and their volumes, not known: the rest of the answer stands,
// the table is not read again for it, and it is tried again after a minute.
func TestAppMembersClaimSetsFailed(t *testing.T) {
	clock := &appClock{now: time.Now()}
	c := &appCluster{items: map[string][]string{
		"statefulsets":           {},
		"persistentvolumeclaims": {appOldClaim("data-db-0"), appJSON("shop", "uploads", "")},
		"persistentvolumes":      {`{"metadata":{"name":"pv-1"},"spec":{"claimRef":{"namespace":"shop","name":"data-db-0"}}}`},
	}}
	s := appService(t, c)
	s.appTables.clock = clock.read
	if _, _, err := s.appTableFor(appAs("a"), "", false); err != nil {
		t.Fatal(err)
	}
	broken := func(yes bool) {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.broken = map[string]bool{"statefulsets": yes}
	}
	ask := func(resource string) *AppMembers {
		t.Helper()
		out, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: resource})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	broken(true)
	if got := ask("persistentvolumeclaims"); got.NotRead != 1 || got.None != 0 || len(got.Apps) != 1 {
		t.Fatalf("claims %+v", got)
	}
	if got := ask("persistentvolumes"); got.NotRead != 1 || got.None != 0 {
		t.Fatalf("volumes %+v", got)
	}
	if n := appAsked(c, "statefulsets"); n != 2 {
		t.Errorf("statefulsets listed %d times", n)
	}
	broken(false)
	clock.add(2 * time.Minute)
	if got := ask("persistentvolumeclaims"); got.NotRead != 0 || got.None != 1 {
		t.Fatalf("claims %+v", got)
	}
	if n := appAsked(c, "statefulsets"); n != 3 {
		t.Errorf("statefulsets listed %d times", n)
	}
}

// While the read a refresh asked for is under way the table held does not answer.
func TestAppFilterSlowRefresh(t *testing.T) {
	var slow atomic.Bool
	open := make(chan struct{})
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}}}
	c.hold = func(path string) {
		if strings.HasSuffix(path, "/deployments") && slow.Load() {
			<-open
		}
	}
	s := appService(t, c)
	first, _, err := s.appTableFor(appAs("a"), "", false)
	if err != nil {
		t.Fatal(err)
	}
	slow.Store(true)
	s.appTables.wait = 20 * time.Millisecond
	for _, refresh := range []bool{true, false} {
		if _, _, err := s.appTableFor(appAs("a"), "", refresh); !errors.Is(err, ErrAppsReading) {
			t.Errorf("refresh %v: err %v", refresh, err)
		}
	}
	s.appTables.wait = 5 * time.Second
	close(open)
	if got, _, err := s.appTableFor(appAs("a"), "", false); err != nil || got.id == first.id {
		t.Fatalf("%v %v", got, err)
	}
}

// A refresh whose read failed answers that failure for appTableRetry, not the table held. A read begun by the table's
// age that fails leaves the table answering.
func TestAppFilterFailedRefresh(t *testing.T) {
	clock := &appClock{now: time.Now()}
	var slow atomic.Bool
	open := make(chan struct{})
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}}}
	c.hold = func(path string) {
		if strings.HasSuffix(path, "/deployments") && slow.Load() {
			<-open
		}
	}
	s := appService(t, c)
	s.appTables.clock = clock.read
	ctx := appAs("a")
	first, key, err := s.appTableFor(ctx, "", false)
	if err != nil {
		t.Fatal(err)
	}
	broken := func(yes bool) {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.broken = map[string]bool{"deployments": yes}
	}
	over := func() bool {
		s.appTables.mu.Lock()
		defer s.appTables.mu.Unlock()
		return s.appTables.slots[key].reading == nil
	}
	broken(true)
	slow.Store(true)
	s.appTables.wait = 20 * time.Millisecond
	if _, _, err := s.appTableFor(ctx, "", true); !errors.Is(err, ErrAppsReading) {
		t.Fatalf("err %v", err)
	}
	close(open)
	appEventually(t, "the refresh ends", over)
	if got, _, err := s.appTableFor(ctx, "", false); err == nil {
		t.Fatalf("table %d answers after the refresh failed", got.id)
	}
	// past the pause the table answers again, and the read its age begins fails without taking it away
	clock.add(11 * time.Minute)
	for range 2 {
		if got, _, err := s.appTableFor(ctx, "", false); err != nil || got.id != first.id {
			t.Fatalf("%v %v", got, err)
		}
		appEventually(t, "the read ends", over)
	}
}

// The pause after a failed read is counted from its end.
func TestAppFilterSlowFailure(t *testing.T) {
	clock := &appClock{now: time.Now()}
	c := &appCluster{broken: map[string]bool{"deployments": true}}
	c.hold = func(path string) {
		if strings.HasSuffix(path, "/deployments") {
			clock.add(time.Minute)
		}
	}
	s := appService(t, c)
	s.appTables.clock = clock.read
	for range 2 {
		if _, _, err := s.appTableFor(appAs("a"), "", false); err == nil {
			t.Fatal("no error")
		}
	}
	if n := appAsked(c, "deployments"); n != 1 {
		t.Errorf("read %d times", n)
	}
}

// A change of roles that is not acted on yet defers the answer and drops no table; a drop that names the person does,
// and the next question reads at once.
func TestAppFilterUnsettledRoles(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}}}
	s := appService(t, c)
	ctx := appAs("a")
	first, _, err := s.appTableFor(ctx, "", false)
	if err != nil {
		t.Fatal(err)
	}
	g := &grantWatch{}
	s.defaultBundle.Load().grants = g
	g.unapplied.Add(1)
	if _, _, err := s.appTableFor(ctx, "", false); !errors.Is(err, ErrAppsReading) {
		t.Errorf("err %v", err)
	}
	if got, _ := s.peekAppTable(ctx, ""); got != nil {
		t.Error("the table answers")
	}
	g.unapplied.Add(-1)
	if got, _, err := s.appTableFor(ctx, "", false); err != nil || got.id != first.id || appAsked(c, "deployments") != 1 {
		t.Fatalf("%v %v, read %d times", got, err, appAsked(c, "deployments"))
	}
	// as the watch records it, so that a table read after the drop is newer than it
	s.accessAnswers.mu.Lock()
	s.accessAnswers.record(clusterKey(ctx, s.defaultBundle.Load()), dropRec{kind: dropSync})
	s.accessAnswers.mu.Unlock()
	if got, _, err := s.appTableFor(ctx, "", false); err != nil || got.id == first.id || appAsked(c, "deployments") != 2 {
		t.Fatalf("%v %v, read %d times", got, err, appAsked(c, "deployments"))
	}
}

// What a table put in place has learnt is no longer waiting to be read.
func TestAppTablesReplaceForgetsWhatWasLearnt(t *testing.T) {
	owner := func(name string) gitops.Owner {
		return gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: "shop", Name: name}
	}
	a := &appTables{}
	old := newEmptyAppTable()
	slot := a.slot("k")
	slot.table, slot.pending = old, map[gitops.Owner]bool{owner("found"): true, owner("gone"): true, owner("other"): true}
	next := old.clone()
	next.answers[owner("found")] = appTableNone
	next.gone[owner("gone")] = time.Now()
	a.replace("k", old, next)
	if len(slot.pending) != 1 || !slot.pending[owner("other")] {
		t.Errorf("pending %v", slot.pending)
	}
}

// A kind of a group whose discovery failed is a failure, not a kind with no objects.
func TestAppMembersOfAGroupNotDiscovered(t *testing.T) {
	s := appService(t, &appCluster{})
	s.apiResourcesFailed = map[cluster.ID][]string{"default": {"gateway.networking.k8s.io"}}
	if out, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "gateways"}); !apierrors.IsServiceUnavailable(err) {
		t.Errorf("%+v %v", out, err)
	}
}

// The kinds are the list screens the filter is on, by name.
func TestAppMemberKinds(t *testing.T) {
	want := strings.Fields(`
		pods deployments statefulsets daemonsets replicasets jobs cronjobs horizontalpodautoscalers verticalpodautoscalers poddisruptionbudgets
		services endpoints endpointslices ingresses networkpolicies ingressclasses
		gateways httproutes grpcroutes referencegrants backendtlspolicies gatewayclasses
		persistentvolumeclaims persistentvolumes storageclasses
		configmaps secrets
		serviceaccounts roles rolebindings clusterroles clusterrolebindings
		resourceclaims resourceclaimtemplates
		resourcequotas limitranges leases priorityclasses runtimeclasses mutatingwebhookconfigurations validatingwebhookconfigurations
		validatingadmissionpolicies mutatingadmissionpolicies customresourcedefinitions`)
	slices.Sort(want)
	if got := slices.Sorted(maps.Keys(appMemberKinds)); !slices.Equal(got, want) {
		t.Errorf("kinds %v, want %v", got, want)
	}
}

// A cluster that does not serve a kind has none of it; where its group could not be discovered that is not known.
func TestAppMembersOfAKindNotServed(t *testing.T) {
	q := AppMembersQuery{Resource: "mutatingadmissionpolicies"}
	s := appService(t, &appCluster{})
	out, err := s.GetAppMembers(appAs("a"), q)
	if err != nil || out.Rows == nil || len(*out.Rows) != 0 || out.None != 0 || out.NotRead != 0 {
		t.Fatalf("%+v %v", out, err)
	}
	s.apiResourcesFailed = map[cluster.ID][]string{"default": {"admissionregistration.k8s.io"}}
	if out, err := s.GetAppMembers(appAs("a"), q); !apierrors.IsServiceUnavailable(err) {
		t.Errorf("%+v %v", out, err)
	}
}

// A table that found no room is not read again while there is none.
func TestAppFilterNoRoomReadsOnce(t *testing.T) {
	clock := &appClock{now: time.Now()}
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}}}
	s := appService(t, c)
	s.appTables.clock, s.appTables.max = clock.read, 2
	if _, _, err := s.appTableFor(appAs("a"), "", false); err != nil {
		t.Fatal(err)
	}
	appSetItems(c, "deployments", appDeploymentJSON("shop", "web"), appDeploymentJSON("shop", "api"))
	if _, _, err := s.appTableFor(limitedTo([]string{"shop"}), "", false); !errors.Is(err, ErrAppsBusy) {
		t.Fatalf("err %v", err)
	}
	clock.add(61 * time.Second)
	if _, _, err := s.appTableFor(appAs("a"), "", false); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.appTableFor(limitedTo([]string{"shop"}), "", false); !errors.Is(err, ErrAppsBusy) {
		t.Fatalf("err %v", err)
	}
	if n := appAsked(c, "deployments"); n != 2 {
		t.Errorf("read %d times", n)
	}
}

// Only the chosen namespaces are counted, as the list shows them.
func TestAppMembersOfChosenNamespaces(t *testing.T) {
	c := &appCluster{items: map[string][]string{"configmaps": {appJSON("shop", "a", ""), appJSON("pay", "b", ""), appJSON("ops", "c", "")}}}
	s := appService(t, c)
	out, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "configmaps", Namespaces: []string{"shop", "pay"}})
	if err != nil {
		t.Fatal(err)
	}
	if rows := *out.Rows; len(rows) != 2 || rows["ops"] != nil {
		t.Errorf("%+v", rows)
	}
	many := make([]string, MaxPodNamespaces+1)
	for i := range many {
		many[i] = fmt.Sprintf("ns-%d", i)
	}
	var input inputError
	if _, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "configmaps", Namespaces: many}); !errors.As(err, &input) {
		t.Errorf("err %v", err)
	}
	_, err = s.GetAppMembers(grantCaller("a", "shop"), AppMembersQuery{Resource: "configmaps", Namespaces: []string{"shop", "pay"}})
	if !apierrors.IsForbidden(err) {
		t.Errorf("err %v", err)
	}
}

// Sixty Deployments made after the table: none of their pods is of no application, fifty are read by name, the table is
// read again once for the rest, and no name is read twice.
func TestAppFilterManyOwnersMadeAfterTheTable(t *testing.T) {
	clock := &appClock{now: time.Now()}
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}}}
	s := appService(t, c)
	s.appTables.clock = clock.read
	ctx := appAs("a")
	appPodsOf(t, s, ctx, "shop/web")
	clock.add(2 * time.Minute)
	deployments, pods := []string{appDeploymentJSON("shop", "web")}, []string{}
	for i := range 60 {
		name := fmt.Sprintf("late%02d", i)
		deployments = append(deployments, appDeploymentJSON("shop", name))
		pods = append(pods, strings.ReplaceAll(appLatePod, "late-abc", name+"-abc"))
	}
	appSetItems(c, "deployments", deployments...)
	appSetItems(c, "pods", pods...)
	if got := appPodsOf(t, s, ctx, appKeyNone); got.Total != 0 {
		t.Fatalf("no application: %d", got.Total)
	}
	appEventually(t, "every pod is of its application", func() bool { return appPodsOf(t, s, ctx, "shop/web").Total == 60 })
	// the reread may still be on its way when the names read first have filled the answer
	appEventually(t, "the table is read again", func() bool { return appAsked(c, "deployments") == 2 })
	for i := range 60 {
		if n := appAsked(c, fmt.Sprintf("late%02d", i)); n > 1 {
			t.Errorf("late%02d read %d times", i, n)
		}
	}
}

// A claim, its volume and an autoscaler are of the application the Resource Graph puts them in.
func TestAppMembersAreTheGraphs(t *testing.T) {
	c := &appCluster{items: map[string][]string{
		"statefulsets": {appJSON("shop", "db", `,"spec":{"volumeClaimTemplates":[{"metadata":{"name":"data"}}]}`)},
		"persistentvolumeclaims": {`{"metadata":{"namespace":"shop","name":"data-db-0","creationTimestamp":"2026-01-01T00:00:00Z"},` +
			`"spec":{"volumeName":"pv-1"},"status":{"phase":"Bound"}}`},
		"persistentvolumes": {`{"metadata":{"name":"pv-1"},"spec":{"claimRef":{"namespace":"shop","name":"data-db-0"}},"status":{"phase":"Bound"}}`},
		"horizontalpodautoscalers": {`{"metadata":{"namespace":"shop","name":"h"},"spec":{"maxReplicas":2,` +
			`"scaleTargetRef":{"apiVersion":"apps/v1","kind":"StatefulSet","name":"db"}}}`},
	}}
	s := appService(t, c)
	graph, err := s.GetResourceGraph(context.Background(), []string{"shop"}, ResourceGraphOptions{GroupBy: "app"})
	if err != nil {
		t.Fatal(err)
	}
	of := map[string]interface{}{}
	for _, node := range graph["nodes"].([]map[string]interface{}) {
		of[fmt.Sprint(node["kind"])] = node["groupKey"]
	}
	for resource, kind := range map[string]string{"persistentvolumeclaims": "PersistentVolumeClaim",
		"persistentvolumes": "PersistentVolume", "horizontalpodautoscalers": "HorizontalPodAutoscaler"} {
		out, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: resource})
		if err != nil {
			t.Fatal(err)
		}
		if len(out.Apps) != 1 || out.Apps[0].Key != of[kind] {
			t.Errorf("%s: %+v, the graph's %v", resource, out.Apps, of[kind])
		}
	}
}
