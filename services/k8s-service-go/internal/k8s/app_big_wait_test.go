package k8s

import (
	"context"
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// appBigPlace gives the big reads one place and takes it, until the function it returns.
func appBigPlace(t *testing.T) (release func()) {
	t.Helper()
	was := bigReadShare
	bigReadShare = newClusterShare("t big", limits.NewSlots("t big", 1))
	give, err := bigReadShare.all.Take(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	done := false
	release = func() {
		if !done {
			done = true
			give()
		}
	}
	t.Cleanup(func() {
		release()
		appReadsEnd(t)
		bigReadShare = was
	})
	return release
}

// appLimits sets how long a read may take and may wait, until the test ends.
func appLimits(t *testing.T, read, wait time.Duration) {
	t.Helper()
	wasRead, wasWait := appReadLimit, appWaitLimit
	appReadLimit, appWaitLimit = read, wait
	t.Cleanup(func() {
		appReadsEnd(t)
		appReadLimit, appWaitLimit = wasRead, wasWait
	})
}

var appInPlaceLine = []string{".(*pagedRead).nextPage", ".(*Slots).Take"}

// B5: a read that stood in line longer than it may take is still read, once.
func TestAppBigWaitIsNotTheReadsTime(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop"), paged: map[string]bool{"jobs": true}}}
	s, _ := a.service(t)
	appLimits(t, 2*time.Second, time.Minute)
	release := appBigPlace(t)
	done := make(chan error, 1)
	start := time.Now()
	go func() {
		_, err := s.GetApplications(wideCaller("a@x"), nil, false)
		done <- err
	}()
	appWaiting(t, 1, appInPlaceLine)
	appUntil(t, "the read's time has passed", func() bool { return time.Since(start) > appReadLimit+100*time.Millisecond })
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	jobs := 0
	for _, path := range a.lists(overviewCacheUser) {
		if path == "/apis/batch/v1/jobs" {
			jobs++
		}
	}
	// the first page that says there are more, then both pages
	if jobs != 3 {
		t.Errorf("the jobs were listed %d times", jobs)
	}
}

// B6: a read that waits its limit is given up as unavailable, keeps nothing and says nothing of the cluster.
func TestAppBigWaitedTooLong(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop"), paged: map[string]bool{"jobs": true}}}
	s, b := a.service(t)
	appLimits(t, 3*time.Second, 300*time.Millisecond)
	appOwnRoom(t)
	release := appBigPlace(t)
	held := appRoom.bytes.Load()
	calls := &ClusterCalls{id: "default", answered: func() {}}
	_, err := s.GetApplications(context.WithValue(wideCaller("a@x"), clusterCallsKey{}, calls), nil, false)
	if !apierrors.IsServiceUnavailable(err) || strings.Contains(err.Error(), "deadline") {
		t.Fatalf("err = %v", err)
	}
	appReadsEnd(t)
	p := b.apps.place("")
	p.mu.Lock()
	kept := p.kept
	p.mu.Unlock()
	if kept != nil || appRoom.bytes.Load() != held || calls.waitedOut.Load() {
		t.Errorf("kept %v, %d bytes, waited out %v", kept != nil, appRoom.bytes.Load()-held, calls.waitedOut.Load())
	}
	release()
	before := len(a.lists(overviewCacheUser))
	if _, err := s.GetApplications(wideCaller("a@x"), nil, false); err != nil {
		t.Fatal(err)
	}
	if len(a.lists(overviewCacheUser)) == before {
		t.Error("the next request read nothing")
	}
}

// B7: while the reads of the whole cluster stand in line, a person of one namespace is answered.
func TestAppBigWaitLeavesTheSmallReads(t *testing.T) {
	namespaces, a, pods := appSetsFixture()
	a.c.wideOnly, a.c.paged = true, map[string]bool{"jobs": true, "replicasets": true}
	a.may = func(user, resource, _ string) bool { return user != "a@x" || resource != "replicasets" }
	s, _ := a.service(t, pods...)
	was := appReadShare
	appReadShare = newClusterShare("t read", limits.NewSlots("t read", 2))
	t.Cleanup(func() {
		appReadsEnd(t)
		appReadShare = was
	})
	// keeps the bundle of the cluster and none of its ReplicaSets, which a@x may not list
	appShareRead(t, s, wideCaller("a@x"))
	appReadsEnd(t)
	release := appBigPlace(t)
	done := make(chan error, 2)
	go func() {
		_, err := s.GetApplicationObjects(wideCaller("b@x"), namespaces[0]+"/web", nil, false)
		done <- err
	}()
	appWaiting(t, 1, appInPlaceLine)
	go func() {
		_, err := s.GetApplications(wideCaller("c@x"), nil, true)
		done <- err
	}()
	appWaiting(t, 2, appInPlaceLine)
	small := make(chan error, 1)
	var mine *ApplicationList
	go func() {
		out, err := s.GetApplications(grantCaller("d@x", namespaces[20]), nil, false)
		mine = out
		small <- err
	}()
	select {
	case err := <-small:
		if err != nil {
			t.Error(err)
		} else if len(mine.KindsNotRead) != 0 {
			t.Errorf("not read: %+v", mine.KindsNotRead)
		}
		release()
	case <-time.After(5 * time.Second):
		t.Error("the person of one namespace waited for the large reads")
		release()
		<-small
	}
	for range 2 {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
}
