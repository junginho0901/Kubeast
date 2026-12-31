// applications_objects.go answers one application's own screen: the list's reads and rules (applications.go), and the
// other kinds that can belong to an application, as metadata only. What is read does not depend on the application
// asked for, so an application that is not there and one the caller may not see are answered alike.

package k8s

import (
	"cmp"
	"context"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"

	autoscalingv2 "k8s.io/api/autoscaling/v2"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// appObjectsListed is the most objects of one kind an application's screen names.
const appObjectsListed = 200

// appNamespaceLists: with more namespaces chosen than this, a kind is read in one list of the cluster.
const appNamespaceLists = 10

// appDetailKindNames is the kinds read beside the list's.
var appDetailKindNames = []string{"HorizontalPodAutoscaler", "PodDisruptionBudget", "NetworkPolicy", "Gateway",
	"HTTPRoute", "GRPCRoute", "ConfigMap", "Secret", "ServiceAccount", "Role", "RoleBinding", "PersistentVolume",
	"StorageClass", "IngressClass", "GatewayClass", "ClusterRole", "ClusterRoleBinding", "ValidatingWebhookConfiguration",
	"MutatingWebhookConfiguration", "PriorityClass", "CustomResourceDefinition", "Namespace"}

// keepHistoryLabels keeps the two labels a Secret of Helm's release history is told by.
func keepHistoryLabels(o *appObject, m *metav1.ObjectMeta) {
	for _, k := range []string{"owner", "name"} {
		if v := m.Labels[k]; v != "" {
			if o.Labels == nil {
				o.Labels = map[string]string{}
			}
			o.Labels[k] = v
		}
	}
}

// ApplicationObject is one object of an application. A Secret is its name only, as every other kind here is.
type ApplicationObject struct {
	Group     string `json:"group,omitempty"`
	Kind      string `json:"kind"`
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
	State     string `json:"state,omitempty"`   // of an object with a status
	Status    string `json:"status,omitempty"`  // the status's words
	Stopped   string `json:"stopped,omitempty"` // why it asks nothing
	Created   string `json:"created,omitempty"`
	// of a CronJob: its last schedule, its last success, the newest of its failed Jobs that is kept and a running one
	LastScheduled string `json:"last_scheduled,omitempty"`
	LastSuccess   string `json:"last_success,omitempty"`
	FailedJob     string `json:"failed_job,omitempty"`
	FailedAt      string `json:"failed_at,omitempty"` // when failed_job failed
	StuckJob      string `json:"stuck_job,omitempty"` // the running Job the status is of
	ended         bool   // a Pod in phase Failed or Succeeded: not wanted to run any more
}

// ApplicationObjects is one application and its objects. The head (name to stopped) is empty where no object of the
// key was read.
type ApplicationObjects struct {
	Key          string         `json:"key"`
	Name         string         `json:"name,omitempty"`
	Namespace    string         `json:"namespace,omitempty"`
	Source       string         `json:"source,omitempty"`
	Installation string         `json:"installation,omitempty"`
	Status       string         `json:"status,omitempty"`
	Reason       *AppObjectRef  `json:"reason,omitempty"`
	Stopped      []AppObjectRef `json:"stopped,omitempty"`
	StoppedTotal int            `json:"stopped_total,omitempty"`
	Namespaces   []string       `json:"namespaces"` // where its objects are

	Objects   []ApplicationObject `json:"objects"`
	Counts    map[string]int      `json:"counts"`
	Total     int                 `json:"total"`
	PodsTotal int                 `json:"pods_total"`

	SearchedNamespaces  []string         `json:"searched_namespaces"` // none: every namespace
	LimitedToNamespaces bool             `json:"limited_to_namespaces"`
	ClusterScopedRead   bool             `json:"cluster_scoped_read"`
	KindsNotRead        []AppKindNotRead `json:"kinds_not_read"`
	NotTold             int              `json:"not_told"` // objects whose application could not be told
	ReadAt              string           `json:"read_at"`
}

// appDetail is what readApplications keeps for one application's screen. A nil one keeps nothing.
type appDetail struct {
	key           string
	objects, pods []ApplicationObject
	searched      []string
	added         string // the namespace searched only because the key is written with it
	clusterScoped bool
}

func (d *appDetail) add(key string, o appObject, v appVerdict) {
	if d == nil || key != d.key {
		return
	}
	// a CronJob's Jobs are its runs, not the application's parts
	if o.Kind == "Job" && madeByCronJob(o) {
		return
	}
	item := ApplicationObject{Group: o.Group, Kind: o.Kind, Namespace: o.Namespace, Name: o.Name, Status: v.Status,
		Stopped: v.Stopped, Created: appCreated(o.created)}
	if o.Kind == "CronJob" {
		item.StuckJob = v.Name
	}
	if v.Level != appNotCounted {
		item.State = appLevelNames[v.Level]
	}
	d.objects = append(d.objects, item)
}

// runs says what a CronJob's line says of its runs.
func (d *appDetail) runs(workloads []*appWorkload) {
	own, failed := map[gitops.Owner]*appWorkload{}, map[gitops.Owner]*appWorkload{}
	for _, w := range workloads {
		if w.Kind == "CronJob" {
			own[w.Owner] = w
		}
		if w.ControlledBy != nil && jobFailed(w.Status) {
			if f := failed[*w.ControlledBy]; f == nil || w.Created.After(f.Created) {
				failed[*w.ControlledBy] = w
			}
		}
	}
	for i := range d.objects {
		o := &d.objects[i]
		if o.Group != "batch" || o.Kind != "CronJob" {
			continue
		}
		cronJob := gitops.Owner{Group: o.Group, Kind: o.Kind, Namespace: o.Namespace, Name: o.Name}
		if w := own[cronJob]; w != nil {
			o.LastScheduled, o.LastSuccess = appCreated(w.LastScheduled), appCreated(w.LastSuccess)
		}
		if f := failed[cronJob]; f != nil {
			o.FailedJob, o.FailedAt = f.Name, appCreated(f.Ended)
		}
	}
}

// appPodState is a pod's health in the words of an object's state.
func appPodState(health uint8) string {
	switch health {
	case podHealthWarn:
		return appLevelNames[appWarning]
	case podHealthError:
		return appLevelNames[appError]
	}
	return appLevelNames[appHealthy]
}

// volumeAlone is o, a volume, without the claim it is bound to; named reports that its own marks or labels name an
// application.
func (s *Service) volumeAlone(o appObject) (alone appObject, named bool) {
	o.target = nil
	obj := o.gitopsObject(s.gitops.TrackingAnnotation, nil)
	_, self := s.gitops.SelfApp(obj)
	_, marked := s.gitops.MarkedApp(obj, nil)
	_, labelled := gitops.LabelApp(obj, nil)
	return o, self || marked || labelled
}

// volumesWithout is objects as a search without namespace keeps them: a volume bound to a claim there stands alone.
func (s *Service) volumesWithout(objects []*appObject, namespace string) []*appObject {
	out := objects[:0]
	for _, o := range objects {
		if o.Kind == "PersistentVolume" && o.target != nil && o.target.Namespace == namespace {
			alone, named := s.volumeAlone(*o)
			if !named {
				continue
			}
			o = &alone
		}
		out = append(out, o)
	}
	return out
}

func madeByCronJob(o appObject) bool {
	return len(o.owners) > 0 && o.owners[0].Group == "batch" && o.owners[0].Kind == "CronJob"
}

func appListKind(kind string) bool {
	switch kind {
	case "Deployment", "StatefulSet", "DaemonSet", "Rollout", "CronJob", "Job", "Service", "Ingress", "PersistentVolumeClaim":
		return true
	}
	return false
}

func appCreated(t time.Time) string {
	if t.IsZero() || t.Unix() == 0 {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// appKeyNamespace is the namespace a key is written with: "<namespace>/<name>". An Argo CD key
// ("argocd/<app>/<installation>") names none.
func appKeyNamespace(key string) string {
	parts := strings.Split(key, "/")
	if len(parts) != 2 {
		return ""
	}
	namespace, err := url.PathUnescape(parts[0])
	if err != nil {
		return ""
	}
	return namespace
}

// GetApplicationObjects answers what the caller may see. namespaces chooses where to search (none: every one the
// caller may see); the namespace the key is written with is searched too, where the caller may see it.
func (s *Service) GetApplicationObjects(ctx context.Context, key string, namespaces []string, refresh bool) (*ApplicationObjects, error) {
	if key == "" {
		return nil, badInput("app is required")
	}
	chosen := sortedNames(namespaces)
	if _, err := callerNamespacesIn(ctx, chosen); err != nil {
		return nil, err
	}
	added := ""
	if ns := appKeyNamespace(key); ns != "" && len(chosen) > 0 && inCallerScope(ctx, ns) && !slices.Contains(chosen, ns) {
		chosen = sortedNames(append(slices.Clone(chosen), ns))
		added = ns
	}
	detail := &appDetail{key: key, added: added}
	list, err := s.readApplications(ctx, chosen, detail, refresh)
	if err != nil {
		return nil, err
	}
	return detail.answer(list), nil
}

func (d *appDetail) answer(list *ApplicationList) *ApplicationObjects {
	out := &ApplicationObjects{Key: d.key, Namespaces: []string{}, Objects: []ApplicationObject{}, Counts: map[string]int{},
		SearchedNamespaces: append([]string{}, d.searched...), LimitedToNamespaces: list.LimitedToNamespaces,
		ClusterScopedRead: d.clusterScoped, KindsNotRead: list.KindsNotRead, ReadAt: list.ReadAt}
	for _, n := range list.NotRead {
		out.NotTold += n
	}
	for _, row := range list.Applications {
		if row.Key != d.key {
			continue
		}
		out.Name, out.Namespace, out.Source, out.Installation = row.Name, row.Namespace, row.Source, row.Installation
		out.Status, out.Reason, out.Stopped, out.StoppedTotal = row.Status, row.Reason, row.Stopped, row.StoppedTotal
		out.Namespaces = row.Namespaces
	}
	order := func(a, b ApplicationObject) int {
		return cmp.Or(cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Name, b.Name))
	}
	slices.SortFunc(d.objects, order)
	slices.SortFunc(d.pods, order)
	out.PodsTotal = len(d.pods)
	out.Total = len(d.objects) + len(d.pods)
	for _, o := range d.objects {
		out.Counts[o.Kind]++
	}
	if len(d.pods) > 0 {
		out.Counts["Pod"] = len(d.pods)
	}
	out.Objects = appendListed(appendListed(out.Objects, d.objects, nil), d.pods, out.Reason)
	return out
}

// appEndedFirst is how many ended Pods in error a cut list has before the warnings of those still wanted to run.
const appEndedFirst = 20

// appendListed appends of each kind, in objects sorted by kind, at most appObjectsListed. A kind that is cut has those
// with a problem first, so that they stay: the errors of the unfinished, appEndedFirst of the ended ones' (why, the
// reason's object, first of its like), the warnings of the unfinished, the other ended errors, the ended warnings.
// Counts and statuses are made before this.
func appendListed(out, objects []ApplicationObject, why *AppObjectRef) []ApplicationObject {
	problem := func(o ApplicationObject) int {
		rank := 0
		if o.ended {
			rank = 1
		}
		switch o.State {
		case appLevelNames[appError]:
			return rank
		case appLevelNames[appWarning]:
			return rank + 2
		}
		return 4
	}
	other := func(o ApplicationObject) int {
		if why != nil && o.Kind == why.Kind && o.Namespace == why.Namespace && o.Name == why.Name {
			return 0
		}
		return 1
	}
	for len(objects) > 0 {
		n := 1
		for n < len(objects) && objects[n].Kind == objects[0].Kind {
			n++
		}
		kind := objects[:n]
		if n > appObjectsListed {
			slices.SortStableFunc(kind, func(a, b ApplicationObject) int {
				return cmp.Or(cmp.Compare(problem(a), problem(b)), cmp.Compare(other(a), other(b)))
			})
			from := func(rank int) int {
				i, _ := slices.BinarySearchFunc(kind, rank, func(o ApplicationObject, r int) int { return cmp.Compare(problem(o), r) })
				return i
			}
			// the ended errors over appEndedFirst change places with the warnings behind them
			if over, warnings, rest := from(1)+appEndedFirst, from(2), from(3); over < warnings {
				copy(kind[over:rest], slices.Concat(kind[warnings:rest], kind[over:warnings]))
			}
			kind = kind[:appObjectsListed]
		}
		out, objects = append(out, kind...), objects[n:]
	}
	return out
}

// readAppDetailKinds reads the kinds beside the list's: the namespaced ones where the search goes, the cluster's own
// only for a caller not limited to namespaces. A kind with more objects than appObjectCap is not read.
func (s *Service) readAppDetailKinds(ctx context.Context, cs kubernetes.Interface, r *appRead, targets []string,
	searched func(string) bool) ([]appKind, error) {
	limited := len(scopeFromCtx(ctx)) > 0
	plain := func(group, kind string) func(*metav1.ObjectMeta) {
		return func(m *metav1.ObjectMeta) { r.add(r.object(group, kind, m), nil) }
	}
	metadata := func(api, group, kind, resource string) appKind {
		return appMetadata(cs, strings.Split(api, "/"), group, kind, resource, plain(group, kind))
	}
	const rbac, admission = "rbac.authorization.k8s.io", "admissionregistration.k8s.io"
	namespaced := []appKind{
		appList("autoscaling", "HorizontalPodAutoscaler", "horizontalpodautoscalers", cs.AutoscalingV2().RESTClient(),
			func(h *autoscalingv2.HorizontalPodAutoscaler) {
				o := r.object("autoscaling", "HorizontalPodAutoscaler", &h.ObjectMeta)
				o.target = hpaAppObject(h).target
				r.add(o, nil)
			}),
		metadata("apis/policy/v1", "policy", "PodDisruptionBudget", "poddisruptionbudgets"),
		metadata("apis/networking.k8s.io/v1", "networking.k8s.io", "NetworkPolicy", "networkpolicies"),
		metadata("api/v1", "", "ConfigMap", "configmaps"),
		appMetadata(cs, []string{"api", "v1"}, "", "Secret", "secrets", func(m *metav1.ObjectMeta) {
			o := r.object("", "Secret", m)
			keepHistoryLabels(&o, m)
			r.add(o, nil)
		}),
		metadata("api/v1", "", "ServiceAccount", "serviceaccounts"),
		metadata("apis/"+rbac+"/v1", rbac, "Role", "roles"),
		metadata("apis/"+rbac+"/v1", rbac, "RoleBinding", "rolebindings"),
	}
	cluster := []appKind{
		appList("", "PersistentVolume", "persistentvolumes", cs.CoreV1().RESTClient(), func(pv *corev1.PersistentVolume) {
			o := r.object("", "PersistentVolume", &pv.ObjectMeta)
			o.target = pvAppObject(pv).target
			// The claim of a namespace not searched says nothing to this search: the volume is here only when its own
			// marks or labels name an application.
			if o.target != nil && !searched(o.target.Namespace) {
				var named bool
				if o, named = s.volumeAlone(o); !named {
					return
				}
			}
			r.add(o, nil)
		}),
		metadata("apis/storage.k8s.io/v1", "storage.k8s.io", "StorageClass", "storageclasses"),
		metadata("apis/networking.k8s.io/v1", "networking.k8s.io", "IngressClass", "ingressclasses"),
		metadata("apis/"+rbac+"/v1", rbac, "ClusterRole", "clusterroles"),
		metadata("apis/"+rbac+"/v1", rbac, "ClusterRoleBinding", "clusterrolebindings"),
		metadata("apis/"+admission+"/v1", admission, "ValidatingWebhookConfiguration", "validatingwebhookconfigurations"),
		metadata("apis/"+admission+"/v1", admission, "MutatingWebhookConfiguration", "mutatingwebhookconfigurations"),
		metadata("apis/scheduling.k8s.io/v1", "scheduling.k8s.io", "PriorityClass", "priorityclasses"),
		metadata("apis/apiextensions.k8s.io/v1", "apiextensions.k8s.io", "CustomResourceDefinition", "customresourcedefinitions"),
		metadata("api/v1", "", "Namespace", "namespaces"),
	}
	const gateway = "gateway.networking.k8s.io"
	for _, g := range []struct {
		kind, resource string
		to             *[]appKind
	}{{"Gateway", "gateways", &namespaced}, {"HTTPRoute", "httproutes", &namespaced}, {"GRPCRoute", "grpcroutes", &namespaced},
		{"GatewayClass", "gatewayclasses", &cluster}} {
		match, err := s.resolveResourceMatch(ctx, g.resource+"."+gateway)
		if err != nil {
			// only a discovery that answered and does not name the kind says the cluster has none
			if found, derr := s.discover(ctx); !errors.Is(err, errResourceTypeNotServed) || derr != nil || slices.Contains(found.failed, gateway) {
				r.notRead(g.kind, "")
			}
			continue
		}
		*g.to = append(*g.to, metadata("apis/"+gateway+"/"+match.gvr.Version, gateway, g.kind, g.resource))
	}

	read := func(kinds []appKind, targets []string) error {
		var over []string
		err := readAppKinds(ctx, r, kinds, targets, func(kind string) error {
			over = append(over, kind)
			return nil
		})
		for _, kind := range over {
			r.notRead(kind, "")
			r.objects = slices.DeleteFunc(r.objects, func(o *appObject) bool { return o.Kind == kind })
		}
		return err
	}
	if err := read(namespaced, targets); err != nil {
		return nil, err
	}
	if limited {
		return namespaced, nil
	}
	if err := read(cluster, []string{""}); err != nil {
		return nil, err
	}
	return append(namespaced, cluster...), nil
}
