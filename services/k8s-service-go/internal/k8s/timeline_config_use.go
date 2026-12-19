package k8s

import (
	"sort"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// The changes view's ConfigMap and Secret writes with the running pods that use them (chart ai.quietChanges,
// AI_QUIET_CHANGES, off by default). Nothing more is listed: the writes come from the metadata lists of ConfigMaps and
// Secrets the view reads anyway, and their users from the pages of pods its restarts walk anyway. Of a write only its
// time, its field manager, the data keys that manager sets (managedFields) and the managers that wrote it before are kept,
// never a value; of a Secret its key names only, which its readers see on its screen too. An object edited in place starts
// no rollout, no new pod and no event, and a pod that mounts it as a volume reads the new data within the kubelet's sync,
// so the pods that use it are what ties such a write to a symptom.

const (
	// configWritesMax is how many of a window's writes, the newest, have their users looked for and are answered.
	configWritesMax = 50
	configKeysMax   = 10
	// configWritersMax is how many earlier managers of an object are named, the newest first.
	configWritersMax = 2
	// configUsersMax is how many workloads using one object are named, those with the most pods first.
	configUsersMax = 5

	// leaderElectionAnnotation marks a ConfigMap that holds a leader election lock (client-go's resourcelock), written
	// every few seconds: a lock, not configuration.
	leaderElectionAnnotation = "control-plane.alpha.kubernetes.io/leader"
	// rootCAConfigMap is the CA bundle kube-controller-manager publishes in every namespace, which the service account
	// token volume of every pod projects; it says nothing of a workload's own configuration.
	rootCAConfigMap = "kube-root-ca.crt"
)

// ChangesOptions picks what a changes read adds to the view: the further sources (ai.timelineChangesMore), and with
// ai.quietChanges the users of ConfigMap and Secret writes and the replica counts over the window (timeline_replicas.go).
type ChangesOptions struct {
	More  bool
	Quiet bool
	// LimitEffect measures what a change of a container's resources did to the pods after it (timeline_limit_effect.go).
	LimitEffect bool
}

// View names the answer a set of options gives, for the keys of what is kept and shared.
func (o ChangesOptions) View() string {
	view := "changes"
	if o.More {
		view = "changes-more"
	}
	if o.Quiet {
		view += "-quiet"
	}
	if o.LimitEffect {
		view += "-limit"
	}
	return view
}

// ConfigWrite is a ConfigMap's or Secret's last write in the window and the running pods that use the object.
type ConfigWrite struct {
	When      string `json:"when"`
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	What      string `json:"what"`
	By        string `json:"by,omitempty"`
	// Keys are the data keys the last writer sets, from its managedFields entry: that writer's keys, which can hold
	// keys it set in an earlier write.
	Keys     []string       `json:"keys,omitempty"`
	KeysMore int            `json:"keys_more,omitempty"`
	Earlier  []ConfigWriter `json:"earlier_writers,omitempty"`
	// UsedBy is null when the pods could not be read, empty when no running pod read uses the object.
	UsedBy     []ConfigUser `json:"used_by"`
	UsedByMore int          `json:"used_by_more,omitempty"`

	at    time.Time
	users map[string]*configUser
}

// ConfigWriter is another field manager that wrote the object before, and when it last did.
type ConfigWriter struct {
	When string `json:"when"`
	By   string `json:"by"`
}

// ConfigUser is a workload whose running pods use the object: how, how many pods read the data of the write now (a
// volume mount, updated in place, or a container started after the write) and how many keep the data from before it
// until a container starts again (env or a subPath mount, in containers started before the write).
type ConfigUser struct {
	Workload string   `json:"workload"`
	Pods     int      `json:"pods"`
	As       []string `json:"as"`
	NewData  int      `json:"pods_with_new_data"`
	OldData  int      `json:"pods_with_old_data"`
}

type configUser struct {
	ConfigUser
	as map[string]bool
}

type configKey struct{ kind, namespace, name string }

// configUse gathers a read's ConfigMap and Secret writes and then, from the pods' pages, the pods that use them.
type configUse struct {
	mu         sync.Mutex
	writes     map[configKey]*ConfigWrite
	namespaces map[string]int
	// unknown: the pods were not read, so no write's users are known; notRead says why, or which namespaces' pods
	// could not be read when the others were
	unknown bool
	notRead string
}

// configUsersRead says, once the sources are read, whether the pods were: a write's users are known only from them.
func (c *changeSink) configUsersRead() {
	if c.configs == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	u := c.configs
	switch {
	case c.skipped["pods"] != "":
		u.unknown, u.notRead = true, "the pods were not read, so who uses these is not known: "+c.skipped["pods"]
	case c.notRead["pods"] != "":
		u.unknown, u.notRead = true, "the pods could not be read, so who uses these is not known: "+c.notRead["pods"]
	case c.partly["pods"] != "":
		u.notRead = "the users in these namespaces are not known: " + c.partly["pods"]
	}
}

func newConfigUse() *configUse {
	return &configUse{writes: map[configKey]*ConfigWrite{}, namespaces: map[string]int{}}
}

// write keeps a write the view lists; a leader election lock is none.
func (u *configUse) write(kind string, meta *metav1.ObjectMeta, ch TimelineChange) {
	if kind == "ConfigMap" && meta.Annotations[leaderElectionAnnotation] != "" {
		return
	}
	w := &ConfigWrite{Kind: kind, Name: meta.Name, Namespace: meta.Namespace, What: ch.What, By: ch.By, at: ch.at, users: map[string]*configUser{}}
	last := lastWriteEntry(meta)
	if last != nil {
		keys := append(ownedFields(last, "f:data"), ownedFields(last, "f:binaryData")...)
		sort.Strings(keys)
		if len(keys) > configKeysMax {
			w.KeysMore, keys = len(keys)-configKeysMax, keys[:configKeysMax]
		}
		w.Keys = keys
	}
	w.Earlier = earlierWriters(meta, last)
	u.mu.Lock()
	defer u.mu.Unlock()
	u.writes[configKey{kind, meta.Namespace, meta.Name}] = w
	u.namespaces[meta.Namespace]++
	if len(u.writes) >= 4*configWritesMax {
		u.keepNewest()
	}
}

// lastWriteEntry is the managedFields entry lastWrite takes the time and manager from, nil when the creation is newer.
func lastWriteEntry(meta *metav1.ObjectMeta) *metav1.ManagedFieldsEntry {
	at := meta.CreationTimestamp.Time
	var last *metav1.ManagedFieldsEntry
	for i := range meta.ManagedFields {
		f := &meta.ManagedFields[i]
		if f.Time != nil && !f.Time.Time.Before(at) {
			at, last = f.Time.Time, f
		}
	}
	return last
}

// earlierWriters are the other managers that wrote the object, the newest first.
func earlierWriters(meta *metav1.ObjectMeta, last *metav1.ManagedFieldsEntry) []ConfigWriter {
	var entries []*metav1.ManagedFieldsEntry
	for i := range meta.ManagedFields {
		f := &meta.ManagedFields[i]
		if f != last && f.Time != nil && (last == nil || f.Manager != last.Manager || f.Subresource != last.Subresource) {
			entries = append(entries, f)
		}
	}
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].Time.After(entries[j].Time.Time) })
	var out []ConfigWriter
	for _, f := range entries {
		if len(out) == configWritersMax {
			break
		}
		out = append(out, ConfigWriter{When: f.Time.UTC().Format(time.RFC3339), By: f.Manager})
	}
	return out
}

// keepNewest keeps the newest configWritesMax writes; the caller holds mu.
func (u *configUse) keepNewest() {
	all := u.sorted()
	if len(all) > configWritesMax {
		all = all[:configWritesMax]
	}
	u.writes, u.namespaces = map[configKey]*ConfigWrite{}, map[string]int{}
	for _, w := range all {
		u.writes[configKey{w.Kind, w.Namespace, w.Name}] = w
		u.namespaces[w.Namespace]++
	}
}

// sorted is the writes newest first, a tie by namespace, kind and name; the caller holds mu.
func (u *configUse) sorted() []*ConfigWrite {
	all := make([]*ConfigWrite, 0, len(u.writes))
	for _, w := range u.writes {
		all = append(all, w)
	}
	sort.Slice(all, func(i, j int) bool {
		a, b := all[i], all[j]
		if !a.at.Equal(b.at) {
			return a.at.After(b.at)
		}
		if a.Namespace != b.Namespace {
			return a.Namespace < b.Namespace
		}
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		return a.Name < b.Name
	})
	return all
}

// pod counts a running pod as a user of each written object it uses. A pod in a namespace with no write costs a map
// lookup.
func (u *configUse) pod(p *corev1.Pod) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.namespaces[p.Namespace] == 0 || p.DeletionTimestamp != nil || p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed {
		return
	}
	for key, ref := range podConfigRefs(p) {
		if w := u.writes[key]; w != nil {
			w.addUser(p, ref)
		}
	}
}

// podConfigRef is how a pod's running containers use one ConfigMap or Secret: a volume mounted whole, a volume through
// subPath, env; restartOnly names the containers that read it only when they start (env, subPath).
type podConfigRef struct {
	volume, subPath, env bool
	restartOnly          map[string]bool
}

// podConfigRefs are the ConfigMaps and Secrets a pod's containers and sidecars use, by volume (projected sources too) or
// env. The CA bundle in the service account token volume is left out: every pod has it.
func podConfigRefs(p *corev1.Pod) map[configKey]*podConfigRef {
	volumes := map[string][]configKey{}
	for _, v := range p.Spec.Volumes {
		switch {
		case v.ConfigMap != nil:
			volumes[v.Name] = append(volumes[v.Name], configKey{"ConfigMap", p.Namespace, v.ConfigMap.Name})
		case v.Secret != nil:
			volumes[v.Name] = append(volumes[v.Name], configKey{"Secret", p.Namespace, v.Secret.SecretName})
		case v.Projected != nil:
			tokenVolume := false
			for _, s := range v.Projected.Sources {
				tokenVolume = tokenVolume || s.ServiceAccountToken != nil
			}
			for _, s := range v.Projected.Sources {
				if s.ConfigMap != nil && !(tokenVolume && s.ConfigMap.Name == rootCAConfigMap) {
					volumes[v.Name] = append(volumes[v.Name], configKey{"ConfigMap", p.Namespace, s.ConfigMap.Name})
				}
				if s.Secret != nil {
					volumes[v.Name] = append(volumes[v.Name], configKey{"Secret", p.Namespace, s.Secret.Name})
				}
			}
		}
	}
	refs := map[configKey]*podConfigRef{}
	ref := func(kind, name string) *podConfigRef {
		key := configKey{kind, p.Namespace, name}
		r := refs[key]
		if r == nil {
			r = &podConfigRef{restartOnly: map[string]bool{}}
			refs[key] = r
		}
		return r
	}
	containers := append([]corev1.Container(nil), p.Spec.Containers...)
	for _, c := range p.Spec.InitContainers {
		if c.RestartPolicy != nil && *c.RestartPolicy == corev1.ContainerRestartPolicyAlways {
			containers = append(containers, c) // a sidecar runs beside the containers
		}
	}
	for _, c := range containers {
		for _, m := range c.VolumeMounts {
			for _, key := range volumes[m.Name] {
				r := ref(key.kind, key.name)
				if m.SubPath != "" || m.SubPathExpr != "" {
					r.subPath, r.restartOnly[c.Name] = true, true
				} else {
					r.volume = true
				}
			}
		}
		envRef := func(kind, name string) {
			r := ref(kind, name)
			r.env, r.restartOnly[c.Name] = true, true
		}
		for _, e := range c.Env {
			if e.ValueFrom == nil {
				continue
			}
			if s := e.ValueFrom.ConfigMapKeyRef; s != nil {
				envRef("ConfigMap", s.Name)
			}
			if s := e.ValueFrom.SecretKeyRef; s != nil {
				envRef("Secret", s.Name)
			}
		}
		for _, e := range c.EnvFrom {
			if e.ConfigMapRef != nil {
				envRef("ConfigMap", e.ConfigMapRef.Name)
			}
			if e.SecretRef != nil {
				envRef("Secret", e.SecretRef.Name)
			}
		}
	}
	return refs
}

// addUser counts p under its workload (the Deployment of a ReplicaSet's pod, as the Hubble agent names it, else the pod).
func (w *ConfigWrite) addUser(p *corev1.Pod, r *podConfigRef) {
	id := "Pod/" + p.Name
	if wl, ok := agentWorkload(p); ok {
		id = wl.Kind + "/" + wl.Name
	}
	user := w.users[id]
	if user == nil {
		user = &configUser{ConfigUser: ConfigUser{Workload: id}, as: map[string]bool{}}
		w.users[id] = user
	}
	user.Pods++
	for as, uses := range map[string]bool{"volume": r.volume, "subPath": r.subPath, "env": r.env} {
		if uses {
			user.as[as] = true
		}
	}
	if r.volume || startedAfter(p, r.restartOnly, w.at) {
		user.NewData++
	} else {
		user.OldData++
	}
}

// startedAfter: each running container of names started after at, so it read the object as written then; one not
// running reads it when it starts.
func startedAfter(p *corev1.Pod, names map[string]bool, at time.Time) bool {
	statuses := append(append([]corev1.ContainerStatus(nil), p.Status.InitContainerStatuses...), p.Status.ContainerStatuses...)
	for _, s := range statuses {
		if names[s.Name] && s.State.Running != nil && s.State.Running.StartedAt.Time.Before(at) {
			return false
		}
	}
	return true
}

// result is the writes newest first, each with its users, those with the most pods first; users are null when the pods
// were not read.
func (u *configUse) result() []ConfigWrite {
	u.mu.Lock()
	defer u.mu.Unlock()
	all := u.sorted()
	if len(all) > configWritesMax {
		all = all[:configWritesMax]
	}
	out := make([]ConfigWrite, 0, len(all))
	for _, w := range all {
		cw := *w
		cw.When = w.at.UTC().Format(time.RFC3339)
		cw.users = nil
		if !u.unknown {
			cw.UsedBy = []ConfigUser{}
			for _, user := range w.users {
				cu := user.ConfigUser
				cu.As = make([]string, 0, len(user.as))
				for as := range user.as {
					cu.As = append(cu.As, as)
				}
				sort.Strings(cu.As)
				cw.UsedBy = append(cw.UsedBy, cu)
			}
			sort.Slice(cw.UsedBy, func(i, j int) bool {
				if cw.UsedBy[i].Pods != cw.UsedBy[j].Pods {
					return cw.UsedBy[i].Pods > cw.UsedBy[j].Pods
				}
				return cw.UsedBy[i].Workload < cw.UsedBy[j].Workload
			})
			if len(cw.UsedBy) > configUsersMax {
				cw.UsedByMore, cw.UsedBy = len(cw.UsedBy)-configUsersMax, cw.UsedBy[:configUsersMax]
			}
		}
		out = append(out, cw)
	}
	return out
}
