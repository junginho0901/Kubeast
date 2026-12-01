package ws

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
)

// The live lists of the cluster's other kinds (group 2 of watchKindGroups: namespaces, persistent volumes, storage
// classes, cluster roles, CRDs …) share one watch per cluster and kind, which the hub opens itself as kubeast:cache and
// keeps no object of: it starts from the cluster's version at that moment, goes on from its last version as a list's
// own watch does, and tells each event to every list on it whose person may list and watch the kind. A list joining
// reads its list again (RESYNC), as the person. The namespaces follow the overview informer's namespaces instead when
// there is a feed of them (Shared.Namespaces). The hubs of the namespaced kinds (shared_namespaced.go) are the same,
// each in its namespace.

// SharedUpstream, which the k8s Service implements, gives the REST config of the cluster in ctx as kubeast:cache — the
// identity the overview informers watch as (view and kubeast:cluster-reader), no person's — for the watches the hubs of
// the cluster's other kinds keep; an error while requests do not go out as the person, when a person's answer would
// not be theirs.
type SharedUpstream interface {
	SharedWatchConfig(ctx context.Context) (*rest.Config, error)
}

const (
	// sharedRefusedFor is how long the lists of a kind kubeast:cache may not watch on a cluster keep a watch per person
	// before a hub tries again, as the overview informers wait after a refusal.
	sharedRefusedFor = 5 * time.Minute
)

// errNoVersion is a list of the kind whose answer carries no version: a watch from none would send every object.
var errNoVersion = errors.New("the cluster's list of the kind carries no resourceVersion")

// sharesClusterKind says whether req is a live list of a kind of group 2 a hub can follow, and names it: the path is
// that kind's across the cluster, /api/v1/<name> for any kind of the group (a list's own watch reads the kind from the
// path's last part there, watchTarget, and the screens of storage classes, volume attachments, ingress and gateway
// classes and resource slices watch on it) or /apis/<group>/<version>/<name> of the kind's own group, the alias pvs as
// PersistentVolumes, and the query watch=1 alone. A namespace's path, a custom resource, every namespaced kind and a
// path of another group are not.
func sharesClusterKind(req RequestMessage) (schema.GroupVersionResource, bool) {
	if !onlyWatch(req.Query) {
		return schema.GroupVersionResource{}, false
	}
	parts := strings.Split(req.Path, "/")
	var group, name string
	core := false
	switch {
	case len(parts) == 4 && parts[0] == "" && parts[1] == "api" && parts[2] == "v1":
		name, core = parts[3], true
	case len(parts) == 5 && parts[0] == "" && parts[1] == "apis" && parts[2] != "" && parts[3] != "":
		group, name = parts[2], parts[4]
	default:
		return schema.GroupVersionResource{}, false
	}
	if !slices.Contains(watchKindGroups[watchGroupClusterScoped], name) {
		return schema.GroupVersionResource{}, false
	}
	gvr, ok := watchKinds[name]
	if !ok || (!core && gvr.Group != group) {
		return schema.GroupVersionResource{}, false
	}
	return gvr, true
}

// startWatch gives h a watch of its own as kubeast:cache. A config with no identity of its own would go out as Kubeast
// itself: no hub then. hubMu is held; the watch starts on its own goroutine and h is on once the API server answers it.
func (h *sharedHub) startWatch(ctx context.Context) bool {
	up := h.m.Shared.Upstream
	if up == nil {
		return false
	}
	cfg, err := up.SharedWatchConfig(ctx)
	if err != nil || cfg == nil || cfg.Impersonate.UserName == "" {
		return false
	}
	dyn, err := h.m.rowClientOf(cfg, false)
	if err != nil {
		return false
	}
	wctx, cancel := context.WithCancel(ctx)
	h.stop = cancel
	go h.follow(wctx, dyn)
	return true
}

// follow keeps the hub's watch until the hub ends: from the cluster's version when it starts, then from the last
// version it saw, each try in one of the cluster's places for starting a watch as a list's own watch takes. An expired
// version opens it again from the cluster's version, and every list reads its list again, spread (spreadResyncs). A
// watch the API server refuses or does not answer ends the hub: its lists go to watches of their own.
func (h *sharedHub) follow(ctx context.Context, dyn dynamic.Interface) {
	defer func() {
		if r := recover(); r != nil {
			logPanic("shared live list's watch panicked: its lists go back to watches of their own and nothing is shared here any more", r, "cluster", h.key.cluster, "resource", h.key.gvr.Resource)
			h.m.sharedOff.Store(true)
			h.end(handoverPanic)
		}
	}()
	gvr, ns := h.key.gvr, h.key.namespace
	h.readRules()
	version := ""
	for {
		if version == "" {
			v, err := currentResourceVersion(ctx, dyn, gvr, ns)
			if err == nil && v == "" {
				err = errNoVersion
			}
			if err != nil {
				h.upstreamFailed(ctx, err)
				return
			}
			version = v
		}
		release, err := h.m.StartWatch(ctx, h.key.cluster)
		if err != nil {
			return
		}
		opts := metav1.ListOptions{
			Watch:               true,
			AllowWatchBookmarks: true,
			TimeoutSeconds:      int64Ptr(watchTimeoutSeconds()),
			ResourceVersion:     version,
		}
		var w watch.Interface
		if ns != "" {
			w, err = dyn.Resource(gvr).Namespace(ns).Watch(ctx, opts)
		} else {
			w, err = dyn.Resource(gvr).Watch(ctx, opts)
		}
		release()
		switch {
		case ctx.Err() != nil:
			if err == nil {
				w.Stop()
			}
			return
		case err != nil && resourceVersionExpired(err):
			h.expired()
			version = ""
		case err != nil:
			h.upstreamFailed(ctx, err)
			return
		default:
			h.watchOn(version)
			if h.forward(ctx, w, &version) {
				h.expired()
				version = ""
			}
		}
		if !pause(ctx, watchResumeDelay()) {
			return
		}
	}
}

// forward tells the hub the watch's events until it ends, moving version along, and reports whether the API server
// said that version has expired.
func (h *sharedHub) forward(ctx context.Context, w watch.Interface, version *string) bool {
	defer w.Stop()
	for {
		var e watch.Event
		var open bool
		select {
		case <-ctx.Done():
			return false
		case e, open = <-w.ResultChan():
		}
		if !open {
			return false
		}
		if e.Type == watch.Error {
			err := apierrors.FromObject(e.Object)
			if resourceVersionExpired(err) {
				return true
			}
			slog.Warn("shared watch error event", "resource", h.key.gvr.Resource, "err", err)
			continue
		}
		obj, ok := e.Object.(*unstructured.Unstructured)
		if !ok {
			continue
		}
		rv := obj.GetResourceVersion()
		if rv != "" {
			*version = rv
		}
		if e.Type == watch.Bookmark {
			h.bookmark(rv)
			continue
		}
		h.event(sharedwatch.Event{Type: e.Type, Object: obj})
	}
}

// watchOn notes the hub's watch on from version: the lists that joined meanwhile get their RESYNC now, and those whose
// RESYNC was owed by the watch opening again get theirs spread.
func (h *sharedHub) watchOn(version string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.ended {
		return
	}
	h.on, h.last = true, version
	var turns []*sharedSub
	for s := range h.subs {
		switch {
		case !s.owed || s.held:
		case s.inTurn:
			turns = append(turns, s)
		default:
			h.resync(s)
		}
	}
	if len(turns) > 0 {
		go h.spreadResyncs(turns)
	}
}

// expired notes the hub's watch could not go on from its version: what came between is not known, so every list owes a
// RESYNC, in its turn once the watch is on again, and goes on from no version until then. A list that joined before the
// watch was ever on keeps its own RESYNC.
func (h *sharedHub) expired() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.on, h.last = false, ""
	for s := range h.subs {
		s.cursor = ""
		if s.owed && s.owedWhy == resyncJoin && !s.inTurn {
			continue
		}
		s.owed, s.owedWhy, s.inTurn = true, resyncExpired, true
	}
}

// bookmark moves the hub's version, and the cursor of each list that has every event before it.
func (h *sharedHub) bookmark(rv string) {
	if rv == "" {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.ended || !h.on {
		return
	}
	h.last = rv
	for s := range h.subs {
		if !s.owed && !s.held {
			s.cursor = rv
		}
	}
}

// upstreamFailed ends the hub after its watch failed: a refusal keeps the kind's lists of the cluster on watches of
// their own for sharedRefusedFor, anything else for sharedNoFeedFor.
func (h *sharedHub) upstreamFailed(ctx context.Context, err error) {
	if ctx.Err() != nil {
		return
	}
	wait := sharedNoFeedFor
	if apierrors.IsForbidden(err) || apierrors.IsUnauthorized(err) {
		wait = sharedRefusedFor
	}
	slog.Info("shared live lists: kubeast:cache could not watch this kind; its lists watch as their persons for now",
		"cluster", h.key.cluster, "resource", h.key.gvr.Resource, "again_in", wait, "err", err)
	h.m.hubMu.Lock()
	h.m.noFeedFor(h.key, wait)
	h.m.hubMu.Unlock()
	h.end(handoverUpstream)
}
