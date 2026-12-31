package k8s

import (
	"cmp"
	"slices"
	"strconv"
	"testing"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

var appTestNow = time.Now()

func appAgo(d time.Duration) time.Time { return appTestNow.Add(-d) }

func appRef(group, kind, name string) gitops.Owner {
	return gitops.Owner{Group: group, Kind: kind, Namespace: "shop", Name: name}
}

func appDeploy(name string, desired, available int32, status string) appWorkload {
	return appWorkload{Owner: appRef("apps", "Deployment", name), Desired: desired, Available: available, Status: status}
}

func appCron(name string, running bool, lastScheduled, lastSuccess time.Time) appWorkload {
	w := appWorkload{Owner: appRef("batch", "CronJob", name), LastScheduled: lastScheduled, LastSuccess: lastSuccess}
	if running {
		w.Active = []string{appRunName(name, lastScheduled)}
	}
	return w
}

func appLimit(n int32) *int32 { return &n }

// appDeleting is one running pod made 40 minutes ago and marked for deletion since.
func appDeleting(owner *gitops.Owner, since time.Duration) appPodGroup {
	g := appPodGroup{Namespace: "shop", Owner: owner, Name: "a"}
	g.add(&podRow{name: "a", namespace: "shop", phase: "Running", health: podHealthWarn, containers: 1,
		created: appAgo(40 * time.Minute).Unix(), deleted: appAgo(since).Unix()}, appTestNow.Unix())
	return g
}

// appRunName is the name the controller gives the Job of a schedule.
func appRunName(cronJob string, scheduled time.Time) string {
	return cronJob + "-" + strconv.FormatInt(scheduled.Unix()/60, 10)
}

func appJobOf(name string, owner *gitops.Owner, status string, created, ended time.Time) appWorkload {
	return appWorkload{Owner: appRef("batch", "Job", name), ControlledBy: owner, Status: status, Created: created, Started: created, Ended: ended}
}

type appTestPod struct {
	name, phase string
	health      uint8
	age         time.Duration // since it was made
	failed      time.Duration // since it failed; 0 takes age, below 0 is not told
}

func appGroupOf(owner *gitops.Owner, pods ...appTestPod) appPodGroup {
	g := appPodGroup{Namespace: "shop", Owner: owner, Name: pods[0].name}
	for _, p := range pods {
		ready := uint16(0)
		if p.health == podHealthOK && p.phase == "Running" {
			ready = 1
		}
		row := &podRow{name: p.name, namespace: "shop", phase: p.phase, health: p.health, ready: ready, containers: 1,
			created: appAgo(p.age).Unix()}
		if p.phase == "Failed" && p.failed >= 0 {
			row.failedAt = appAgo(cmp.Or(p.failed, p.age)).Unix()
		}
		g.add(row, appTestNow.Unix())
	}
	return g
}

// appGroupSaying is the group of one failing Pod saying word, folded as the read folds it.
func appGroupSaying(owner *gitops.Owner, name, phase, word string, age time.Duration) appPodGroup {
	g := appPodGroup{Namespace: "shop", Owner: owner, Name: name}
	g.add(&podRow{name: name, namespace: "shop", phase: phase, health: podHealthError, healthReason: word,
		containers: 1, created: appAgo(age).Unix()}, appTestNow.Unix())
	return g
}

// appPointers points at each of in.
func appPointers[T any](in []T) []*T {
	out := make([]*T, len(in))
	for i := range in {
		out[i] = &in[i]
	}
	return out
}

// appThere reports the owners among workloads as read.
func appThere(workloads []appWorkload) func(gitops.Owner) bool {
	return func(o gitops.Owner) bool {
		return slices.ContainsFunc(workloads, func(w appWorkload) bool { return w.Owner == o })
	}
}

// appStatusOf is the status of one application holding everything given; unread are the kinds that were not read.
func appStatusOf(workloads []appWorkload, pods []appPodGroup, unread ...string) string {
	gone := map[string]bool{}
	for _, k := range unread {
		gone[k] = true
	}
	says, podsSay := appStatuses(appPointers(workloads), appPointers(pods), appThere(workloads), func(_, kind, _ string) bool { return !gone[kind] })
	row := &ApplicationRow{}
	for i, w := range workloads {
		row.say(says[i], w.Kind, w.Namespace, w.Name)
	}
	for i := range pods {
		row.say(podsSay[i], "Pod", pods[i].Namespace, podsSay[i].Name)
	}
	row.close(len(unread) > 0 && !gone["ReplicaSet"])
	return row.Status
}

func TestApplicationStatus(t *testing.T) {
	dep := appRef("apps", "Deployment", "web")
	cj := appRef("batch", "CronJob", "backup")
	sj := gitops.Owner{Group: "keda.sh", Kind: "ScaledJob", Namespace: "shop", Name: "q"}
	rs := appRef("apps", "ReplicaSet", "bare")
	run := appRef("batch", "Job", "r")
	// the Job of the run scheduled so long ago
	runName := func(ago time.Duration) string { return appRunName("backup", appAgo(ago)) }
	stale := func(w appWorkload) appWorkload { w.Stale = true; return w }
	ok := appDeploy("web", 3, 3, "Available")
	zero := appDeploy("web", 3, 0, "Progressing")
	rollout := func(phase string) appWorkload {
		return appWorkload{Owner: appRef("argoproj.io", "Rollout", "r"), Desired: 1, Available: 1, Status: phase}
	}
	crash := appTestPod{"web-1", "Running", podHealthError, time.Hour, 0}
	young := appTestPod{"web-2", "Pending", podHealthWarn, time.Minute, 0}
	evicted := appTestPod{"web-0", "Failed", podHealthError, time.Hour, 0}
	good := appTestPod{"web-3", "Running", podHealthOK, time.Minute, 0}
	cases := []struct {
		name      string
		workloads []appWorkload
		pods      []appPodGroup
		unread    []string
		want      string
	}{
		{"rollout degraded", []appWorkload{rollout("Degraded")}, nil, nil, "error"},
		{"statefulset degraded", []appWorkload{{Owner: appRef("apps", "StatefulSet", "db"), Desired: 3, Available: 2, Status: "Degraded"}}, nil, nil, "warning"},
		{"empty rollout beside a healthy deployment", []appWorkload{rollout(""), ok}, nil, nil, "unknown"},
		{"one crashing pod of an available deployment", []appWorkload{ok}, []appPodGroup{appGroupOf(&dep, crash)}, nil, "healthy"},
		{"pod of an unread custom resource", nil, []appPodGroup{appGroupOf(&sj, crash)}, nil, "error"},
		{"deployment not read", nil, []appPodGroup{appGroupOf(&dep, crash)}, []string{"Deployment"}, "unknown"},
		{"cronjob not read, failed job", []appWorkload{appJobOf("j", &cj, "Failed", appAgo(time.Hour), appAgo(time.Hour))}, nil, []string{"CronJob"}, "unknown"},
		{"bare replicaset pod", []appWorkload{{Owner: rs}}, []appPodGroup{appGroupOf(&rs, crash)}, nil, "error"},
		{"last run failed", []appWorkload{appCron("backup", false, appAgo(time.Hour), appAgo(25*time.Hour))}, nil, nil, "error"},
		{"old failure then success", []appWorkload{appCron("backup", false, appAgo(time.Hour), appAgo(time.Minute)), appJobOf("old", &cj, "Failed", appAgo(30*time.Hour), appAgo(30*time.Hour))}, nil, nil, "healthy"},
		{"failed job deleted, old success stays", []appWorkload{appCron("backup", false, appAgo(time.Hour), appAgo(25*time.Hour))}, nil, nil, "error"},
		{"success job deleted by ttl", []appWorkload{appCron("backup", false, appAgo(time.Hour), appAgo(50*time.Minute))}, nil, nil, "healthy"},
		{"failure then a run active", []appWorkload{appCron("backup", true, appAgo(time.Minute), appAgo(48*time.Hour)), appJobOf("f", &cj, "Failed", appAgo(25*time.Hour), appAgo(24*time.Hour))}, nil, nil, "error"},
		{"first run active", []appWorkload{appCron("backup", true, appAgo(time.Minute), time.Time{})}, nil, nil, "none"},
		{"zero available, old pods", []appWorkload{zero}, []appPodGroup{appGroupOf(&dep, appTestPod{"a", "Pending", podHealthWarn, time.Hour, 0})}, nil, "error"},
		{"waking from zero", []appWorkload{zero}, []appPodGroup{appGroupOf(&dep, young)}, nil, "warning"},
		{"waking with an evicted pod left", []appWorkload{zero}, []appPodGroup{appGroupOf(&dep, young, evicted)}, nil, "warning"},
		{"wrong image", []appWorkload{zero}, []appPodGroup{appGroupOf(&dep, appTestPod{"a", "Pending", podHealthError, time.Minute, 0})}, nil, "error"},
		{"no pods at all", []appWorkload{zero}, nil, nil, "error"},
		{"stuck deleting", []appWorkload{zero}, []appPodGroup{appDeleting(&dep, 40*time.Minute)}, nil, "error"},
		{"being deleted for a short while", []appWorkload{zero}, []appPodGroup{appDeleting(&dep, 5*time.Minute)}, nil, "warning"},
		{"progress deadline exceeded, old pods fine", []appWorkload{appDeploy("web", 3, 3, "Failed")}, nil, nil, "error"},
		{"evicted then a later healthy pod", nil, []appPodGroup{appGroupOf(&sj, evicted), appGroupOf(&sj, good)}, nil, "healthy"},
		{"evicted with no replacement", nil, []appPodGroup{appGroupOf(&sj, evicted, appTestPod{"old", "Running", podHealthOK, 2 * time.Hour, 0})}, nil, "error"},
		{"old failed job, later success", []appWorkload{appJobOf("a", &sj, "Failed", appAgo(3*time.Hour), appAgo(2*time.Hour)), appJobOf("b", &sj, "Complete", appAgo(time.Hour), appAgo(time.Minute))}, nil, nil, "healthy"},
		{"driver made before the worker failed", []appWorkload{appJobOf("driver", &sj, "Complete", appAgo(3*time.Hour), appAgo(time.Minute)), appJobOf("worker", &sj, "Failed", appAgo(3*time.Hour), appAgo(2*time.Hour))}, nil, nil, "error"},
		{"ownerless failed job", []appWorkload{appJobOf("m", nil, "Failed", appAgo(time.Hour), appAgo(time.Minute))}, nil, nil, "error"},
		{"ownerless complete job", []appWorkload{appJobOf("m", nil, "Complete", appAgo(time.Hour), appAgo(time.Minute))}, nil, nil, "healthy"},
		{"scaled to zero alone", []appWorkload{appDeploy("web", 0, 0, "Available")}, nil, nil, "none"},
		{"scaled to zero beside a healthy one", []appWorkload{appDeploy("batch", 0, 0, "Available"), ok}, nil, nil, "healthy"},
		{"suspended cronjob beside a healthy one", []appWorkload{{Owner: cj, Suspended: true}, ok}, nil, nil, "healthy"},
		{"daemonset on no node", []appWorkload{{Owner: appRef("apps", "DaemonSet", "d")}}, nil, nil, "none"},
		{"nothing with a status", nil, nil, nil, "none"},
		// a running Job by its pods
		{"forbid cronjob with a wrong image", []appWorkload{appCron("backup", true, appAgo(48*time.Hour), appAgo(72*time.Hour)), appJobOf("r", &cj, "Running", appAgo(48*time.Hour), time.Time{})},
			[]appPodGroup{appGroupOf(&run, appTestPod{"p", "Pending", podHealthError, 48 * time.Hour, 0})}, nil, "error"},
		{"ownerless job that cannot start", []appWorkload{appJobOf("r", nil, "Running", appAgo(time.Hour), time.Time{})},
			[]appPodGroup{appGroupOf(&run, appTestPod{"p", "Pending", podHealthError, time.Hour, 0})}, nil, "error"},
		{"ownerless job with no ready pod for long", []appWorkload{appJobOf("r", nil, "Running", appAgo(time.Hour), time.Time{})},
			[]appPodGroup{appGroupOf(&run, appTestPod{"p", "Pending", podHealthWarn, time.Hour, 0})}, nil, "warning"},
		// a failed pod is made up for only by one made when it failed, or after
		{"the first made pod failed", nil, []appPodGroup{appGroupOf(&sj, appTestPod{"db-0", "Failed", podHealthError, 3 * time.Hour, time.Minute}),
			appGroupOf(&sj, appTestPod{"db-1", "Running", podHealthOK, 2 * time.Hour, 0})}, nil, "error"},
		{"a failed pod that does not tell when", nil, []appPodGroup{appGroupOf(&sj, appTestPod{"a", "Failed", podHealthError, time.Hour, -1}, good)}, nil, "error"},
		// a run active and what is kept of the one before
		{"history limit 0 while running", []appWorkload{{Owner: cj, Active: []string{runName(time.Minute)}, FailedLimit: appLimit(0), LastScheduled: appAgo(time.Minute), LastSuccess: appAgo(25 * time.Hour)}}, nil, nil, "unknown"},
		{"ttl and the success removed", []appWorkload{{Owner: cj, Active: []string{runName(time.Minute)}, Expires: true, LastScheduled: appAgo(time.Minute), LastSuccess: appAgo(25 * time.Hour)}}, nil, nil, "unknown"},
		{"ttl with the success kept", []appWorkload{{Owner: cj, Active: []string{runName(time.Minute)}, Expires: true, LastScheduled: appAgo(time.Minute), LastSuccess: appAgo(25 * time.Hour)},
			appJobOf("s", &cj, "Complete", appAgo(26*time.Hour), appAgo(25*time.Hour))}, nil, nil, "healthy"},
		{"overlapping runs, the later failed and the success removed", []appWorkload{appCron("backup", false, appAgo(2*time.Hour), appAgo(time.Hour)),
			appJobOf(runName(2*time.Hour), &cj, "Failed", appAgo(2*time.Hour), appAgo(90*time.Minute))}, nil, nil, "unknown"},
		{"the last success is older than the schedule", []appWorkload{appCron("backup", false, appAgo(2*time.Hour), appAgo(time.Hour)),
			appJobOf("early", &cj, "Complete", appAgo(3*time.Hour), appAgo(time.Hour))}, nil, nil, "unknown"},
		{"a failed Job made by hand while running, the only failure kept", []appWorkload{appCron("backup", true, appAgo(time.Minute), appAgo(20*time.Hour)),
			{Owner: appRef("batch", "Job", "hand"), ControlledBy: &cj, Status: "Failed", Manual: true, Created: appAgo(time.Hour), Started: appAgo(time.Hour), Ended: appAgo(time.Hour)}}, nil, nil, "unknown"},
		// the last run is found by its name, the one before is the newest made
		{"overlapping runs, both succeeded", []appWorkload{appCron("backup", false, appAgo(2*time.Hour), appAgo(90*time.Minute)),
			appJobOf(runName(3*time.Hour), &cj, "Complete", appAgo(3*time.Hour), appAgo(90*time.Minute)),
			appJobOf(runName(2*time.Hour), &cj, "Complete", appAgo(2*time.Hour), appAgo(115*time.Minute))}, nil, nil, "healthy"},
		{"overlapping runs, then one running", []appWorkload{appCron("backup", true, appAgo(time.Hour), appAgo(90*time.Minute)),
			appJobOf(runName(3*time.Hour), &cj, "Complete", appAgo(3*time.Hour), appAgo(90*time.Minute)),
			appJobOf(runName(2*time.Hour), &cj, "Failed", appAgo(2*time.Hour), appAgo(110*time.Minute)),
			appJobOf(runName(time.Hour), &cj, "Running", appAgo(time.Hour), time.Time{})}, nil, nil, "error"},
		{"history limit 0, an old failure, successes since", []appWorkload{{Owner: cj, FailedLimit: appLimit(0), LastScheduled: appAgo(time.Hour), LastSuccess: appAgo(50 * time.Minute)},
			appJobOf("old", &cj, "Failed", appAgo(720*time.Hour), appAgo(720*time.Hour))}, nil, nil, "healthy"},
		{"history limit 0, an old failure, running", []appWorkload{{Owner: cj, FailedLimit: appLimit(0), Active: []string{runName(time.Minute)}, LastScheduled: appAgo(time.Minute), LastSuccess: appAgo(23 * time.Hour)},
			appJobOf("old", &cj, "Failed", appAgo(720*time.Hour), appAgo(720*time.Hour))}, nil, nil, "unknown"},
		{"the Job made a second before its schedule", []appWorkload{appCron("backup", false, appAgo(2*time.Hour), appAgo(time.Hour)),
			appJobOf(runName(2*time.Hour), &cj, "Complete", appAgo(2*time.Hour+time.Second), appAgo(time.Hour))}, nil, nil, "healthy"},
		{"forbid, the delayed run failed after the one before succeeded", []appWorkload{appCron("backup", false, appAgo(2*time.Hour), appAgo(90*time.Minute)),
			appJobOf(runName(3*time.Hour), &cj, "Complete", appAgo(3*time.Hour), appAgo(90*time.Minute)),
			appJobOf(runName(2*time.Hour), &cj, "Failed", appAgo(90*time.Minute), appAgo(80*time.Minute))}, nil, nil, "error"},
		{"ownerless job waiting three hours", []appWorkload{appJobOf("r", nil, "Running", appAgo(3*time.Hour), time.Time{})},
			[]appPodGroup{appGroupOf(&run, appTestPod{"p", "Pending", podHealthWarn, 3 * time.Hour, 0})}, nil, "warning"},
		{"a job with no pod for long", []appWorkload{stale(appJobOf("r", nil, "Running", appAgo(time.Hour), time.Time{}))}, nil, nil, "warning"},
		{"a job with no pod yet", []appWorkload{appJobOf("r", nil, "Running", appAgo(time.Minute), time.Time{})}, nil, nil, "healthy"},
		{"evicted after its sibling was made", nil, []appPodGroup{appGroupOf(&sj, appTestPod{"a", "Failed", podHealthError, 3 * time.Hour, time.Minute},
			appTestPod{"b", "Running", podHealthOK, time.Hour, 0})}, nil, "error"},
		{"a failed Job made by hand while running, room for more", []appWorkload{{Owner: cj, Active: []string{runName(time.Minute)}, FailedLimit: appLimit(3), LastScheduled: appAgo(time.Minute), LastSuccess: appAgo(20 * time.Hour)},
			{Owner: appRef("batch", "Job", "hand"), ControlledBy: &cj, Status: "Failed", Manual: true, Created: appAgo(time.Hour), Started: appAgo(time.Hour), Ended: appAgo(time.Hour)}}, nil, nil, "healthy"},
		{"a scheduled failure pushed out by one made by hand", []appWorkload{appCron("backup", true, appAgo(time.Minute), appAgo(2*time.Hour)),
			appJobOf(runName(2*time.Hour), &cj, "Complete", appAgo(2*time.Hour), appAgo(2*time.Hour)),
			{Owner: appRef("batch", "Job", "hand"), ControlledBy: &cj, Status: "Failed", Manual: true, Created: appAgo(30 * time.Minute), Started: appAgo(30 * time.Minute), Ended: appAgo(30 * time.Minute)}}, nil, nil, "unknown"},
		{"a manual retry that failed pushed the scheduled failure out", []appWorkload{appCron("backup", true, appAgo(time.Minute), appAgo(2*time.Hour)),
			appJobOf(runName(2*time.Hour), &cj, "Complete", appAgo(2*time.Hour), appAgo(2*time.Hour)),
			{Owner: appRef("batch", "Job", "retry"), ControlledBy: &cj, Status: "Failed", Manual: true, Created: appAgo(30 * time.Minute), Started: appAgo(30 * time.Minute), Ended: appAgo(30 * time.Minute)}}, nil, nil, "unknown"},
		{"last week's manual failure, successes every day since", []appWorkload{appCron("backup", true, appAgo(time.Minute), appAgo(24*time.Hour)),
			appJobOf(runName(24*time.Hour), &cj, "Complete", appAgo(24*time.Hour), appAgo(24*time.Hour)),
			{Owner: appRef("batch", "Job", "hand"), ControlledBy: &cj, Status: "Failed", Manual: true, Created: appAgo(168 * time.Hour), Started: appAgo(168 * time.Hour), Ended: appAgo(168 * time.Hour)}}, nil, nil, "healthy"},
		{"limit 2, a success after the earlier of two manual failures", []appWorkload{{Owner: cj, Active: []string{runName(time.Minute)}, FailedLimit: appLimit(2), LastScheduled: appAgo(time.Minute), LastSuccess: appAgo(24 * time.Hour)},
			appJobOf(runName(24*time.Hour), &cj, "Complete", appAgo(24*time.Hour), appAgo(24*time.Hour)),
			{Owner: appRef("batch", "Job", "old"), ControlledBy: &cj, Status: "Failed", Manual: true, Created: appAgo(168 * time.Hour), Started: appAgo(168 * time.Hour), Ended: appAgo(168 * time.Hour)},
			{Owner: appRef("batch", "Job", "hand"), ControlledBy: &cj, Status: "Failed", Manual: true, Created: appAgo(time.Hour), Started: appAgo(time.Hour), Ended: appAgo(time.Hour)}}, nil, nil, "healthy"},
		// the controller removes by the start: a Job made on Monday and held until Wednesday may have pushed out a
		// failure from before Tuesday's success was written over
		{"a manual Job held for two days pushed out a later scheduled failure", []appWorkload{appCron("backup", true, appAgo(time.Minute), appAgo(57*time.Hour)),
			appJobOf(runName(57*time.Hour), &cj, "Complete", appAgo(57*time.Hour), appAgo(57*time.Hour)),
			{Owner: appRef("batch", "Job", "held"), ControlledBy: &cj, Status: "Failed", Manual: true, Created: appAgo(72 * time.Hour), Started: appAgo(24 * time.Hour), Ended: appAgo(24 * time.Hour)}}, nil, nil, "unknown"},
		// a queue may hold a scheduled Job too: it starts days later and pushes out a later scheduled failure
		{"a scheduled Job held for two days pushed out a later scheduled failure", []appWorkload{appCron("backup", true, appAgo(time.Minute), appAgo(57*time.Hour)),
			appJobOf(runName(57*time.Hour), &cj, "Complete", appAgo(57*time.Hour), appAgo(57*time.Hour)),
			{Owner: appRef("batch", "Job", runName(72*time.Hour)), ControlledBy: &cj, Status: "Failed", Created: appAgo(72 * time.Hour), Started: appAgo(24 * time.Hour), Ended: appAgo(24 * time.Hour)}}, nil, nil, "unknown"},
		{"a manual failure without a start", []appWorkload{appCron("backup", true, appAgo(time.Minute), appAgo(24*time.Hour)),
			appJobOf(runName(24*time.Hour), &cj, "Complete", appAgo(24*time.Hour), appAgo(24*time.Hour)),
			{Owner: appRef("batch", "Job", "hand"), ControlledBy: &cj, Status: "Failed", Manual: true, Created: appAgo(168 * time.Hour), Ended: appAgo(168 * time.Hour)}}, nil, nil, "unknown"},
		// nothing runs
		{"scaled to zero with an ended Job left", []appWorkload{appDeploy("web", 0, 0, "Available"), appJobOf("migrate", nil, "Complete", appAgo(time.Hour), appAgo(time.Hour))}, nil, nil, "none"},
		{"suspended job", []appWorkload{appJobOf("m", nil, "Suspended", appAgo(time.Hour), time.Time{})}, nil, nil, "none"},
		// what was not read
		{"zero available, pods not read", []appWorkload{zero}, nil, []string{"Pod"}, "warning"},
		{"zero available, replicasets not read", []appWorkload{zero}, nil, []string{"ReplicaSet"}, "warning"},
		{"statefulset not read, an error stays", []appWorkload{ok}, []appPodGroup{appGroupOf(nil, crash)}, []string{"StatefulSet"}, "error"},
		{"statefulset not read, healthy is not said", []appWorkload{ok}, nil, []string{"StatefulSet"}, "unknown"},
	}
	for _, tc := range cases {
		if got := appStatusOf(tc.workloads, tc.pods, tc.unread...); got != tc.want {
			t.Errorf("%s: %s, want %s", tc.name, got, tc.want)
		}
	}
}

// A pod evicted with no container end told failed when a condition of it last changed, and a Job's age without a pod is
// taken from when it started.
func TestApplicationTimesRead(t *testing.T) {
	made, changed := appAgo(3*time.Hour), appAgo(time.Minute)
	pod := &corev1.Pod{Status: corev1.PodStatus{Phase: corev1.PodFailed, Conditions: []corev1.PodCondition{
		{Type: corev1.PodReady, LastTransitionTime: metav1.NewTime(made)},
		{Type: corev1.DisruptionTarget, LastTransitionTime: metav1.NewTime(changed)},
		{Type: "example.com/gate", LastTransitionTime: metav1.NewTime(appTestNow)},
	}}}
	if got := podFailedAt(pod); got != changed.Unix() {
		t.Errorf("failed at %d, want %d", got, changed.Unix())
	}

	r := &appRead{}
	started := metav1.NewTime(appAgo(time.Hour))
	r.job(&batchv1.Job{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "j"}, Status: batchv1.JobStatus{StartTime: &started}})
	r.cronJob(&batchv1.CronJob{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "c"},
		Status: batchv1.CronJobStatus{Active: []corev1.ObjectReference{{Name: "c-1"}}}})
	r.job(&batchv1.Job{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "never", CreationTimestamp: started}})
	if len(r.workloads) != 3 || !r.workloads[2].Stale || !r.workloads[0].Stale || !slices.Equal(r.workloads[1].Active, []string{"c-1"}) {
		t.Errorf("%+v", r.workloads)
	}
}

// The reason says what the status says: a failing pod's word where nothing is available, not the list's.
func TestApplicationStatusReasons(t *testing.T) {
	dep := appRef("apps", "Deployment", "web")
	cj := appRef("batch", "CronJob", "backup")
	crash := appGroupSaying(&dep, "web-1", "Running", "CrashLoopBackOff", time.Hour)
	young := appGroupOf(&dep, appTestPod{"web-2", "Pending", podHealthWarn, time.Minute, 0})
	for name, tc := range map[string]struct {
		w      appWorkload
		pods   []appPodGroup
		unread string
		level  appLevel
		status string
	}{
		"every pod crashing":          {appDeploy("web", 3, 0, "Progressing"), []appPodGroup{crash}, "", appError, "CrashLoopBackOff"},
		"all may be unavailable":      {appDeploy("web", 3, 0, "Available"), nil, "", appError, "Unavailable"},
		"starting":                    {appDeploy("web", 3, 0, "Available"), []appPodGroup{young}, "", appWarning, "Progressing"},
		"the rollout stopped":         {appDeploy("web", 3, 0, "Failed"), []appPodGroup{crash}, "", appError, "Failed"},
		"a Job of a CronJob not read": {appJobOf("j", &cj, "Complete", appAgo(time.Hour), appAgo(time.Hour)), nil, "CronJob", appUnknown, "CronJob was not read"},
	} {
		says, _ := appStatuses([]*appWorkload{&tc.w}, appPointers(tc.pods), appThere([]appWorkload{tc.w}), func(_, kind, _ string) bool { return kind != tc.unread })
		if says[0].Level != tc.level || says[0].Status != tc.status {
			t.Errorf("%s: %d %q, want %d %q", name, says[0].Level, says[0].Status, tc.level, tc.status)
		}
	}
}

// A running Job that is an error says so, also where the run before failed.
func TestApplicationStatusRunningErrorOverPreviousFailure(t *testing.T) {
	cj := appRef("batch", "CronJob", "backup")
	week := appAgo(168 * time.Hour)
	now := appRunName("backup", appAgo(time.Minute))
	job := appRef("batch", "Job", now)
	pull := appGroupSaying(&job, "p", "Pending", "ErrImagePull", time.Minute)
	workloads := []appWorkload{appCron("backup", true, appAgo(time.Minute), time.Time{}),
		appJobOf(appRunName("backup", week), &cj, "Failed", week, week),
		appJobOf(now, &cj, "Running", appAgo(time.Minute), time.Time{})}
	says, _ := appStatuses(appPointers(workloads), []*appPodGroup{&pull}, appThere(workloads),
		func(_, _, _ string) bool { return true })
	if says[0].Level != appError || says[0].Status != "ErrImagePull" || says[0].Name != now {
		t.Errorf("%+v", says[0])
	}
}

// Of two running Jobs as bad as each other the one made later is named.
func TestApplicationStatusNamesTheNewestStuckJob(t *testing.T) {
	cj := appRef("batch", "CronJob", "backup")
	stuck := func(name string) appPodGroup {
		job := appRef("batch", "Job", name)
		return appGroupOf(&job, appTestPod{name + "-p", "Pending", podHealthError, time.Minute, 0})
	}
	workloads := []appWorkload{appCron("backup", false, appAgo(time.Minute), time.Time{}),
		appJobOf("a", &cj, "Running", appAgo(2*time.Hour), time.Time{}),
		appJobOf("b", &cj, "Running", appAgo(time.Hour), time.Time{})}
	says, _ := appStatuses(appPointers(workloads), appPointers([]appPodGroup{stuck("a"), stuck("b")}), appThere(workloads),
		func(_, _, _ string) bool { return true })
	if says[0].Level != appError || says[0].Name != "b" {
		t.Errorf("%+v", says[0])
	}
}

// A pod under a ReplicaSet that was not read says why the status is not known.
func TestApplicationStatusSaysReplicaSetNotRead(t *testing.T) {
	rs := appRef("apps", "ReplicaSet", "web-abc")
	group := appGroupOf(&rs, appTestPod{"p", "Running", podHealthError, time.Hour, 0})
	_, says := appStatuses(nil, []*appPodGroup{&group}, appThere(nil),
		func(_, kind, _ string) bool { return kind != "ReplicaSet" })
	if says[0].Level != appUnknown || says[0].Status != "ReplicaSet was not read" || says[0].Name != "p" {
		t.Errorf("%+v", says[0])
	}
}

// A Rollout writes the generation it has seen as a string, and one with no spec.replicas wants one pod.
func TestApplicationRolloutFields(t *testing.T) {
	r := &appRead{}
	r.rollout(&unstructured.Unstructured{Object: map[string]interface{}{"apiVersion": "argoproj.io/v1alpha1", "kind": "Rollout",
		"metadata": map[string]interface{}{"namespace": "shop", "name": "r", "generation": int64(3)},
		"spec":     map[string]interface{}{}, "status": map[string]interface{}{"observedGeneration": "2", "phase": "Progressing"}}})
	if len(r.objects) != 1 || !r.objects[0].created.IsZero() {
		t.Fatalf("%+v", r.objects)
	}
	r.rollout(&unstructured.Unstructured{Object: map[string]interface{}{"apiVersion": "argoproj.io/v1alpha1", "kind": "Rollout",
		"metadata": map[string]interface{}{"namespace": "shop", "name": "made", "creationTimestamp": "2026-12-01T00:00:00Z"}}})
	if got := appCreated(r.objects[1].created); got != "2026-12-01T00:00:00Z" {
		t.Errorf("created %q", got)
	}
	r.workloads = r.workloads[:1]
	if len(r.workloads) != 1 || r.workloads[0].Desired != 1 || !r.workloads[0].Behind {
		t.Fatalf("%+v", r.workloads)
	}
}
