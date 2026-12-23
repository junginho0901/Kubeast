package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"sort"
	"strings"
	"time"
)

// gettableGroup is the part of a group of Alertmanager's /api/v2/alerts/groups read here.
type gettableGroup struct {
	Receiver struct {
		Name string `json:"name"`
	} `json:"receiver"`
	Alerts []struct {
		Labels map[string]string `json:"labels"`
		Status struct {
			MutedBy []string `json:"mutedBy"`
		} `json:"status"`
	} `json:"alerts"`
}

func carries(got, asked map[string]string) bool {
	for k, v := range asked {
		if got[k] != v {
			return false
		}
	}
	return true
}

// storeMuted reads the time intervals the store marked alerts with these labels muted by (status.mutedBy, given on
// the alert groups only, from 0.28), by receiver. Before 0.35 the mark is the one of the group's last flush, and it
// stays on a group whose alerts are all inhibited, so it is not the answer where the configuration gives one.
func (s *Store) storeMuted(ctx context.Context, labels map[string]string) (map[string][]string, error) {
	filter := make([]string, 0, len(labels))
	for k, v := range labels {
		if labelName.MatchString(k) {
			filter = append(filter, matcher(k, v))
		}
	}
	sort.Strings(filter)
	body, err := s.get(ctx, "/api/v2/alerts/groups", url.Values{"filter": filter})
	if err != nil {
		return nil, err
	}
	var groups []gettableGroup
	if err := json.Unmarshal(body, &groups); err != nil {
		return nil, fmt.Errorf("alert store: unreadable alert groups")
	}
	out := map[string][]string{}
	for _, g := range groups {
		receiver := cut(g.Receiver.Name, maxRoutingValue)
		for _, a := range g.Alerts {
			if carries(a.Labels, labels) {
				for _, n := range a.Status.MutedBy {
					out[receiver] = append(out[receiver], cut(n, maxRoutingValue))
				}
			}
		}
	}
	return out, nil
}

// explainHolds says for each route taken whether its time intervals hold it now, as the configuration reads. The
// store's mark of a name is read only where one route of the tree sends to the receiver and uses that name (a group
// does not name its route): it answers a route the configuration leaves unknown, and is noted beside one read as
// not held.
func (s *Store) explainHolds(ctx context.Context, ex *RoutingExplain, p *parsedRouting, alertsRead bool, now time.Time) {
	var names []string
	for i := range ex.Matches {
		m := &ex.Matches[i]
		names = append(append(names, m.MuteTimeIntervals...), m.ActiveTimeIntervals...)
		if m.TimeHold = p.intervals.hold(m.MuteTimeIntervals, m.ActiveTimeIntervals, now); m.TimeHold != nil {
			m.TimeHold.Source = holdFromConfig
		}
	}
	if len(names) == 0 {
		return
	}
	ex.Intervals = p.intervals.states(names, now)
	at := now.UTC()
	ex.EvaluatedAt = &at
	ex.StoreTimeNote = "The store's state of an alert says nothing of time intervals: an alert it holds as firing can be held by one (time_hold)."

	// the names of each route taken that no other route with its receiver uses
	own := map[*RouteMatch][]string{}
	var ask []*RouteMatch
	for i := range ex.Matches {
		m := &ex.Matches[i]
		if m.TimeHold == nil || m.TimeHold.State == HoldHeld || p.res.Truncated {
			continue
		}
		for _, n := range append(append([]string{}, m.MuteTimeIntervals...), m.ActiveTimeIntervals...) {
			if p.uses[intervalUse{m.Receiver, n}] == 1 {
				own[m] = append(own[m], n)
			}
		}
		if len(own[m]) > 0 {
			ask = append(ask, m)
		}
	}
	if len(ask) == 0 || !alertsRead {
		return
	}
	muted, err := s.storeMuted(ctx, ex.Labels)
	if err != nil {
		for _, m := range ask {
			m.TimeHold.storeNote("groups_unread", "The store's alert groups could not be read, so its own mark is not given.")
		}
		return
	}
	for _, m := range ask {
		var by []string
		for _, n := range muted[m.Receiver] {
			if slices.Contains(own[m], n) && !slices.Contains(by, n) {
				by = append(by, n)
			}
		}
		if len(by) == 0 {
			continue
		}
		sort.Strings(by)
		marked := "Alertmanager marked this group muted by " + strings.Join(by, ", ")
		if h := m.TimeHold; h.State == HoldUnknown {
			// why the configuration gave no answer stays beside the store's
			m.TimeHold = &TimeHold{State: HoldHeld, By: by, Source: holdFromStore, Note: h.Note, NoteCode: h.NoteCode}
			m.TimeHold.storeNote("store_mark", marked+". Before 0.35 the mark is from the group's last flush; it may not be sent until the next flush (at most group_interval).")
		} else {
			h.storeNote("store_differs", marked+", though the configuration reads the route as not held. Before 0.35 the mark is from the group's last flush, and it may not be sent until the next flush (at most group_interval). From 0.35 it is worked out when asked, so part of the configuration may not have been read here as the store reads it.")
		}
		m.TimeHold.MarkedBy = by
	}
}

// intervalUse is a receiver and an interval name a route that sends to it uses.
type intervalUse struct{ receiver, name string }

// countUses counts, for each receiver and name, the routes of the tree that send to the one and use the other: one
// walk when the configuration is read, not one for each route and name asked about.
func countUses(n RouteNode, into map[intervalUse]int) map[intervalUse]int {
	seen := map[string]bool{}
	for _, name := range append(append([]string{}, n.MuteTimeIntervals...), n.ActiveTimeIntervals...) {
		if !seen[name] {
			seen[name] = true
			into[intervalUse{n.Receiver, name}]++
		}
	}
	for _, child := range n.Routes {
		countUses(child, into)
	}
	return into
}

func (h *TimeHold) storeNote(code, text string) { h.StoreNoteCode, h.StoreNote = code, text }
