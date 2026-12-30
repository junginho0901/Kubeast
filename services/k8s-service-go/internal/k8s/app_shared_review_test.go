package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// Whoever stood in line when a read waited a silent cluster out sends nothing more to it.
func TestAppSharedQueuedReadsAfterSilence(t *testing.T) {
	read := appReadShare
	appReadShare = newClusterShare("t silent", limits.NewSlots("t silent", 2))
	defer func() { appReadShare = read }()
	defer appReadsEnd(t)
	var grant []string
	for i := range 20 {
		grant = append(grant, fmt.Sprintf("ns-%02d", i))
	}
	a := &appShare{c: appCluster{items: appShareItems(grant...)}}
	s, b := a.service(t)
	p := b.apps.place("")
	p.mu.Lock()
	p.paged = true
	p.mu.Unlock()
	var sent atomic.Int64
	appCacheThrough(t, a, b, func(http.RoundTripper) http.RoundTripper {
		return newReadWait(appTransport(func(r *http.Request) (*http.Response, error) {
			sent.Add(1)
			<-r.Context().Done()
			return nil, r.Context().Err()
		}), "default", "", 200*time.Millisecond)
	})
	var wg sync.WaitGroup
	for _, in := range [][]string{grant[:10], grant[10:]} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.GetApplications(grantCaller("a@x", in...), nil, false); !errors.Is(err, ErrClusterNoAnswer) {
				t.Errorf("err = %v", err)
			}
		}()
	}
	wg.Wait()
	// the reads left behind end by themselves
	appReadsEnd(t)
	// two places, the kinds of one namespace each
	if n := sent.Load(); n > 16 {
		t.Errorf("%d requests sent", n)
	}
}

// The reviews are asked again after the wait for a place of pod rows.
func TestAppSharedPodsRightsTakenAwayBeforeTheRows(t *testing.T) {
	var revoked atomic.Bool
	a := &appShare{c: appCluster{items: appWithSets(appShareItems("shop"), "shop")},
		may: func(_, resource, _ string) bool { return resource != "deployments" || !revoked.Load() }}
	s, _ := a.service(t, appRunningPod("shop", "web-shop"))
	ctx := wideCaller("a@x")
	if _, _, err := s.appTableFor(ctx, "", false); err != nil {
		t.Fatal(err)
	}
	var gives []func()
	for range cap(podRowSlots) {
		give, err := takePodRowSlot(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		gives = append(gives, give)
	}
	release := sync.OnceFunc(func() {
		for _, give := range gives {
			give()
		}
	})
	defer release()
	done := make(chan []byte, 1)
	go func() {
		raw, err := s.GetPodPageJSON(ctx, PodPageQuery{Limit: 50, App: "shop/web"})
		if err != nil {
			t.Error(err)
		}
		done <- raw
	}()
	appWaiting(t, 1, []string{".takePodRowSlot"})
	revoked.Store(true)
	s.accessAnswers.clear()
	release()
	var page struct {
		Total int `json:"total"`
	}
	raw := <-done
	if err := json.Unmarshal(raw, &page); err != nil || page.Total != 0 {
		t.Errorf("%s %v", raw, err)
	}
}

// The reviews of a list's filter are asked again after an owner is read by name.
func TestAppSharedListRightsTakenAwayDuringAnOwnerRead(t *testing.T) {
	var revoked atomic.Bool
	a := &appShare{c: appCluster{items: appShareItems("shop")},
		may: func(_, resource, _ string) bool { return resource != "deployments" || !revoked.Load() }}
	s, _ := a.service(t)
	ctx := wideCaller("a@x")
	if _, _, err := s.appTableFor(ctx, "", false); err != nil {
		t.Fatal(err)
	}
	appSetItems(&a.c, "deployments", strings.ReplaceAll(appDeploymentJSON("shop", "late"), `"app.kubernetes.io/name":"web"`, `"app.kubernetes.io/name":"lateapp"`))
	appSetItems(&a.c, "replicasets", `{"metadata":{"namespace":"shop","name":"late-abc","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"late","controller":true}]}}`)
	var reads atomic.Int64
	a.answer = func(_ http.ResponseWriter, r *http.Request) bool {
		if strings.HasSuffix(r.URL.Path, "/deployments/late") && r.Header.Get(auth.HeaderImpersonateUser) == overviewCacheUser {
			reads.Add(1)
			revoked.Store(true)
			s.accessAnswers.clear()
		}
		return false
	}
	got, err := s.GetAppMembers(ctx, AppMembersQuery{Resource: "replicasets"})
	if err != nil {
		t.Fatal(err)
	}
	if out := answerJSON(t, got); reads.Load() != 1 || strings.Contains(out, "lateapp") {
		t.Errorf("read by name %d times: %s", reads.Load(), out)
	}
}

// Who waits for another's read is reviewed again like who started it.
func TestAppSharedWaiterRightsTakenAway(t *testing.T) {
	var revoked atomic.Bool
	a := &appShare{c: appCluster{items: appWithSets(appShareItems("shop"), "shop")},
		may: func(user, resource, _ string) bool {
			return resource != "deployments" || user != "b@x" || !revoked.Load()
		}}
	held, release := appHold(a, func(r *http.Request) bool { return strings.HasSuffix(r.URL.Path, "/deployments") })
	defer release()
	s, _ := a.service(t, appRunningPod("shop", "web-shop"))
	var wg sync.WaitGroup
	ask := func(user string, notRead int) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, err := s.podAppMembers(wideCaller(user), nil, false)
			if err != nil || got.NotRead != notRead {
				t.Errorf("%s: %+v %v", user, got, err)
			}
		}()
	}
	ask("a@x", 0)
	<-held
	ask("b@x", 1)
	appWaiting(t, 2, []string{".(*Service).appTableOf"}, ".(*Service).appTableAccess")
	revoked.Store(true)
	s.accessAnswers.clear()
	release()
	wg.Wait()
}

// The places of the views are given back though the folding panics.
func TestAppSharedPanicInTheCutLeavesNoPlace(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	s, _ := a.service(t)
	appCutSeen = func(delta int, _ *appView) {
		if delta > 0 {
			panic("cut")
		}
	}
	defer func() { appCutSeen = nil }()
	defer appReadsEnd(t)
	func() {
		defer func() {
			if recover() == nil {
				t.Error("no panic")
			}
		}()
		_, _ = s.GetApplications(wideCaller("a@x"), nil, false)
	}()
	if n := appViewShare.all.InUse(); n != 0 {
		t.Errorf("%d places left", n)
	}
}

// A Refresh pressed during the first read does not keep the others waiting for the second one.
func TestAppSharedRefreshDuringTheFirstRead(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	open := []chan struct{}{make(chan struct{}), make(chan struct{})}
	release := []func(){sync.OnceFunc(func() { close(open[0]) }), sync.OnceFunc(func() { close(open[1]) })}
	defer release[0]()
	defer release[1]()
	var reads atomic.Int64
	a.answer = func(_ http.ResponseWriter, r *http.Request) bool {
		if strings.HasSuffix(r.URL.Path, "/deployments") {
			if n := reads.Add(1); n <= 2 {
				<-open[n-1]
			}
		}
		return false
	}
	s, _ := a.service(t)
	ask := func(user string, refresh bool) chan error {
		done := make(chan error, 1)
		go func() {
			_, _, err := s.appTableFor(wideCaller(user), "", refresh)
			done <- err
		}()
		return done
	}
	first := ask("a@x", false)
	appUntil(t, "the first read", func() bool { return reads.Load() == 1 })
	pressed := ask("b@x", true)
	appUntil(t, "the refresh is noted", func() bool {
		s.appTables.mu.Lock()
		defer s.appTables.mu.Unlock()
		for _, slot := range s.appTables.slots {
			if len(slot.forced) == 1 {
				return true
			}
		}
		return false
	})
	release[0]()
	select {
	case err := <-first:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(5 * time.Second):
		t.Error("who did not press waited for the second read")
	}
	if len(pressed) != 0 {
		t.Error("who pressed did not wait")
	}
	release[1]()
	if err := <-pressed; err != nil {
		t.Error(err)
	}
}

// A Refresh that fails is told to who pressed it; another of the same table is answered.
func TestAppSharedFailedRefreshIsOnePersons(t *testing.T) {
	var broken atomic.Bool
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	a.answer = func(w http.ResponseWriter, r *http.Request) bool {
		if !broken.Load() || !strings.HasSuffix(r.URL.Path, "/deployments") {
			return false
		}
		writeStatus(w, http.StatusInternalServerError, "InternalError", "no")
		return true
	}
	s, _ := a.service(t)
	if _, _, err := s.appTableFor(wideCaller("a@x"), "", false); err != nil {
		t.Fatal(err)
	}
	broken.Store(true)
	for _, refresh := range []bool{true, false} {
		if _, _, err := s.appTableFor(wideCaller("a@x"), "", refresh); err == nil {
			t.Errorf("who pressed, refresh %v: no error", refresh)
		}
	}
	if _, _, err := s.appTableFor(wideCaller("b@x"), "", false); err != nil {
		t.Error("another:", err)
	}
}

// A read being answered goes on to its next page when another read finds the cluster silent.
func TestAppSharedAnsweredReadGoesOnAfterSilence(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	held, open := make(chan struct{}), make(chan struct{})
	release := sync.OnceFunc(func() { close(open) })
	defer release()
	// Deployments in three pages, the second one held: the third is asked for after the silence
	a.answer = func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/apis/apps/v1/deployments" {
			return false
		}
		next, items := "", ""
		switch r.URL.Query().Get("continue") {
		case "":
			next = "second"
		case "second":
			close(held)
			<-open
			next = "third"
		default:
			items = appDeploymentJSON("shop", "web-shop")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"apiVersion":"apps/v1","kind":"DeploymentList","metadata":{"continue":"` + next + `"},"items":[` + items + `]}`))
		return true
	}
	s, b := a.service(t)
	p := b.apps.place("")
	p.mu.Lock()
	p.paged = true
	p.mu.Unlock()
	done := make(chan error, 1)
	var out *ApplicationList
	go func() {
		var err error
		out, err = s.GetApplications(wideCaller("a@x"), nil, false)
		done <- err
	}()
	<-held
	b.apps.noteSilent(ErrClusterNoAnswer)
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	// every object here is of the application shop/web; only the third page has its Deployment
	var rows []ApplicationRow
	for _, row := range out.Applications {
		rows = append(rows, *row)
	}
	if len(rows) != 1 || rows[0].Key != "shop/web" || rows[0].Workloads["Deployment"] != 1 {
		t.Errorf("no Deployment of the third page: %+v", rows)
	}
}

// A 404 on a later page fails the kind: the first page alone is not the whole of it.
func TestAppSharedNotFoundOnALaterPageIsAFailure(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	a.answer = func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/apis/apps/v1/deployments" {
			return false
		}
		if r.URL.Query().Get("continue") != "" {
			writeStatus(w, http.StatusNotFound, "NotFound", "gone")
			return true
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"apiVersion":"apps/v1","kind":"DeploymentList","metadata":{"continue":"second"},"items":[` +
			appDeploymentJSON("shop", "web-shop") + `]}`))
		return true
	}
	s, _ := a.service(t)
	if out, err := s.GetApplications(wideCaller("a@x"), nil, false); err == nil {
		t.Errorf("answered with the first page: %d applications", len(out.Applications))
	}
}
