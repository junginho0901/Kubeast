package k8s

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// defaultEventLists: priority and fairness counts a list of many events as 10 seats and a default API server's global-default level has about 49, so four leave the rest to others.
const defaultEventLists = 4

// eventListPlaces bound the lists of one object's events on each cluster at once (EVENT_LIST_CONCURRENCY); the others wait their turn.
var eventListPlaces = newClusterPlaces("event list", eventListConcurrency(), clientWait.forPlaces(placesEventList))

// eventPlaceWait is how long a list of one object's events waits for a place; past it the list is not sent.
var eventPlaceWait = 4 * time.Second

// eventsWait bounds what one answer spends on an object's events: the access check, the wait and the list together.
var eventsWait = 8 * time.Second

// ErrEventsNotRead is the events of an object left unread as one of those two ran out, not the request's own time.
var ErrEventsNotRead = errors.New("reading the events took too long; open this again in a moment")

// takeEventPlace is take of eventListPlaces for at most eventPlaceWait; past it the error is ErrEventsNotRead.
func takeEventPlace(ctx context.Context, id cluster.ID) (func(), error) {
	waiting, cancel := context.WithTimeout(ctx, eventPlaceWait)
	defer cancel()
	release, err := eventListPlaces.take(waiting, id)
	switch {
	case err == nil:
		return release, nil
	case ctx.Err() == nil:
		return nil, ErrEventsNotRead
	}
	return nil, fmt.Errorf("events not listed: %w", err)
}

func eventListConcurrency() int {
	if n, err := strconv.Atoi(os.Getenv("EVENT_LIST_CONCURRENCY")); err == nil && n > 0 {
		return n
	}
	return defaultEventLists
}

// objectEvents lists the events about an object as kubectl describe finds them (name and kind, namespace "" when cluster-scoped): one read as kubeast:cache for everyone whose identity may list events there, else as the caller, in its turn: a review that refuses or fails, or kubeast:cache refused there within the last minute.
// Where the Timeline follows the cluster's events, those of a namespaced object are taken of that table instead of the
// read, behind the same review.
func (s *Service) objectEvents(ctx context.Context, namespace, kind, name string) (*corev1.EventList, error) {
	b := s.bundleForCtx(ctx)
	if b == nil || b.clientset == nil {
		return nil, errNotLoaded
	}
	limited, cancel := context.WithTimeout(ctx, eventsWait)
	defer cancel()
	list, err := s.listObjectEvents(limited, b, namespace, kind, name)
	// a request that has ended itself keeps the words of its own end
	if err != nil && ctx.Err() == nil && limited.Err() != nil {
		return nil, ErrEventsNotRead
	}
	return list, err
}

// listObjectEvents is objectEvents' list within ctx.
func (s *Service) listObjectEvents(ctx context.Context, b *clientBundle, namespace, kind, name string) (*corev1.EventList, error) {
	selector := fmt.Sprintf("involvedObject.name=%s,involvedObject.kind=%s", name, kind)
	if b.cacheClient != nil && !eventsRefusedTo(b, namespace) {
		// a review the cluster did not answer says nothing of the caller's rights: its own list answers, as before the review
		if ok, err := s.mayList(ctx, b, "events", namespace); err == nil && ok {
			if t := b.follows.eventsNow(); t != nil && tableAnswers(namespace, kind, name) {
				accesstrail.Cached(ctx, "events of the object (read as "+overviewCacheUser+")")
				return &corev1.EventList{Items: t.about(namespace, kind, name)}, nil
			}
			list, err := s.sharedObjectEvents(ctx, b, namespace, selector)
			if !apierrors.IsForbidden(err) {
				return list, err
			}
			b.eventsRefused.Store(namespace, time.Now().Add(accessCheckTTL()))
		}
	}
	release, err := takeEventPlace(ctx, b.id)
	if err != nil {
		return nil, err
	}
	defer release()
	return b.clientset.CoreV1().Events(namespace).List(ctx, metav1.ListOptions{FieldSelector: selector})
}

// tableAnswers says whether the followed events answer as the list would: a namespaced object (the table is by
// namespace), with a name and kind a field selector takes as they are.
func tableAnswers(namespace, kind, name string) bool {
	return namespace != "" && !strings.ContainsAny(name+kind, `,=\`)
}

// eventsRefusedTo says whether kubeast:cache was refused namespace's events within the last minute.
func eventsRefusedTo(b *clientBundle, namespace string) bool {
	until, ok := b.eventsRefused.Load(namespace)
	return ok && time.Now().Before(until.(time.Time))
}

// sharedObjectEvents is one list of the events selector picks as kubeast:cache for everyone asking at that moment, in its turn; each caller sorts its own copy.
func (s *Service) sharedObjectEvents(ctx context.Context, b *clientBundle, namespace, selector string) (*corev1.EventList, error) {
	list, _, err := b.events.Do(ctx, namespace+"\x00"+selector, func(ctx context.Context) (*corev1.EventList, error) {
		release, err := takeEventPlace(ctx, b.id)
		if err != nil {
			return nil, err
		}
		defer release()
		return readEvents(ctx, b.cacheClient, namespace, selector)
	})
	if err != nil {
		// a caller that left while waiting gets its context's error, which says nothing of the events
		if ctxErr := ctx.Err(); ctxErr != nil && err == ctxErr {
			return nil, fmt.Errorf("events not listed: %w", err)
		}
		return nil, err
	}
	accesstrail.Cached(ctx, "events of the object (read as "+overviewCacheUser+")")
	own := *list
	own.Items = slices.Clone(list.Items)
	return &own, nil
}

// readEvents lists the events selector picks in namespace as client, with none of the caller's values but the record of
// its calls: client's own identity.
func readEvents(ctx context.Context, client kubernetes.Interface, namespace, selector string) (*corev1.EventList, error) {
	plain, cancel := context.WithCancel(carryClusterCalls(context.Background(), ctx))
	defer context.AfterFunc(ctx, cancel)()
	defer cancel()
	return client.CoreV1().Events(namespace).List(plain, metav1.ListOptions{FieldSelector: selector})
}
