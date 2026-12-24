package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// keptForAll is how long one read of sharedForAll answers the next people who ask the same.
const keptForAll = 30 * time.Second

// listNeeded is one list a shared answer is made from, in the namespace it is read ("" every namespace or no namespace).
type listNeeded struct{ group, resource, namespace string }

type forAllAnswer struct {
	body  json.RawMessage
	whole bool
}

// sharedForAll answers r with one read for everyone on this cluster whom the cluster lets list everything the answer is
// made from: each of lists is asked as the person (k8s.SharedListAccess, so a grant limited to namespaces, a protected
// namespace and a recorded AI tool call share nothing). read says whether its answer is whole; only a whole one is kept
// keptForAll or given to another person. false: the caller reads for itself, nothing written.
func (h *Handler) sharedForAll(w http.ResponseWriter, r *http.Request, key string, lists []listNeeded, read func(context.Context) (any, bool, error)) bool {
	ctx := r.Context()
	key = h.forAllKey(ctx, key, lists)
	if key == "" {
		return false
	}
	var kept json.RawMessage
	if h.svc.Cache().Get(ctx, key, &kept) {
		response.JSON(w, http.StatusOK, kept)
		return true
	}
	run := func(ctx context.Context) (forAllAnswer, error) {
		var again json.RawMessage
		if h.svc.Cache().Get(ctx, key, &again) {
			return forAllAnswer{again, true}, nil
		}
		v, whole, err := read(ctx)
		if err != nil {
			return forAllAnswer{}, err
		}
		body, err := json.Marshal(v)
		if err != nil {
			return forAllAnswer{}, err
		}
		if whole {
			h.svc.Cache().Set(ctx, key, json.RawMessage(body), keptForAll)
		}
		return forAllAnswer{body, whole}, nil
	}
	mine := false
	answer, _, err := h.keptReads.DoOr(ctx, key, func() (forAllAnswer, error) {
		mine = true
		return run(ctx)
	}, run)
	switch {
	case err != nil && ctx.Err() != nil:
		return true
	case err != nil && mine:
		h.handleError(w, err)
		return true
	case err != nil || (!mine && !answer.whole):
		return false
	}
	response.JSON(w, http.StatusOK, answer.body)
	return true
}

// accessAtOnce is how many of one caller's access reviews go out side by side.
const accessAtOnce = 5

// forAllKey is the key of the answer made from lists, or "" for a caller who may not have it: it is given only once
// the cluster let the caller, asked as them, list every one of lists (the first refusal ends the asking), so a caller
// holding the key may see the answer kept under it.
func (h *Handler) forAllKey(ctx context.Context, key string, lists []listNeeded) string {
	if len(lists) == 0 {
		return ""
	}
	var refused atomic.Bool
	var wg sync.WaitGroup
	turns := make(chan struct{}, accessAtOnce)
	for _, l := range lists {
		turns <- struct{}{}
		if refused.Load() {
			break
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-turns }()
			if h.svc.SharedListAccess(ctx, l.group, l.resource, l.namespace) != "" {
				refused.Store(true)
			}
		}()
	}
	wg.Wait()
	if refused.Load() {
		return ""
	}
	id, _ := cluster.FromContext(ctx)
	return "for-all|" + string(id) + "|" + key
}

// onlyParams says the request has no query parameter but these.
func onlyParams(r *http.Request, names ...string) bool {
	for given := range r.URL.Query() {
		known := false
		for _, n := range names {
			known = known || given == n
		}
		if !known {
			return false
		}
	}
	return true
}
