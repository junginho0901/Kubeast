package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"
)

// The explain of Routing answers, for the labels of one alert: the routes it takes and their timings (the
// configuration, read as Alertmanager's documentation says it works), the inhibit rules it meets and the firing
// alerts that would inhibit it, the silences that cover it, and what the store itself decided for an alert with
// these labels. The store's decision is the answer; the rest is a reading of the configuration. The explain reads
// only structure from the configuration (receivers' listed settings: receiver_settings.go). Silences and alerts are
// read at each call, never kept.

const (
	maxExplainSilences = 20
	maxExplainSources  = 5
	maxExplainStore    = 5
)

// conds are the conditions of one side of an inhibit rule, and whether any could not be read.
func (r amInhibit) conds(source bool) []parsedMatcher {
	var side amRoute
	if source {
		side = amRoute{Match: r.SourceMatch, MatchRE: r.SourceMatchRE, Matchers: r.SourceMatchers}
	} else {
		side = amRoute{Match: r.TargetMatch, MatchRE: r.TargetMatchRE, Matchers: r.TargetMatchers}
	}
	ms, _ := side.conditions()
	return ms
}

// allMatch reports whether every condition holds for labels; a label that is absent reads as the empty value.
func allMatch(ms []parsedMatcher, labels map[string]string) bool {
	for _, m := range ms {
		if !m.matches(labels[m.Name]) {
			return false
		}
	}
	return true
}

// clusterAlerts reads the store's alerts of cluster id: only that cluster's, so no other cluster's alert is read.
func (s *Store) clusterAlerts(ctx context.Context, id string) ([]gettableAlert, error) {
	value := s.cfg.Clusters[id]
	params := url.Values{}
	if value != "" {
		params["filter"] = []string{matcher(s.cfg.ClusterLabel, value)}
	}
	body, err := s.get(ctx, "/api/v2/alerts", params)
	if err != nil {
		return nil, err
	}
	var got []gettableAlert
	if err := json.Unmarshal(body, &got); err != nil {
		return nil, fmt.Errorf("alert store: unreadable answer: %w", err)
	}
	out := got[:0]
	for _, a := range got {
		if value == "" || a.Labels[s.cfg.ClusterLabel] == value {
			out = append(out, a)
		}
	}
	return out, nil
}

func (s *Store) explain(ctx context.Context, id string, p *parsedRouting, labels map[string]string, now time.Time) (*RoutingExplain, error) {
	value := s.cfg.Clusters[id]
	e := &explainer{labels: labels}
	ex := &RoutingExplain{Labels: labels, Matches: e.walk(p.route, "", nil, nil, 0, grouping{}), ConfigHash: p.res.ConfigHash, ReadAt: p.res.ReadAt}
	if e.skipped {
		ex.Notes = append(ex.Notes, "A route with a condition that could not be read was skipped, so the match may be incomplete.")
	}
	for _, m := range ex.Matches {
		if m.GroupByUnknown {
			ex.Notes = append(ex.Notes, "group_by of a route taken is not certain: the store gives its configuration rewritten, where a route's group_by: [] is dropped like a route that sets none, so a route showing none under one that groups either inherits that grouping or has group_by: [] (one group); the grouping shown is the inherited one.")
			break
		}
	}
	ex.Notes = append(ex.Notes, "Matched on the labels given plus the cluster label; labels the alert also carries but were not given may change the match.")

	// a read of the alerts or the silences that fails leaves the routes and says so; the caller leaving ends it
	alerts, aerr := s.clusterAlerts(ctx, id)
	var all []gettableSilence
	body, serr := s.get(ctx, "/api/v2/silences", nil)
	if serr == nil {
		if err := json.Unmarshal(body, &all); err != nil {
			serr = fmt.Errorf("alert store: unreadable silences")
		}
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if aerr != nil {
		ex.Notes = append(ex.Notes, "The store's alerts could not be read, so the inhibit rules, the store's decision and the receivers it lists are not given.")
	} else {
		s.explainInhibit(ex, p, labels, alerts, value != "")
	}
	if serr != nil {
		ex.Notes = append(ex.Notes, "The store's silences could not be read, so the silences that cover these labels are not given.")
	} else {
		s.explainSilences(ex, id, labels, all, now)
	}
	if aerr == nil {
		explainStore(ex, labels, alerts)
	}
	s.explainHolds(ctx, ex, p, aerr == nil, now)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	ex.Notes = append(ex.Notes, "Inhibit, silence and receiver lines are a reading of the configuration; where the store holds an alert with these labels, its own decision (store) is the answer and a difference is said here.")
	return ex, nil
}

// explainInhibit lists the rules whose target conditions the labels meet. An alert the store holds inhibits (also
// one that is itself silenced or inhibited) when it meets the source conditions and has the same value for every
// label in equal that the labels give (an absent label counts as the empty value, so one given empty and missing on
// the other side is equal); an equal label not given is named and the rule is not predicted. An alert that meets the
// source and the target conditions of a rule is not inhibited by one that does too, so no alert inhibits itself.
func (s *Store) explainInhibit(ex *RoutingExplain, p *parsedRouting, labels map[string]string, alerts []gettableAlert, shared bool) {
	unreadable := 0
	missingCluster := false
	for i, rule := range p.inhibit {
		info := p.rules[i]
		if info.Unreadable {
			unreadable++
			continue
		}
		target, source := rule.conds(false), rule.conds(true)
		// a rule with no target condition meets every alert, as a route with no matcher does
		if !allMatch(target, labels) {
			continue
		}
		bothSides := allMatch(source, labels)
		hit := InhibitHit{InhibitRule: info}
		var givenNames []string
		for _, name := range rule.Equal {
			if _, given := labels[name]; given {
				givenNames = append(givenNames, name)
			} else {
				hit.EqualLabelsNotGiven = append(hit.EqualLabelsNotGiven, cut(name, maxRoutingValue))
			}
		}
		for _, a := range alerts {
			// every alert the store holds that meets the source conditions inhibits, a silenced or inhibited one too
			if !allMatch(source, a.Labels) {
				continue
			}
			if bothSides && allMatch(target, a.Labels) {
				continue
			}
			same := true
			for _, name := range givenNames {
				if a.Labels[name] != labels[name] {
					same = false
					break
				}
			}
			if !same {
				continue
			}
			// an equal label not given is an absent one: the source must have none either
			for _, name := range hit.EqualLabelsNotGiven {
				if a.Labels[name] != "" {
					same = false
					break
				}
			}
			if !same {
				hit.looseCount++
				continue
			}
			hit.SourceCount++
			if len(hit.SourceAlerts) < maxExplainSources {
				hit.SourceAlerts = append(hit.SourceAlerts, SourceAlert{Alertname: cut(a.Labels["alertname"], maxRoutingValue), Fingerprint: a.Fingerprint, State: stateOf(a)})
			}
		}
		hit.Predicted = hit.SourceCount > 0
		if hit.SourceCount == 0 {
			hit.Note = "no source alert of this cluster in the store matches now (a silenced or inhibited one counts)"
		}
		if len(hit.EqualLabelsNotGiven) > 0 {
			named := strings.Join(hit.EqualLabelsNotGiven, ", ")
			hit.Note = strings.TrimSpace(hit.Note + " equal labels not given, compared as absent: " + named + " (as Alertmanager does for an alert without them; if the alert carries them, give their values)")
			if hit.SourceCount == 0 && hit.looseCount > 0 {
				hit.Note += fmt.Sprintf("; %d source alert(s) match if %s is left out", hit.looseCount, named)
			}
		}
		if bothSides {
			hit.Note = strings.TrimSpace(hit.Note + " (the labels meet the rule's source conditions too: an alert is not inhibited by one that meets both sides)")
		}
		if shared {
			named := false
			for _, name := range rule.Equal {
				if name == s.cfg.ClusterLabel {
					named = true
				}
			}
			missingCluster = missingCluster || !named
		}
		ex.Inhibit = append(ex.Inhibit, hit)
	}
	// the rules that would inhibit come first, then those with a source only without the equal labels not given,
	// then the order of the configuration, so a long list cut for the model keeps them
	sort.SliceStable(ex.Inhibit, func(i, j int) bool {
		a, b := ex.Inhibit[i], ex.Inhibit[j]
		if a.Predicted != b.Predicted {
			return a.Predicted
		}
		return a.looseCount > 0 && b.looseCount == 0
	})
	if missingCluster {
		ex.InhibitNote = "A rule's equal labels do not include " + s.cfg.ClusterLabel + ", so an alert of another cluster on this store may inhibit this one; only this cluster's alerts were read."
	}
	if unreadable > 0 {
		ex.Notes = append(ex.Notes, fmt.Sprintf("%d inhibit rule(s) have a condition that could not be read and were not evaluated.", unreadable))
	}
}

// explainSilences lists the active and pending silences that cover the labels. A silence whose conditions name a
// label that was not given is listed with that label's name: it covers the alert only if the label holds.
func (s *Store) explainSilences(ex *RoutingExplain, id string, labels map[string]string, all []gettableSilence, now time.Time) {
	var lately []EndedSilence
	for _, sl := range all {
		ended := endedRecently(sl, now)
		if !ended && sl.Status.State != "active" && sl.Status.State != "pending" {
			continue
		}
		scope := s.scopeOf(id, sl)
		if scope == "" {
			continue
		}
		covers := true
		var unknown []string
		for _, m := range sl.Matchers {
			got, given := labels[m.Name]
			if !given {
				unknown = append(unknown, m.Name)
				continue
			}
			if !(Matcher{Name: m.Name, Value: m.Value, IsRegex: m.IsRegex, IsEqual: m.IsEqual == nil || *m.IsEqual}).matches(got) {
				covers = false
				break
			}
		}
		if !covers {
			continue
		}
		one := silenceOf(sl)
		one.Scope = scope
		var depends []string
		if len(unknown) > 0 {
			sort.Strings(unknown)
			depends = clipNames(dedupe(unknown))
		}
		if ended {
			lately = append(lately, EndedSilence{Silence: one, EndedAt: sl.EndsAt, DependsOnLabelsNotGiven: depends})
			continue
		}
		ex.Silences = append(ex.Silences, ExplainSilence{Silence: one, DependsOnLabelsNotGiven: depends})
	}
	sort.SliceStable(lately, func(i, j int) bool {
		a, b := lately[i], lately[j]
		if (len(a.DependsOnLabelsNotGiven) == 0) != (len(b.DependsOnLabelsNotGiven) == 0) {
			return len(a.DependsOnLabelsNotGiven) == 0
		}
		return a.EndedAt.After(b.EndedAt)
	})
	ex.EndedSilences = latestEnded(lately)
	// the ones that cover the labels for sure first, active before pending, then the soonest to end: a silence that
	// may cover them never pushes one that does out of the list
	sort.SliceStable(ex.Silences, func(i, j int) bool {
		a, b := ex.Silences[i], ex.Silences[j]
		if (len(a.DependsOnLabelsNotGiven) == 0) != (len(b.DependsOnLabelsNotGiven) == 0) {
			return len(a.DependsOnLabelsNotGiven) == 0
		}
		if (a.State == "active") != (b.State == "active") {
			return a.State == "active"
		}
		return a.EndsAt.Before(b.EndsAt)
	})
	if ex.SilencesTotal = len(ex.Silences); ex.SilencesTotal > 0 {
		blocking := 0
		for _, sl := range ex.Silences {
			if sl.State == "active" && len(sl.DependsOnLabelsNotGiven) == 0 {
				blocking++
			}
		}
		ex.SilencesBlocking = &blocking
	}
	if len(ex.Silences) > maxExplainSilences {
		ex.Notes = append(ex.Notes, fmt.Sprintf("%d more silences are not listed; those that cover the labels for sure come first, then active before pending, then the soonest to end.", len(ex.Silences)-maxExplainSilences))
		ex.Silences = ex.Silences[:maxExplainSilences]
	}
}

func dedupe(in []string) []string {
	out := in[:0]
	for i, v := range in {
		if i == 0 || v != in[i-1] {
			out = append(out, v)
		}
	}
	return out
}

// countStore counts the store's alerts by state, then keeps the first few of them, the firing ones before the rest, so
// a cut list never reads as if nothing fired.
func countStore(ex *RoutingExplain) {
	if len(ex.Store) == 0 {
		return
	}
	ex.StoreTotal, ex.StoreStates = len(ex.Store), map[string]int{}
	for _, a := range ex.Store {
		ex.StoreStates[a.State]++
	}
	sort.SliceStable(ex.Store, func(i, j int) bool { return ex.Store[i].State == StateFiring && ex.Store[j].State != StateFiring })
	if left := len(ex.Store) - maxExplainStore; left > 0 {
		ex.Store = ex.Store[:maxExplainStore]
		ex.StoreNote = fmt.Sprintf("store lists %d of %d alerts, the firing ones first; %d are not listed. store_states counts all of them.", maxExplainStore, ex.StoreTotal, left)
	}
}

// explainStore puts the store's own decision for the alerts that carry the given labels beside the reading of the
// configuration, and says where they differ.
func explainStore(ex *RoutingExplain, labels map[string]string, alerts []gettableAlert) {
	names := map[string]string{}
	for _, a := range alerts {
		names[a.Fingerprint] = a.Labels["alertname"]
	}
	storeInhibited, storeSilenced := false, false
	storeRecv := map[string]bool{}
	for _, a := range alerts {
		match := true
		for k, v := range labels {
			if a.Labels[k] != v {
				match = false
				break
			}
		}
		if !match {
			continue
		}
		sa := StoreAlert{Fingerprint: a.Fingerprint, State: stateOf(a), SilencedBy: a.Status.SilencedBy}
		for _, r := range a.Receivers {
			sa.Receivers = append(sa.Receivers, cut(r.Name, maxRoutingValue))
			storeRecv[r.Name] = true
		}
		for _, fp := range a.Status.InhibitedBy {
			sa.InhibitedBy = append(sa.InhibitedBy, InhibitedByRef{Fingerprint: fp, Alertname: cut(names[fp], maxRoutingValue)})
		}
		storeInhibited = storeInhibited || len(a.Status.InhibitedBy) > 0
		storeSilenced = storeSilenced || len(a.Status.SilencedBy) > 0
		ex.Store = append(ex.Store, sa)
	}
	countStore(ex)
	if len(ex.Store) == 0 {
		ex.Notes = append(ex.Notes, "No alert with these labels is in the store now: it is not firing, was not sent to this store, or carries other label values than the ones given.")
		return
	}
	predictedInhibit := false
	for _, h := range ex.Inhibit {
		predictedInhibit = predictedInhibit || h.Predicted
	}
	predictedSilence := false
	for _, sl := range ex.Silences {
		// a pending silence covers nothing yet
		predictedSilence = predictedSilence || (sl.State == "active" && len(sl.DependsOnLabelsNotGiven) == 0)
	}
	if storeInhibited && !predictedInhibit {
		loose := false
		for _, h := range ex.Inhibit {
			loose = loose || h.looseCount > 0
		}
		if loose {
			ex.Notes = append(ex.Notes, "The store holds an alert with these labels as inhibited; a rule under inhibit has a source that matches only with the equal labels not given left out (counted in its note, not in source_alerts): the store's decision stands.")
		} else {
			ex.Notes = append(ex.Notes, "The store holds an alert with these labels as inhibited, but the configuration reading finds no source alert that would inhibit them: the store's decision stands.")
		}
	}
	if !storeInhibited && predictedInhibit {
		ex.Notes = append(ex.Notes, "The configuration reading finds a source alert that would inhibit these labels, but the store does not hold an alert with them as inhibited: the store's decision stands.")
	}
	if storeSilenced && !predictedSilence {
		ex.Notes = append(ex.Notes, "The store holds an alert with these labels as silenced, but no silence listed here covers them with the labels given: the store's decision stands.")
	}
	if !storeSilenced && predictedSilence {
		ex.Notes = append(ex.Notes, "A silence listed here covers these labels, but the store does not hold an alert with them as silenced: the store's decision stands.")
	}
	var predicted []string
	for _, m := range ex.Matches {
		predicted = append(predicted, m.Receiver)
	}
	sort.Strings(predicted)
	var held []string
	for r := range storeRecv {
		held = append(held, cut(r, maxRoutingValue))
	}
	sort.Strings(held)
	if strings.Join(dedupe(predicted), "\x00") != strings.Join(held, "\x00") {
		ex.Notes = append(ex.Notes, "The receivers the store lists for an alert with these labels differ from those the routes give: the store's list stands.")
	}
}
