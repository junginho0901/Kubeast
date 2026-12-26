package handler

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func drainTestPod(name string) corev1.Pod {
	return corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "app", UID: types.UID("uid-" + name)}}
}

// evictionReactor answers the Eviction subresource: 429 for the first `reject`
// calls, then success (and the pod disappears, as the API server would do).
func evictionReactor(cs *fake.Clientset, reject int) *int {
	calls := 0
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() != "eviction" {
			return false, nil, nil
		}
		calls++
		if calls <= reject {
			return true, nil, apierrors.NewTooManyRequests("Cannot evict pod as it would violate the pod's disruption budget.", 5)
		}
		name := action.(k8stesting.CreateAction).GetObject().(metav1.Object).GetName()
		_ = cs.Tracker().Delete(corev1.SchemeGroupVersion.WithResource("pods"), action.GetNamespace(), name)
		return true, nil, nil
	})
	return &calls
}

func TestEvictAll_RetriesPDBThenSucceeds(t *testing.T) {
	evictRetryInterval = time.Millisecond
	pod := drainTestPod("web-1")
	cs := fake.NewSimpleClientset(&pod)
	calls := evictionReactor(cs, 2)

	blocked := evictAll(context.Background(), cs, []corev1.Pod{pod}, nil)
	if len(blocked) != 0 {
		t.Fatalf("expected eviction to succeed after PDB retries, got %v", blocked)
	}
	if *calls != 3 {
		t.Fatalf("expected 3 eviction attempts (2 rejected + 1 ok), got %d", *calls)
	}
	if err := waitForPodsGone(context.Background(), cs, []corev1.Pod{pod}, nil); err != nil {
		t.Fatalf("pod should be gone: %v", err)
	}
}

func TestEvictAll_PDBBlockedIsReportedNeverForceDeleted(t *testing.T) {
	evictRetryInterval = time.Millisecond
	pod := drainTestPod("db-0")
	cs := fake.NewSimpleClientset(&pod)
	evictionReactor(cs, 1<<30)

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	blocked := evictAll(ctx, cs, []corev1.Pod{pod}, nil)
	if len(blocked) != 1 || !strings.Contains(blocked[0], "PodDisruptionBudget") {
		t.Fatalf("expected the PDB-blocked pod to be reported, got %v", blocked)
	}
	for _, a := range cs.Actions() {
		if a.GetVerb() == "delete" {
			t.Fatalf("drain must never force-delete a pod, saw %v", a)
		}
	}
	if _, err := cs.CoreV1().Pods("app").Get(context.Background(), "db-0", metav1.GetOptions{}); err != nil {
		t.Fatalf("pod must still exist: %v", err)
	}
}

func TestEvictAll_BlockedPodDoesNotStarveTheOthers(t *testing.T) {
	evictRetryInterval = time.Millisecond
	held := drainTestPod("db-0")  // PDB holds it forever
	free := drainTestPod("web-1") // evictable
	cs := fake.NewSimpleClientset(&held, &free)
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() != "eviction" {
			return false, nil, nil
		}
		name := action.(k8stesting.CreateAction).GetObject().(metav1.Object).GetName()
		if name == "db-0" {
			return true, nil, apierrors.NewTooManyRequests("pdb", 5)
		}
		_ = cs.Tracker().Delete(corev1.SchemeGroupVersion.WithResource("pods"), action.GetNamespace(), name)
		return true, nil, nil
	})
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	blocked := evictAll(ctx, cs, []corev1.Pod{held, free}, nil)
	if len(blocked) != 1 || !strings.HasPrefix(blocked[0], "app/db-0") {
		t.Fatalf("only the PDB-held pod must be reported, got %v", blocked)
	}
	if _, err := cs.CoreV1().Pods("app").Get(context.Background(), "web-1", metav1.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatalf("the free pod must have been evicted while db-0 was retrying, err=%v", err)
	}
}

func TestEvictAll_OtherErrorsAreReportedWithoutRetry(t *testing.T) {
	evictRetryInterval = time.Millisecond
	pod := drainTestPod("job-1")
	cs := fake.NewSimpleClientset(&pod)
	calls := 0
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() != "eviction" {
			return false, nil, nil
		}
		calls++
		return true, nil, apierrors.NewForbidden(corev1.Resource("pods"), "job-1", nil)
	})
	blocked := evictAll(context.Background(), cs, []corev1.Pod{pod}, nil)
	if len(blocked) != 1 || calls != 1 {
		t.Fatalf("forbidden must be reported after one attempt, got blocked=%v calls=%d", blocked, calls)
	}
}

// While the drain is held (ready waits) no eviction is made; when ready lets it go the pod is evicted,
// and when ready ends with an error the pod is reported with it, never evicted.
func TestEvictAll_WaitsForReadyBeforeEachEviction(t *testing.T) {
	evictRetryInterval = time.Millisecond
	pod := drainTestPod("web-1")
	cs := fake.NewSimpleClientset(&pod)
	calls := evictionReactor(cs, 0)
	release := make(chan struct{})
	waited := make(chan struct{})
	ready := func(ctx context.Context) error {
		close(waited)
		<-release
		return nil
	}
	done := make(chan []string, 1)
	go func() { done <- evictAll(context.Background(), cs, []corev1.Pod{pod}, ready) }()
	<-waited
	time.Sleep(50 * time.Millisecond)
	select {
	case <-done:
		t.Fatal("evictAll returned while ready held it")
	default:
	}
	if evictions(cs) != 0 {
		t.Fatal("a pod was evicted while ready held the drain")
	}
	close(release)
	if blocked := <-done; len(blocked) != 0 || *calls != 1 {
		t.Fatalf("after ready let it go: blocked %v, %d eviction calls", blocked, *calls)
	}

	held := drainTestPod("web-2")
	cs = fake.NewSimpleClientset(&held)
	evictionReactor(cs, 0)
	stopped := func(context.Context) error {
		return errors.New("held while this server could not save its drain heartbeat")
	}
	if blocked := evictAll(context.Background(), cs, []corev1.Pod{held}, stopped); len(blocked) != 1 || !strings.Contains(blocked[0], "held while") {
		t.Fatalf("a drain that ended while held: %v", blocked)
	}
	if evictions(cs) != 0 {
		t.Fatal("a pod was evicted after ready ended with an error")
	}
}

func evictions(cs *fake.Clientset) int {
	n := 0
	for _, a := range cs.Actions() {
		if a.GetVerb() == "create" && a.GetSubresource() == "eviction" {
			n++
		}
	}
	return n
}

// A read of an evicted pod that fails says nothing of it: the wait asks again and, at the deadline, says it does not
// know. Only no pod of the name, or one of another UID, is gone.
func TestWaitForPodsGone_AFailedReadIsNotAGonePod(t *testing.T) {
	was := podsGoneInterval
	podsGoneInterval = time.Millisecond
	defer func() { podsGoneInterval = was }()
	pod := drainTestPod("db-0")
	failing := func(times int) *fake.Clientset {
		cs := fake.NewSimpleClientset(&pod)
		cs.PrependReactor("get", "pods", func(k8stesting.Action) (bool, runtime.Object, error) {
			if times--; times >= 0 {
				return true, nil, apierrors.NewServiceUnavailable("the API server is restarting")
			}
			return false, nil, nil
		})
		return cs
	}
	wait := func(cs *fake.Clientset) error {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		defer cancel()
		return waitForPodsGone(ctx, cs, []corev1.Pod{pod}, nil)
	}
	if err := wait(failing(1 << 30)); err == nil || !strings.Contains(err.Error(), "1 pods that could not be read") || !strings.Contains(err.Error(), "restarting") {
		t.Fatalf("every read failing: %v", err)
	}
	if err := wait(failing(1)); err == nil || err.Error() != "timed out waiting for 1 pods to terminate" {
		t.Fatalf("one read failing, the pod still there: %v", err)
	}
	replaced := drainTestPod("db-0")
	replaced.UID = "uid-the-new-one"
	if err := wait(fake.NewSimpleClientset(&replaced)); err != nil {
		t.Fatalf("a new pod of the same name: %v", err)
	}
	if err := wait(fake.NewSimpleClientset()); err != nil {
		t.Fatalf("no pod of the name: %v", err)
	}
}

// The pod can go and another of its name come (a StatefulSet's) before an eviction of it is answered. The eviction
// names the UID, so the API server answers 409 and the drain takes the pod it was for as gone.
func TestEvictAll_APodReplacedBeforeItsEvictionIsNotEvicted(t *testing.T) {
	evictRetryInterval = time.Millisecond
	pod := drainTestPod("db-0")
	replaced := drainTestPod("db-0")
	replaced.UID = "uid-the-new-one"
	cs := fake.NewSimpleClientset(&pod)
	pods := corev1.SchemeGroupVersion.WithResource("pods")
	calls := 0
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() != "eviction" {
			return false, nil, nil
		}
		if calls++; calls == 1 {
			if err := cs.Tracker().Update(pods, replaced.DeepCopy(), "app"); err != nil {
				t.Error(err)
			}
		}
		opts := action.(k8stesting.CreateAction).GetObject().(*policyv1.Eviction).DeleteOptions
		if opts != nil && opts.Preconditions != nil && opts.Preconditions.UID != nil && *opts.Preconditions.UID != replaced.UID {
			return true, nil, apierrors.NewConflict(corev1.Resource("pods"), "db-0", errors.New("the UID in the precondition does not match the UID in record"))
		}
		_ = cs.Tracker().Delete(pods, "app", "db-0")
		return true, nil, nil
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if blocked := evictAll(ctx, cs, []corev1.Pod{pod}, nil); len(blocked) != 0 {
		t.Fatalf("the pod is gone: %v", blocked)
	}
	now, err := cs.CoreV1().Pods("app").Get(ctx, "db-0", metav1.GetOptions{})
	if err != nil || now.UID != replaced.UID {
		t.Fatalf("the new pod must not be evicted: %v", err)
	}
	if err := waitForPodsGone(ctx, cs, []corev1.Pod{pod}, nil); err != nil {
		t.Fatalf("pod should count as gone: %v", err)
	}
}

// A 409 while the pod is still there, or while it cannot be read, is reported as before.
func TestEvictAll_AConflictOfAPodStillThereIsReported(t *testing.T) {
	for _, unread := range []bool{false, true} {
		pod := drainTestPod("db-0")
		cs := fake.NewSimpleClientset(&pod)
		cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
			return action.GetSubresource() == "eviction", nil, apierrors.NewConflict(corev1.Resource("pods"), "db-0", errors.New("try again"))
		})
		if unread {
			cs.PrependReactor("get", "pods", func(k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, apierrors.NewServiceUnavailable("the API server is restarting")
			})
		}
		if blocked := evictAll(context.Background(), cs, []corev1.Pod{pod}, nil); len(blocked) != 1 || evictions(cs) != 1 {
			t.Fatalf("unread %v: blocked %v, %d eviction calls", unread, blocked, evictions(cs))
		}
	}
}

// After a 429 the pod is read before it is asked for again: a pod that was replaced or removed while the budget held it
// is gone, whatever the API server would answer the next eviction (429 for a replacement that is not Ready). A read
// that fails says nothing of it.
func TestEvictAll_APodIsReadBeforeItIsAskedForAgain(t *testing.T) {
	evictRetryInterval = time.Millisecond
	pods := corev1.SchemeGroupVersion.WithResource("pods")
	for _, c := range []struct {
		name      string
		change    string // what happens to the pod with the first 429: "replaced", "removed" or "" (it stays)
		unread    bool
		rejects   int // how many evictions answer 429
		calls     int // the eviction calls made; 0: until the deadline
		blockedBy string
	}{
		{name: "replaced, every later eviction would be a 429", change: "replaced", rejects: 1 << 30, calls: 1},
		{name: "removed", change: "removed", rejects: 1 << 30, calls: 1},
		{name: "still there, the budget stays full", rejects: 1 << 30, blockedBy: "PodDisruptionBudget"},
		{name: "unread, the budget lets it go", unread: true, rejects: 2, calls: 3},
		{name: "unread, the budget stays full", unread: true, rejects: 1 << 30, blockedBy: "PodDisruptionBudget"},
	} {
		t.Run(c.name, func(t *testing.T) {
			pod := drainTestPod("db-0")
			cs := fake.NewSimpleClientset(&pod)
			calls, reads := 0, 0
			cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
				if action.GetSubresource() != "eviction" {
					return false, nil, nil
				}
				if calls++; calls > c.rejects {
					return true, nil, nil
				}
				if calls == 1 && c.change == "replaced" {
					replaced := drainTestPod("db-0")
					replaced.UID = "uid-the-new-one"
					if err := cs.Tracker().Update(pods, &replaced, "app"); err != nil {
						t.Error(err)
					}
				}
				if calls == 1 && c.change == "removed" {
					if err := cs.Tracker().Delete(pods, "app", "db-0"); err != nil {
						t.Error(err)
					}
				}
				return true, nil, apierrors.NewTooManyRequests("Cannot evict pod as it would violate the pod's disruption budget.", 5)
			})
			cs.PrependReactor("get", "pods", func(k8stesting.Action) (bool, runtime.Object, error) {
				reads++
				if c.unread {
					return true, nil, apierrors.NewServiceUnavailable("the API server is restarting")
				}
				return false, nil, nil
			})
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			defer cancel()
			blocked := evictAll(ctx, cs, []corev1.Pod{pod}, nil)
			if c.blockedBy == "" && len(blocked) != 0 || c.blockedBy != "" && (len(blocked) != 1 || !strings.Contains(blocked[0], c.blockedBy)) {
				t.Fatalf("blocked %v", blocked)
			}
			if c.calls != 0 && calls != c.calls {
				t.Fatalf("%d eviction calls, want %d", calls, c.calls)
			}
			if reads > calls {
				t.Fatalf("%d reads for %d eviction calls: one for each wait", reads, calls)
			}
		})
	}
}
