package alertengine

// What to send now, out of the alerts the database holds, the policy, the silences and the send log: no clock, store or
// network. Nothing is queued between two calls, so a lost lock, a restart or a failed send loses nothing: the next call
// finds the same difference between the alerts and the log.

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

const (
	kindPagerDuty = "pagerduty"
	// ownerLockedRepeat is how often the notice of a rule whose owner is locked out comes again.
	ownerLockedRepeat = 7 * 24 * time.Hour
	// AlertRuleOwnerLocked is the notice that a rule goes on although its owner cannot sign in.
	AlertRuleOwnerLocked = alertrules.ReservedNames + "OwnerLocked"
)

// alert is one instance as a message tells of it, firing or ended.
type alert struct {
	Fingerprint string
	ClusterID   string
	Kind        alertrules.Kind
	Labels      map[string]string
	Summary     string
	Description string
	Reason      string
	// EventMessage is what the cluster wrote of an event rule's newest event.
	EventMessage string
	StartsAt     time.Time
	EndsAt       time.Time
	Firing       bool
	// Held counts as firing and is never told of: whether it fires could not be asked.
	Held bool
}

// sentGroup is one row of the send log.
type sentGroup struct {
	Contact string
	Key     string
	Firing  []string
	SentAt  time.Time
}

// groupSend is what one group of one contact point is owed now: a message, a correction of its log, or both.
type groupSend struct {
	Contact alertrules.ContactPoint
	Key     string
	// Send false only writes the log: what ended while it was muted is forgotten.
	Send     bool
	Active   []alert
	Resolved []alert // Labels nil when the instance is not kept any more
	// Firing is the log's list after this, Sent its time; Before is the list as it was read.
	Firing []string
	SentAt time.Time
	Before []string
	// first puts the group before the others of its contact point: a suspension is told before what it resolves.
	first bool
}

type planInput struct {
	Now      time.Time
	Tree     alertrules.Route // Prepared
	Contacts map[string]alertrules.ContactPoint
	Silences []alertrules.Silence // running ones
	Alerts   []alert
	Log      []sentGroup
}

type silenceOfCluster struct {
	start, end time.Time
	matches    func(map[string]string) bool
}

// silenced compiles the silences by the cluster each belongs to.
func silenced(silences []alertrules.Silence) map[string][]silenceOfCluster {
	out := map[string][]silenceOfCluster{}
	for _, s := range silences {
		out[s.ClusterID] = append(out[s.ClusterID], silenceOfCluster{s.StartsAt, s.EndsAt, alertrules.Compile(s.Matchers)})
	}
	return out
}

type groupKey struct{ contact, key string }

type groupState struct {
	route   alertrules.Matched
	members map[string]alert
}

// plan is what is to be sent at in.Now, the suspensions first, then by contact point and group.
func plan(in planInput) []groupSend {
	mutes := silenced(in.Silences)
	// A silence is of one cluster: its cluster is compared before any of its conditions, never by the cluster label.
	silent := func(a alert) bool {
		for _, s := range mutes[a.ClusterID] {
			if !in.Now.Before(s.start) && in.Now.Before(s.end) && s.matches(a.Labels) {
				return true
			}
		}
		return false
	}

	known := map[string]alert{}
	groups := map[groupKey]*groupState{}
	for _, a := range in.Alerts {
		known[a.Fingerprint] = a
		if !a.Firing {
			continue
		}
		for _, route := range in.Tree.Match(a.Labels) {
			if _, ok := in.Contacts[route.ContactPoint]; !ok {
				continue
			}
			switch a.Labels[alertrules.LabelAlertName] {
			case alertrules.AlertRuleSuspended:
				route.GroupWait = 0
			case AlertRuleOwnerLocked:
				route.Repeat = ownerLockedRepeat
			}
			k := groupKey{route.ContactPoint, keyOf(route, a)}
			g := groups[k]
			if g == nil {
				g = &groupState{route: route, members: map[string]alert{}}
				groups[k] = g
			}
			g.members[a.Fingerprint] = a
		}
	}

	logs := map[groupKey]sentGroup{}
	keys := map[groupKey]bool{}
	for _, l := range in.Log {
		k := groupKey{l.Contact, l.Key}
		logs[k], keys[k] = l, true
	}
	for k := range groups {
		keys[k] = true
	}
	// per contact point and fingerprint: the alert is a member of a group, and such a group's log holds it
	member, arrived := map[[2]string]bool{}, map[[2]string]bool{}
	for k, g := range groups {
		// a row written before its page was taken has told nothing yet
		told := logs[k].SentAt.Unix() != 0
		for fp := range g.members {
			member[[2]string{k.contact, fp}] = true
		}
		for _, fp := range logs[k].Firing {
			if _, ok := g.members[fp]; ok && told {
				arrived[[2]string{k.contact, fp}] = true
			}
		}
	}
	// a group none of whose alerts is left takes the root's times
	root := in.Tree.Match(nil)[0]

	var out []groupSend
	for k := range keys {
		contact, ok := in.Contacts[k.contact]
		if !ok {
			continue
		}
		muted := func(a alert) bool { return a.Held || !contact.Takes(a.ClusterID) || silent(a) }
		g, sent := groups[k], logs[k]
		route := root
		var members map[string]alert
		if g != nil {
			route, members = g.route, g.members
		}
		was := map[string]bool{}
		for _, fp := range sent.Firing {
			was[fp] = true
		}

		send := groupSend{Contact: contact, Key: k.key, SentAt: in.Now, Before: sent.Firing}
		var carried, dropped, moved []string
		var newest int
		var since time.Time
		var suspension bool
		for _, fp := range slices.Sorted(maps.Keys(members)) {
			a := members[fp]
			switch {
			case muted(a):
				// still firing: it is not resolved, and not told of either
				if was[fp] {
					carried = append(carried, fp)
				}
			default:
				send.Active = append(send.Active, a)
				send.first = send.first || a.Labels[alertrules.LabelAlertName] == alertrules.AlertRuleSuspended
				if !was[fp] {
					// a suspension is told at once, the second of a cluster too: its resolutions follow it
					suspension = suspension || a.Labels[alertrules.LabelAlertName] == alertrules.AlertRuleSuspended
					newest++
					if since.IsZero() || a.StartsAt.Before(since) {
						since = a.StartsAt
					}
				}
			}
		}
		var unsent []string // resolved, waiting for the group's time
		for _, fp := range sent.Firing {
			if _, still := members[fp]; still {
				continue
			}
			a, kept := known[fp]
			if !kept {
				a = alert{Fingerprint: fp}
			}
			// still firing under another key (the policy or a cluster's name changed): it is not resolved here. Until the group
			// it went to has told of it this one keeps it, so that an end before then is still said
			if a.Firing {
				if at := [2]string{k.contact, fp}; member[at] && !arrived[at] {
					carried = append(carried, fp)
				} else {
					moved = append(moved, fp)
				}
				continue
			}
			if kept && muted(a) {
				dropped = append(dropped, fp)
				continue
			}
			unsent = append(unsent, fp)
			send.Resolved = append(send.Resolved, a)
		}

		changed := newest > 0 || len(unsent) > 0
		gone := len(dropped) + len(moved)
		// an incident must not stay open because what ended or left was not to be told of
		closes := contact.Kind == kindPagerDuty && gone > 0 && len(send.Active)+len(carried)+len(unsent) == 0
		switch {
		case closes:
			send.Send = true
		case len(sent.Firing) == 0:
			send.Send = newest > 0 && in.Now.Sub(since) >= route.GroupWait
		case changed:
			send.Send = suspension || in.Now.Sub(sent.SentAt) >= route.GroupInterval
		default:
			send.Send = len(send.Active) > 0 && in.Now.Sub(sent.SentAt) >= route.Repeat
		}
		switch {
		case send.Send:
			for _, a := range send.Active {
				send.Firing = append(send.Firing, a.Fingerprint)
			}
			send.Firing = append(send.Firing, carried...)
		case gone > 0:
			// the log alone: what waits to be told stays in it, and the group's time does not move
			send.Active, send.Resolved, send.SentAt = nil, nil, sent.SentAt
			send.Firing = slices.DeleteFunc(slices.Clone(sent.Firing), func(fp string) bool { return slices.Contains(dropped, fp) || slices.Contains(moved, fp) })
		default:
			continue
		}
		slices.Sort(send.Firing)
		out = append(out, send)
	}
	slices.SortFunc(out, func(a, b groupSend) int {
		if a.first != b.first {
			if a.first {
				return -1
			}
			return 1
		}
		return cmp.Or(strings.Compare(a.Contact.ID, b.Contact.ID), strings.Compare(a.Key, b.Key))
	})
	return out
}

// groupBy is the labels a route groups an alert by. The engine's own alerts keep theirs on every route, so that one
// failing store or one suspension is one group.
func groupBy(route alertrules.Matched, a alert) []string {
	switch a.Labels[alertrules.LabelAlertName] {
	case alertrules.AlertRuleError, alertrules.AlertRuleNoData:
		return []string{alertrules.LabelAlertName, "store"}
	case alertrules.AlertRuleSuspended, AlertRuleOwnerLocked:
		return []string{alertrules.LabelAlertName, alertrules.LabelCluster}
	}
	if len(route.GroupBy) > 0 {
		return route.GroupBy
	}
	if a.Kind == alertrules.KindEvent {
		return []string{alertrules.LabelCluster, "namespace", "reason"}
	}
	return []string{alertrules.LabelCluster, alertrules.LabelAlertName}
}

// keyOf names a group: its route and the values the alert has of the labels it is grouped by.
func keyOf(route alertrules.Matched, a alert) string {
	names := slices.Sorted(slices.Values(groupBy(route, a)))
	var s strings.Builder
	s.WriteString(route.Path)
	for _, name := range slices.Compact(names) {
		s.WriteString("\xff" + strconv.Quote(name) + "=" + strconv.Quote(a.Labels[name]))
	}
	return hashOf(s.String())
}

func hashOf(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:16])
}
