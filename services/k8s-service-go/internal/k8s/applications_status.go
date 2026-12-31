// applications_status.go decides the status of an application from what was read of its objects. It asks the cluster
// nothing.

package k8s

import (
	"slices"
	"strconv"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// appLevel is what one object, or an application, says. The order is the order of the worst.
type appLevel uint8

const (
	appNotCounted appLevel = iota
	appHealthy
	appUnknown
	appWarning
	appError
)

var appLevelNames = [...]string{"none", "healthy", "unknown", "warning", "error"}

// appStarting is how long a pod that is not failing counts as still starting.
const appStarting = 10 * time.Minute

// Why an object that asks nothing is stopped.
const (
	appScaledToZero = "scaled_to_zero"
	appSuspended    = "suspended"
	appNoNodes      = "no_nodes"
)

// Every word the server gives as the status of an object or of a row's reason; the screen translates from this list.
// The constants below, and besides them:
//   - a workload's list status: Available, Progressing, Failed (Deployment); Healthy, Degraded, Unavailable, Idle
//     (StatefulSet, DaemonSet); a Rollout's phase: Healthy, Progressing, Paused, Degraded, or what else it writes;
//   - a Job's: Running, Complete, Failed, FailureTarget, SuccessCriteriaMet, Terminating;
//   - "<Kind>" + appNotReadSuffix, the kind of the owner that was not read;
//   - a pod's reason (podStatusHealth, pod_index.go): CrashLoopBackOff, ImagePullBackOff, ErrImagePull,
//     CreateContainerConfigError, CreateContainerError, RunContainerError, ContainerCannotRun, InvalidImageName,
//     ImageInspectError, RegistryUnavailable, ErrImageNeverPull, OOMKilled, Error, ContainerCreating,
//     PodInitializing, Pending, NotReady, Failed, Unknown, Running, Succeeded, and any other reason the kubelet
//     writes (Evicted, for one).
//
// Why an object is stopped is the three words above and not a status.
const (
	appLastRunNotSucceeded = "LastRunNotSucceeded"
	appResultNotKept       = "LastRunResultNotKept"
	appPreviousNotKept     = "PreviousRunResultNotKept"
	appPodsNotRead         = "Pods were not read"
	appPodsNotReady        = "PodsNotReady"
	appProgressing         = "Progressing" // nothing available yet, pods starting
	appUnavailable         = "Unavailable" // nothing available, and no pod says why
	appNotReadSuffix       = " was not read"
)

// appWorkload is what a status is decided from of a Deployment, StatefulSet, DaemonSet, Rollout, Job or CronJob.
type appWorkload struct {
	gitops.Owner
	ControlledBy *gitops.Owner // its controller
	// of a replicated workload: what its list shows (a Rollout: its phase), and whether its controller has yet to see
	// the new spec
	Desired, Available int32
	Status             string
	Behind             bool
	// of a Job: when it was made and, once ended, when
	Created, Ended time.Time
	Started        time.Time // status.startTime; zero where it was never written
	Manual         bool      // made by hand from a CronJob
	Stale          bool      // started longer than appStarting ago
	// of a CronJob: whether it replaces a run by the next, how many failed Jobs it keeps (nil: 1, the API's default),
	// and whether ended Jobs are removed after a time
	Replaces, Expires bool
	FailedLimit       *int32
	// of a CronJob
	Suspended                  bool
	LastScheduled, LastSuccess time.Time
	Active                     []string // the names of the Jobs it says are running
}

// appErrored is the word of the newest made of the unfinished pods that are failing.
type appErrored struct {
	Made int64
	Word string
}

// newer is the one made later; of two made at one time, the first word, so that the order of reading says nothing.
func (e appErrored) newer(o appErrored) appErrored {
	if o.Word != "" && (e.Word == "" || o.Made > e.Made || o.Made == e.Made && o.Word < e.Word) {
		return o
	}
	return e
}

// appPodGroup is the pods of one owner, namespace and set of marks and labels.
type appPodGroup struct {
	key       appPodKey
	Namespace string
	Owner     *gitops.Owner // the workload that covers them: a ReplicaSet's own owner where it has one
	Name      string        // one of the pods

	Count                 int // every one
	Total, Ready, Failing int // finished (Succeeded) pods are in neither Total nor Ready
	Unfinished, Stuck     int // unfinished pods, and of them those that are failing or started too long ago
	Errored, Prepared     int // unfinished pods that are failing, and that are ready
	Old                   int // unfinished pods made longer than appStarting ago

	Level          appLevel // of the pods whose phase is not Failed
	Reason, Worst  string   // the worst one's reason and name
	GoodAt         int64    // the newest made of the healthy or succeeded pods
	FailedCount    int      // Failed pods, and of them those in error
	FailedErrors   int
	FailedAt       int64  // when the last of them failed
	Untimed        bool   // one of them does not tell when it failed
	Failed, Ground string // the last failed one's name and reason
	ErroredPod     appErrored

	pods []ApplicationObject // each one, where they are listed
}

// appVerdict is what one object says.
type appVerdict struct {
	Level     appLevel
	Status    string // the reason's words
	Stopped   string
	Name      string // of a pod group's pod that says it
	PodStatus string // beside a workload's own word, the word of a failing pod it owns
	Done      bool   // it succeeded and ended: nothing of it runs
	// of a pod group: its Failed pods a later pod of the owner made up for, left out of the Pods column
	Past, PastErrors int
}

type appStatusInput struct {
	// read reports whether the objects of a kind were read in a namespace; true where the cluster has no such kind.
	read func(group, kind, namespace string) bool
	// there reports whether an owner's object was read
	there func(gitops.Owner) bool
}

func replicatedKind(group, kind string) bool {
	return group == "apps" && (kind == "Deployment" || kind == "StatefulSet" || kind == "DaemonSet") ||
		group == "argoproj.io" && kind == "Rollout"
}

// statusKind reports whether objects of a kind decide a status, or lead to one that does (ReplicaSet).
func statusKind(group, kind string) bool {
	return replicatedKind(group, kind) || group == "batch" && (kind == "Job" || kind == "CronJob") ||
		group == "apps" && kind == "ReplicaSet" || group == "" && kind == "Pod"
}

// appDecidesStatus: the kinds that, not read, keep every application from being called healthy.
func appDecidesStatus(kind string) bool {
	switch kind {
	case "Deployment", "StatefulSet", "DaemonSet", "Rollout", "CronJob", "Job", "Pod":
		return true
	}
	return false
}

// covered is the verdict an object takes from its owner: ok is false where the object says for itself.
func (in appStatusInput) covered(owner *gitops.Owner) (appVerdict, bool) {
	if owner == nil || !statusKind(owner.Group, owner.Kind) {
		return appVerdict{}, false
	}
	if owner.Group == "apps" && owner.Kind == "ReplicaSet" {
		// a ReplicaSet with an owner was resolved to that owner; one without says nothing for its pods
		if !in.read(owner.Group, owner.Kind, owner.Namespace) {
			return appVerdict{Level: appUnknown, Status: owner.Kind + appNotReadSuffix}, true
		}
		if in.there(*owner) {
			return appVerdict{}, false
		}
		return appVerdict{}, true
	}
	if in.there(*owner) {
		return appVerdict{}, true
	}
	if !in.read(owner.Group, owner.Kind, owner.Namespace) {
		return appVerdict{Level: appUnknown, Status: owner.Kind + appNotReadSuffix}, true
	}
	return appVerdict{}, true // the owner is being deleted, or was made after it was read
}

// appPodsSum is the pods of one owner added up, the fields its status reads.
type appPodsSum struct {
	Unfinished, Stuck, Errored, Prepared, Old int
	GoodAt                                    int64
	ErroredPod                                appErrored
}

// appStatuses is the verdict of each workload and of each pod group.
func appStatuses(workloads []*appWorkload, pods []*appPodGroup, there func(gitops.Owner) bool,
	read func(group, kind, namespace string) bool) ([]appVerdict, []appVerdict) {
	in := appStatusInput{read: read, there: there}
	// what a CronJob's Jobs and an owner's later tries say
	jobsOf := map[gitops.Owner][]*appWorkload{}
	succeededAfter := map[gitops.Owner]time.Time{} // the newest made of an owner's succeeded Jobs
	for _, j := range workloads {
		if j.Kind != "Job" || j.ControlledBy == nil {
			continue
		}
		owner := *j.ControlledBy
		jobsOf[owner] = append(jobsOf[owner], j)
		if jobSucceeded(j.Status) && j.Created.After(succeededAfter[owner]) {
			succeededAfter[owner] = j.Created
		}
	}
	// the pods of each owner
	podsOf := map[gitops.Owner]*appPodsSum{}
	for i := range pods {
		g := pods[i]
		if g.Owner == nil {
			continue
		}
		sum := podsOf[*g.Owner]
		if sum == nil {
			sum = &appPodsSum{}
			podsOf[*g.Owner] = sum
		}
		sum.Unfinished += g.Unfinished
		sum.Stuck += g.Stuck
		sum.Errored += g.Errored
		sum.Prepared += g.Prepared
		sum.Old += g.Old
		sum.GoodAt = max(sum.GoodAt, g.GoodAt)
		sum.ErroredPod = sum.ErroredPod.newer(g.ErroredPod)
	}

	out := make([]appVerdict, len(workloads))
	for i, w := range workloads {
		switch {
		case replicatedKind(w.Group, w.Kind):
			out[i] = in.replicated(w, podsOf[w.Owner]).withPod(w.Status, podsOf[w.Owner])
		case w.Kind == "CronJob":
			out[i] = in.cronJob(w, jobsOf[w.Owner], podsOf, succeededAfter[w.Owner])
		case w.Kind == "Job":
			if v, ok := in.covered(w.ControlledBy); ok {
				out[i] = v
				break
			}
			switch {
			case w.Status == "Suspended":
				out[i] = appVerdict{Stopped: appSuspended}
			case w.Status == "Running":
				out[i] = in.runningJob(w, podsOf[w.Owner])
			default:
				out[i] = appVerdict{Level: levelOfHealth(workloadHealth(w.Status)), Status: w.Status, Done: jobSucceeded(w.Status)}.withPod(w.Status, podsOf[w.Owner])
			}
			if w.ControlledBy != nil && jobFailed(w.Status) && !w.Ended.IsZero() && !succeededAfter[*w.ControlledBy].Before(w.Ended) {
				out[i] = appVerdict{}
			}
		}
	}

	groups := make([]appVerdict, len(pods))
	for i := range pods {
		g := pods[i]
		// Failed pods a later pod of the same owner has made up for are not counted
		madeUp := g.FailedCount > 0 && !g.Untimed && g.Owner != nil && podsOf[*g.Owner].GoodAt >= g.FailedAt
		v, ok := in.covered(g.Owner)
		if ok && v.Level == appUnknown {
			v.Name = g.Name
		}
		if !ok {
			v = appVerdict{Level: g.Level, Status: g.Reason, Name: g.Worst, Done: g.Unfinished == 0}
			if g.FailedCount > 0 && !madeUp && v.Level < appError {
				v = appVerdict{Level: appError, Status: g.Ground, Name: g.Failed}
			}
		}
		if madeUp {
			v.Past, v.PastErrors = g.FailedCount, g.FailedErrors
		}
		groups[i] = v
	}
	return out, groups
}

// withPod adds why where v says only the workload's own word ("Failed"): the word of its failing pods, of those not
// ended. A word that is already a pod's, and a level that is no trouble, take none.
func (v appVerdict) withPod(own string, pods *appPodsSum) appVerdict {
	if (v.Level == appError || v.Level == appWarning) && v.Status == own && pods != nil && pods.ErroredPod.Word != own {
		v.PodStatus = pods.ErroredPod.Word
	}
	return v
}

func jobSucceeded(status string) bool { return status == "Complete" || status == "SuccessCriteriaMet" }
func jobFailed(status string) bool    { return status == "Failed" || status == "FailureTarget" }

func levelOfHealth(health string) appLevel {
	switch health {
	case "ok":
		return appHealthy
	case "warn":
		return appWarning
	case "error":
		return appError
	}
	return appNotCounted
}

// runningJob is a Job that has not ended, by its pods: a Job whose pods all fail to start never ends, and one that can
// make none waits without a pod.
func (in appStatusInput) runningJob(j *appWorkload, pods *appPodsSum) appVerdict {
	switch {
	case !in.read("", "Pod", j.Namespace):
	case pods != nil && pods.Unfinished > 0 && pods.Errored == pods.Unfinished:
		return appVerdict{Level: appError, Status: pods.ErroredPod.Word}
	case pods != nil && pods.Unfinished > 0 && pods.Prepared == 0 && pods.Old == pods.Unfinished:
		return appVerdict{Level: appWarning, Status: appPodsNotReady}
	case (pods == nil || pods.Unfinished == 0) && j.Stale:
		return appVerdict{Level: appWarning, Status: appPodsNotReady}
	}
	return appVerdict{Level: appHealthy, Status: "Running"}
}

// replicated is a workload with a wanted number of pods.
func (in appStatusInput) replicated(w *appWorkload, pods *appPodsSum) appVerdict {
	if w.Desired == 0 {
		if w.Kind == "DaemonSet" {
			return appVerdict{Stopped: appNoNodes}
		}
		return appVerdict{Stopped: appScaledToZero}
	}
	v := appVerdict{Level: levelOfHealth(workloadHealth(w.Status)), Status: w.Status}
	if w.Kind == "Rollout" {
		// workloadHealth draws "Degraded" as a warning (a StatefulSet's); a Rollout's is a failure
		switch gitops.RolloutStage(w.Status) {
		case gitops.StageOK:
			v.Level = appHealthy
		case gitops.StageWarning:
			v.Level = appWarning
		case gitops.StageCritical:
			return appVerdict{Level: appError, Status: w.Status}
		default:
			return appVerdict{Level: appUnknown, Status: w.Status}
		}
	}
	if w.Available > 0 || w.Status == "Failed" {
		return v
	}
	podsRead := in.read("", "Pod", w.Namespace)
	// a Deployment's and a Rollout's pods are found through their ReplicaSets
	lost := (pods == nil || pods.Unfinished == 0) && (w.Kind == "Deployment" || w.Kind == "Rollout") &&
		!in.read("apps", "ReplicaSet", w.Namespace)
	switch {
	case w.Behind || podsRead && pods != nil && pods.Unfinished > 0 && pods.Stuck == 0:
		v.Level = appWarning
		if w.Status != "Paused" {
			v.Status = appProgressing
		}
	case !podsRead || lost:
		v.Level, v.Status = appWarning, appPodsNotRead
	default:
		// the list's word ("Progressing", or "Available" where every replica may be unavailable) would not say it
		v.Level, v.Status = appError, appUnavailable
		if pods != nil && pods.Errored > 0 && pods.ErroredPod.Word != "" {
			v.Status = pods.ErroredPod.Word
		}
	}
	return v
}

// cronJob reads a CronJob's two times, its Jobs that are kept and the pods of the ones running. succeeded is when the
// newest of its succeeded Jobs was made.
func (in appStatusInput) cronJob(c *appWorkload, jobs []*appWorkload, podsOf map[gitops.Owner]*appPodsSum, succeeded time.Time) appVerdict {
	switch {
	case c.Suspended:
		return appVerdict{Stopped: appSuspended}
	case c.LastScheduled.IsZero():
		return appVerdict{}
	}
	// the controller names the Job of a schedule by the minute of it
	lastName := c.Name + "-" + strconv.FormatInt(c.LastScheduled.Unix()/60, 10)
	var last, previous, lastGood *appWorkload // previous: the newest made ended Job but the last run's, not made by hand
	var running appVerdict
	var runningMade time.Time // of the Job running is of
	// the failed Jobs kept; the history limit counts those made by hand with the scheduled ones
	var failed int32
	var firstStarted time.Time // the earliest start written among them
	for _, j := range jobs {
		if jobFailed(j.Status) {
			failed++
			if !j.Started.IsZero() && (firstStarted.IsZero() || j.Started.Before(firstStarted)) {
				firstStarted = j.Started
			}
		}
		ended := jobSucceeded(j.Status) || jobFailed(j.Status)
		if !ended && j.Status != "Suspended" {
			// the worst, and of those the newest made
			v := in.runningJob(j, podsOf[j.Owner])
			if v.Level > appHealthy && (v.Level > running.Level || v.Level == running.Level && j.Created.After(runningMade)) {
				running, runningMade = v, j.Created
				running.Name = j.Name
			}
		}
		if jobSucceeded(j.Status) && j.Ended.Equal(c.LastSuccess) {
			lastGood = j
		}
		switch {
		case j.Name == lastName:
			last = j
		case ended && !j.Manual && (previous == nil || j.Created.After(previous.Created)):
			previous = j
		}
	}
	limit := int32(1)
	if c.FailedLimit != nil {
		limit = *c.FailedLimit
	}
	// a scheduled run's failure may have been removed for this one: by a Replace or a limit of 0, or pushed out by
	// failures kept. The controller removes the earliest started first, those without a start last, so a success made
	// after the earliest start kept answers for one pushed out; with no start kept nothing does.
	removed := c.Replaces || limit == 0 || failed >= limit && (firstStarted.IsZero() || !succeeded.After(firstStarted))
	verdict := in.lastRun(c, last, previous, lastGood, lastName, succeeded, removed)
	if running.Level >= verdict.Level {
		return running
	}
	return verdict
}

// lastRun is what the run of the last schedule says.
func (in appStatusInput) lastRun(c, last, previous, lastGood *appWorkload, lastName string, succeeded time.Time, removed bool) appVerdict {
	healthy := appVerdict{Level: appHealthy}
	hasSucceeded := !c.LastSuccess.IsZero()
	// failure is what a failed run says; retried: a Job made after it succeeded
	failure := func(run *appWorkload, notKept string) (v appVerdict, retried bool) {
		switch {
		case succeeded.After(run.Created):
			return appVerdict{}, true
		case !hasSucceeded || c.LastSuccess.Before(run.Ended) || lastGood != nil:
			return appVerdict{Level: appError, Status: appLastRunNotSucceeded}, false
		}
		return appVerdict{Level: appUnknown, Status: notKept}, false
	}
	switch {
	case last != nil && jobSucceeded(last.Status):
		return healthy
	case last != nil && jobFailed(last.Status):
		if v, retried := failure(last, appResultNotKept); !retried {
			return v
		}
		return healthy
	case last != nil || slices.Contains(c.Active, lastName):
		if previous != nil && jobFailed(previous.Status) {
			if v, retried := failure(previous, appPreviousNotKept); !retried {
				return v
			}
		}
		switch {
		case removed || c.Expires && lastGood == nil:
			return appVerdict{Level: appUnknown, Status: appPreviousNotKept}
		case hasSucceeded:
			return healthy
		}
		return appVerdict{}
	case !hasSucceeded || c.LastSuccess.Before(c.LastScheduled):
		return appVerdict{Level: appError, Status: appLastRunNotSucceeded}
	case lastGood != nil && lastGood.Created.Before(c.LastScheduled):
		return appVerdict{Level: appUnknown, Status: appResultNotKept}
	}
	return healthy
}
