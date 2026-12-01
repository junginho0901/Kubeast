package sharedwatch

import (
	"context"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/watch"
)

// Event is one change of an object a shared watch follows, in the order the cluster made the changes.
type Event struct {
	Type   watch.EventType // Added, Modified or Deleted
	Object *unstructured.Unstructured
	// Listed says the event came from a read of the whole list (the feed's watch began again from no version) or
	// stands for a deletion that list showed: its version is no place for a watch to go on from, since the changes
	// before it may not all have been told yet.
	Listed bool
}

// Handler is told a feed's events, one at a time from one goroutine, and once that the feed ended; nothing comes after
// Ended. Event must not wait: it runs on the goroutine that tells every other holder of the same watch.
type Handler struct {
	Event func(Event)
	Ended func()
}

// Following is one handler on a feed.
type Following interface {
	// Stop takes the handler off the feed; Ended is not called for it.
	Stop()
	// Touch tells the feed it is in use, so the watch behind it does not stop for want of readers.
	Touch()
}

// NodeFeeds starts a handler on the node events of the cluster in ctx, from the watch Kubeast already keeps of them as
// its own reader (kubeast:cache). ok is false when there is none to follow: that watch is not on or not in step, the
// cluster refuses it, or the install sends no request as the person, so a person's answer would not be theirs.
type NodeFeeds interface {
	FollowNodes(ctx context.Context, h Handler) (f Following, ok bool)
}

// NamespaceFeeds is NodeFeeds for the namespaces of the cluster in ctx, from the watch Kubeast already keeps of them.
type NamespaceFeeds interface {
	FollowNamespaces(ctx context.Context, h Handler) (f Following, ok bool)
}
