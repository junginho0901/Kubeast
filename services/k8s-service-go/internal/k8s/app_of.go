// app_of.go finds the application of each of a set of objects: an object's own marks (pkg/gitops) and what it takes
// from the object it points to. It knows nothing of the resource graph, so any reader of objects can fill it.

package k8s

import (
	"slices"
	"strings"
	"time"

	autoscalingv2 "k8s.io/api/autoscaling/v2"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// appObject is one object as the index reads it.
type appObject struct {
	gitops.Object
	marks    *rgMarks          // of an object read for the applications, in place of its Annotations
	owners   []gitops.Owner    // the controller first
	template map[string]string // a workload's pod template labels
	target   *gitops.Owner     // an HPA's workload, a PV's claim: asked after the exact marks, before the labels
	claims   []string          // a StatefulSet's volumeClaimTemplates names: the index finds a claim's set by them
	created  time.Time         // for a list that names the object; the index does not read it
}

// gitopsObject is o as pkg/gitops reads it, its marks written into buf as the annotations they stand for; a nil buf is
// made. pkg/gitops keeps no map it is given, so one buf serves object after object.
func (o appObject) gitopsObject(track string, buf map[string]string) gitops.Object {
	out := o.Object
	if o.marks == nil {
		return out
	}
	if track == "" {
		track = gitops.DefaultTrackingAnnotation
	}
	if buf == nil {
		buf = make(map[string]string, 4)
	}
	clear(buf)
	buf[track], buf[rgInstallationAnnotation] = o.marks.tracking, o.marks.installation
	buf[rgHelmNameAnnotation], buf[rgHelmNamespaceAnnotation] = o.marks.helmName, o.marks.helmNamespace
	out.Annotations = buf
	return out
}

type appAnswer uint8

const (
	appFound appAnswer = iota
	appNone
	appNotRead // the object that would say was not read
)

type appIndex struct {
	cfg    gitops.Config
	read   func(group, kind, namespace string) bool
	at     map[gitops.Owner]int // the line of each owner
	lines  []appLine
	apps   []gitops.App // each application once
	appAt  map[gitops.App]int32
	claims map[string]string // namespace/template-statefulset → statefulset
	// unsure reports a claim made since the StatefulSets were read; nil: none is asked about
	unsure func(appObject) bool
	marks  map[string]string // gitopsObject's buf
}

// appLine is what the index holds of one owner.
type appLine struct {
	o      *appObject // nil for one only answered; the index never writes to it
	app    int32      // in appIndex.apps, where known
	answer appAnswer
	known  bool // answer is kept
	read   bool // o was added: it is not only said by put
}

type appResult struct {
	app    gitops.App
	answer appAnswer
}

// newAppIndex: read reports whether the objects of a kind were read in a namespace (empty for a kind without one).
func newAppIndex(cfg gitops.Config, read func(group, kind, namespace string) bool) *appIndex {
	return &appIndex{cfg: cfg, read: read, at: map[gitops.Owner]int{}, appAt: map[gitops.App]int32{}, claims: map[string]string{},
		marks: map[string]string{}}
}

func appObjectKey(o appObject) gitops.Owner {
	return gitops.Owner{Group: o.Group, Kind: o.Kind, Namespace: o.Namespace, Name: o.Name}
}

// reserve makes room for n more.
func (x *appIndex) reserve(n int) {
	if len(x.lines) == 0 {
		x.at = make(map[gitops.Owner]int, n)
	}
	x.lines = slices.Grow(x.lines, n)
}

// line is where owner's line is, a new one where it has none.
func (x *appIndex) line(owner gitops.Owner) int {
	i, ok := x.at[owner]
	if !ok {
		i = len(x.lines)
		x.lines = append(x.lines, appLine{})
		x.at[owner] = i
	}
	return i
}

// object is the object added or put for owner.
func (x *appIndex) object(owner gitops.Owner) (*appObject, bool) {
	i, ok := x.at[owner]
	if !ok || x.lines[i].o == nil {
		return nil, false
	}
	return x.lines[i].o, true
}

// wasRead says whether owner's object was added.
func (x *appIndex) wasRead(owner gitops.Owner) bool {
	i, ok := x.at[owner]
	return ok && x.lines[i].read
}

func (x *appIndex) keep(i int, r appResult) {
	n, ok := x.appAt[r.app]
	if !ok {
		n = int32(len(x.apps))
		x.apps = append(x.apps, r.app)
		x.appAt[r.app] = n
	}
	x.lines[i].app, x.lines[i].answer, x.lines[i].known = n, r.answer, true
}

func (x *appIndex) add(o appObject) { x.addAt(&o) }

// addAt is add of an object that is not copied.
func (x *appIndex) addAt(o *appObject) {
	i := x.line(appObjectKey(*o))
	x.lines[i].o, x.lines[i].read = o, true
	for _, template := range o.claims {
		key := o.Namespace + "/" + template + "-" + o.Name
		if other, ok := x.claims[key]; !ok || o.Name < other {
			x.claims[key] = o.Name
		}
	}
}

// put says the answer of an owner whose object is not held, so that what points to it takes it.
func (x *appIndex) put(owner gitops.Owner, app gitops.App, answer appAnswer) {
	i := x.line(owner)
	x.lines[i].o = &appObject{Object: gitops.Object{Group: owner.Group, Kind: owner.Kind, Namespace: owner.Namespace, Name: owner.Name}}
	x.keep(i, appResult{app, answer})
}

// owners is the owners of o; a claim without one has the StatefulSet that made it, being named
// "<template>-<statefulset>-<number>".
func (x *appIndex) owners(o appObject) []gitops.Owner {
	if len(o.owners) > 0 || o.Group != "" || o.Kind != "PersistentVolumeClaim" {
		return o.owners
	}
	if stem, ok := cutOrdinal(o.Name); ok {
		if set, ok := x.claims[o.Namespace+"/"+stem]; ok {
			return []gitops.Owner{{Group: "apps", Kind: "StatefulSet", Namespace: o.Namespace, Name: set}}
		}
	}
	return nil
}

// earlierApp is whichever of two applications of one key was named by the earlier step; nil is none.
func earlierApp(a, b *gitops.App) *gitops.App {
	if a == nil || (b != nil && b.Step < a.Step) {
		return b
	}
	return a
}

func (x *appIndex) app(o appObject) (gitops.App, appAnswer) {
	r, _ := x.resolve(o, map[gitops.Owner]bool{})
	return r.app, r.answer
}

// appOnce is app without keeping o's own answer; what o points to keeps its.
func (x *appIndex) appOnce(o appObject) (gitops.App, appAnswer) {
	key := appObjectKey(o)
	if i, ok := x.at[key]; ok && x.lines[i].known {
		return x.apps[x.lines[i].app], x.lines[i].answer
	}
	r, _ := x.decide(o, map[gitops.Owner]bool{key: true})
	return r.app, r.answer
}

// resolve also reports that a chain came back to itself on the way: such an answer depends on where it was entered,
// so it is not kept.
func (x *appIndex) resolve(o appObject, path map[gitops.Owner]bool) (appResult, bool) {
	key := appObjectKey(o)
	if i, ok := x.at[key]; ok && x.lines[i].known {
		return appResult{x.apps[x.lines[i].app], x.lines[i].answer}, false
	}
	path[key] = true
	defer delete(path, key)
	r, looped := x.decide(o, path)
	if !looped {
		x.keep(x.line(key), r)
	}
	return r, looped
}

func (x *appIndex) decide(o appObject, path map[gitops.Owner]bool) (appResult, bool) {
	found := func(a gitops.App) appResult { return appResult{a, appFound} }
	if a, ok := x.cfg.SelfApp(x.gitopsObject(o)); ok {
		return found(a), false
	}
	owners := x.owners(o)
	var unread []gitops.Owner
	for _, p := range owners {
		if _, ok := x.object(p); !ok && !x.read(p.Group, p.Kind, p.Namespace) {
			unread = append(unread, p)
		}
	}
	// what the object it points to answers; appNone also where there is none
	pointed, looped := appResult{answer: appNone}, false
	ask := func(p gitops.Owner) {
		next, ok := x.object(p)
		switch {
		case path[p]:
			looped = true
		case ok:
			pointed, looped = x.resolve(*next, path)
		case !x.read(p.Group, p.Kind, p.Namespace):
			pointed.answer = appNotRead
		}
	}
	if o.target == nil {
		if len(owners) > 0 {
			ask(owners[0])
			if pointed.answer == appFound {
				return pointed, looped
			}
		}
		if a, ok := x.cfg.MarkedApp(x.gitopsObject(o), unread); ok {
			return found(a), looped
		}
	} else {
		if a, ok := x.cfg.MarkedApp(x.gitopsObject(o), unread); ok {
			return found(a), false
		}
		ask(*o.target)
		if pointed.answer == appFound {
			return pointed, looped
		}
		// an HPA whose workload was read says what the workload says
		if _, ok := x.object(*o.target); ok && o.Kind == "HorizontalPodAutoscaler" {
			return pointed, looped
		}
	}
	if a, ok := gitops.LabelApp(o.Object, o.template); ok {
		return found(a), looped
	}
	if pointed.answer == appNotRead || x.claimOfUnreadSet(o) {
		return appResult{answer: appNotRead}, looped
	}
	return appResult{answer: appNone}, looped
}

func (x *appIndex) gitopsObject(o appObject) gitops.Object {
	return o.gitopsObject(x.cfg.TrackingAnnotation, x.marks)
}

// claimOfUnreadSet: a claim named like a StatefulSet's whose set may not be known: the StatefulSets of its namespace
// were not read, or it may have been made since they were.
func (x *appIndex) claimOfUnreadSet(o appObject) bool {
	if o.Group != "" || o.Kind != "PersistentVolumeClaim" || len(o.owners) > 0 {
		return false
	}
	_, ok := cutOrdinal(o.Name)
	return ok && (!x.read("apps", "StatefulSet", o.Namespace) || x.unsure != nil && len(x.owners(o)) == 0 && x.unsure(o))
}

// label is the value of key on the object, or on the nearest one along what it points to. Templates are not read.
func (x *appIndex) label(o appObject, key string) (string, appAnswer) {
	seen := map[gitops.Owner]bool{}
	for {
		if v := o.Labels[key]; v != "" {
			return v, appFound
		}
		seen[appObjectKey(o)] = true
		var p gitops.Owner
		owners := x.owners(o)
		switch {
		case o.target != nil:
			p = *o.target
		case len(owners) > 0:
			p = owners[0]
		case x.claimOfUnreadSet(o):
			return "", appNotRead
		default:
			return "", appNone
		}
		next, ok := x.object(p)
		switch {
		case seen[p]:
			return "", appNone
		case ok:
			o = *next
		case !x.read(p.Group, p.Kind, p.Namespace):
			return "", appNotRead
		default:
			return "", appNone
		}
	}
}

// appOwner names the object of an ownerReference or a like reference of an object in namespace.
func appOwner(apiVersion, kind, namespace, name string) gitops.Owner {
	gv, err := schema.ParseGroupVersion(apiVersion)
	if err != nil {
		gv = schema.GroupVersion{Group: apiVersion}
	}
	return gitops.Owner{Group: gv.Group, Kind: kind, Namespace: namespace, Name: name}
}

// appOwners keeps the owners that can belong to an application, the controller first. A Node, which owns its static
// pods, belongs to none.
func appOwners(namespace string, refs []metav1.OwnerReference) []gitops.Owner {
	var out []gitops.Owner
	for _, ref := range refs {
		o := appOwner(ref.APIVersion, ref.Kind, namespace, ref.Name)
		if o.Group == "" && o.Kind == "Node" {
			continue
		}
		if ref.Controller != nil && *ref.Controller {
			out = slices.Insert(out, 0, o)
		} else {
			out = append(out, o)
		}
	}
	return out
}

func appObjectOf(group, kind string, m *metav1.ObjectMeta) appObject {
	return appObject{
		Object: gitops.Object{Group: group, Kind: kind, Namespace: m.Namespace, Name: m.Name, Annotations: m.Annotations, Labels: m.Labels},
		owners: appOwners(m.Namespace, m.OwnerReferences),
	}
}

// cronJobTemplate is the labels a CronJob is named by when it has none of its own: its pods', else its jobs'. What
// says Helm made either of them is kept.
func cronJobTemplate(c *batchv1.CronJob) map[string]string {
	pod, job := c.Spec.JobTemplate.Spec.Template.Labels, c.Spec.JobTemplate.Labels
	chosen, other := pod, job
	if !gitops.HasAppLabels(pod) {
		chosen, other = job, pod
	}
	out := map[string]string{}
	for _, k := range []string{"app.kubernetes.io/managed-by", "helm.sh/chart"} {
		if v := other[k]; v == "Helm" || (k == "helm.sh/chart" && v != "") {
			out[k] = v
		}
	}
	for k, v := range chosen {
		out[k] = v
	}
	return out
}

func hpaAppObject(h *autoscalingv2.HorizontalPodAutoscaler) appObject {
	o := appObjectOf("autoscaling", "HorizontalPodAutoscaler", &h.ObjectMeta)
	ref := h.Spec.ScaleTargetRef
	apiVersion := ref.APIVersion
	if apiVersion == "" && (ref.Kind == "Deployment" || ref.Kind == "StatefulSet" || ref.Kind == "ReplicaSet") {
		apiVersion = "apps/v1"
	}
	target := appOwner(apiVersion, ref.Kind, h.Namespace, ref.Name)
	o.target = &target
	return o
}

func pvAppObject(pv *corev1.PersistentVolume) appObject {
	o := appObjectOf("", "PersistentVolume", &pv.ObjectMeta)
	if c := pv.Spec.ClaimRef; c != nil {
		o.target = &gitops.Owner{Kind: "PersistentVolumeClaim", Namespace: c.Namespace, Name: c.Name}
	}
	return o
}

// An EndpointSlice points to the Service its label names.
func endpointSliceAppObject(e *discoveryv1.EndpointSlice) appObject {
	o := appObjectOf("discovery.k8s.io", "EndpointSlice", &e.ObjectMeta)
	if svc := e.Labels[discoveryv1.LabelServiceName]; svc != "" {
		o.owners = []gitops.Owner{{Kind: "Service", Namespace: e.Namespace, Name: svc}}
	}
	return o
}

// cutOrdinal is name without its trailing "-<number>".
func cutOrdinal(name string) (string, bool) {
	i := strings.LastIndexByte(name, '-')
	if i < 0 || i == len(name)-1 || strings.Trim(name[i+1:], "0123456789") != "" {
		return "", false
	}
	return name[:i], true
}
