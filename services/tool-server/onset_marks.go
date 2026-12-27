// What began failing after each change, in the timeline's answer with AI_FAULT_ONSET on, out of the rows the same answer
// holds: in the events view the Warning events that came again and again (count 2 or more) and began after a rollout, in
// the changes view the containers that restarted and the node conditions that went bad after a change. For a rollout only
// its workload and its pods count, for any other change its namespace. symptom_after lists them; [] says the answer holds
// none, and is left out when the answer cannot say: its rows were cut before the change, or events were narrowed to one
// kind, one object or the Normal type. Logs, traces and metrics are not in the timeline, so [] does not clear a change their
// symptom follows. No read is added.

package main

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// symptomAfterMax is how many of them one change lists.
const symptomAfterMax = 3

const symptomAfterNote = "symptom_after lists what began failing again and again after each change, from this answer's rows only: " +
	"Warning events that came twice or more (events view), containers that restarted and node conditions that went bad (changes view), " +
	"of the rolled out workload and its pods for a rollout, else of its namespace. [] says none in these rows; a change without it could not be " +
	"compared here. Logs, traces and metrics are not read here: compare them before and after the change before naming it a cause, and a change " +
	"with [] is a cause only when they show the symptom began after it."

// symptomSignal is one failing thing a timeline answer shows and from when.
type symptomSignal struct {
	at        time.Time
	namespace string
	kind      string
	name      string
	text      string
}

var rolloutKinds = map[string]bool{"Deployment": true, "StatefulSet": true, "DaemonSet": true}

// the letters the API server names pods and pod template hashes from, and the longest generateName base it keeps before
// a pod's 5 of them (63 in all)
const (
	nameLetters   = "bcdfghjklmnpqrstvwxz2456789"
	hashLetters   = "bcdf456789" // a pod template hash: a number in decimal, each digit made one of the letters above
	generatedBase = 58
)

func allOf(s, letters string) bool { return s != "" && strings.Trim(s, letters) == "" }

// templateHash reports whether s is a pod template hash: a short one without a digit is a name's part ("db", "gw").
func templateHash(s string) bool {
	return len(s) >= 2 && len(s) <= 10 && allOf(s, hashLetters) && (len(s) >= 4 || strings.ContainsAny(s, "0123456789"))
}

// ownsObject reports whether kind/name of a signal is a pod or a ReplicaSet the rollout kind/workload makes, by the names
// its controller gives them (k8s-service's anomaly.PodPattern), so a sibling's whose name starts with this one's (cart,
// cart-api) is not: a Deployment's ReplicaSet <name>-<hash> and pod <name>-<hash>-<5 letters>, a DaemonSet's pod
// <name>-<5 letters>, a StatefulSet's <name>-<ordinal>.
func ownsObject(kind, workload, objectKind, object string) bool {
	head := workload + "-"
	if objectKind == "ReplicaSet" {
		hash, ok := strings.CutPrefix(object, head)
		return ok && kind == "Deployment" && templateHash(hash)
	}
	if objectKind != "Pod" {
		return false
	}
	if kind == "StatefulSet" {
		ordinal, ok := strings.CutPrefix(object, head)
		return ok && allOf(ordinal, "0123456789")
	}
	if len(object) < 5 || !allOf(object[len(object)-5:], nameLetters) {
		return false
	}
	base := object[:len(object)-5]
	if len(head) >= generatedBase {
		return base == head[:generatedBase]
	}
	if kind != "Deployment" {
		return base == head
	}
	rest, ok := strings.CutPrefix(base, head)
	hash, dashed := strings.CutSuffix(rest, "-")
	// a base cut at generatedBase may have lost the dash after the hash
	if !dashed { // the dash, and maybe the end of the hash, cut at generatedBase
		return ok && len(base) == generatedBase && len(hash) <= 10 && allOf(hash, hashLetters)
	}
	return ok && templateHash(hash)
}

// touches reports whether a signal can follow a change of kind/name in namespace: for a rollout its workload or a pod or
// ReplicaSet of it, for another change anything in its namespace, a node's for every change.
func (s symptomSignal) touches(kind, name, namespace string) bool {
	switch {
	case s.kind == "Node":
		return true
	case s.namespace != namespace:
		return false
	case rolloutKinds[kind]:
		return (s.kind == kind && s.name == name) || ownsObject(kind, name, s.kind, s.name)
	}
	return true
}

func timeOf(row map[string]interface{}, key string) time.Time {
	t, _ := time.Parse(time.RFC3339, fmt.Sprint(row[key]))
	return t
}

// markAfter sets symptom_after on each change row of rows (its time under timeKey) that covered says the signals reach.
func markAfter(rows []interface{}, timeKey string, signals []symptomSignal, covered func(time.Time) bool, isChange func(map[string]interface{}) bool) bool {
	sort.SliceStable(signals, func(i, j int) bool { return signals[i].at.Before(signals[j].at) })
	marked := false
	for _, r := range rows {
		row, _ := r.(map[string]interface{})
		at := timeOf(row, timeKey)
		if row == nil || at.IsZero() || !isChange(row) || !covered(at) {
			continue
		}
		kind, name, namespace := fmt.Sprint(row["kind"]), fmt.Sprint(row["name"]), fmt.Sprint(row["namespace"])
		after := []string{}
		more := 0
		for _, s := range signals {
			if s.at.Before(at) || !s.touches(kind, name, namespace) {
				continue
			}
			if len(after) == symptomAfterMax {
				more++
				continue
			}
			after = append(after, s.text)
		}
		if more > 0 {
			after = append(after, fmt.Sprintf("and %d more", more))
		}
		row["symptom_after"] = after
		marked = true
	}
	return marked
}

// changeLimitEffect is AI_CHANGE_LIMIT_EFFECT by the one switch rule (chart ai.changeLimitEffect), read at each call: the
// changes view asks k8s-service to measure what a change of a container's resources did to the pods after it.
func changeLimitEffect() bool { return config.EnvSwitch("AI_CHANGE_LIMIT_EFFECT") }

const limitEffectNote = "limit_effect is what the new pods of a resource change measured after it; it is not an event."

// noteLimitEffect says what limit_effect is beside symptom_after_note, when a change row of the answer has one (or says why not).
func noteLimitEffect(result map[string]interface{}, changes []interface{}) {
	if !changeLimitEffect() {
		return
	}
	for _, c := range changes {
		row, _ := c.(map[string]interface{})
		if row["limit_effect"] == nil && row["limit_effect_not_read"] == nil {
			continue
		}
		if note, ok := result["symptom_after_note"].(string); ok {
			result["symptom_after_note"] = note + " " + limitEffectNote
		} else {
			result["symptom_after_note"] = limitEffectNote
		}
		return
	}
}

// markEventsViewAfter marks the rollouts of the events view with the Warning events that kept coming after each.
func markEventsViewAfter(result map[string]interface{}, events, rollouts []interface{}, read, matching int, narrowedToOne bool, eventType string) {
	if !faultOnset() || narrowedToOne || strings.EqualFold(eventType, "Normal") {
		return
	}
	var signals []symptomSignal
	var oldest time.Time
	for _, e := range events {
		row, _ := e.(map[string]interface{})
		if t := timeOf(row, "last_seen"); !t.IsZero() && (oldest.IsZero() || t.Before(oldest)) {
			oldest = t
		}
		count, _ := row["count"].(float64)
		if fmt.Sprint(row["type"]) != "Warning" || count < 2 {
			continue
		}
		object, _ := row["involved_object"].(map[string]interface{})
		first := timeOf(row, "first_seen")
		if first.IsZero() {
			continue
		}
		kind, name := fmt.Sprint(object["kind"]), fmt.Sprint(object["name"])
		signals = append(signals, symptomSignal{at: first, namespace: fmt.Sprint(object["namespace"]), kind: kind, name: name,
			text: fmt.Sprintf("%s/%s %s ×%d from %s", kind, name, row["reason"], int(count), first.UTC().Format(time.RFC3339))})
	}
	whole := read >= matching
	covered := func(at time.Time) bool { return whole || (!oldest.IsZero() && oldest.Before(at)) }
	if markAfter(rollouts, "created_at", signals, covered, func(map[string]interface{}) bool { return true }) {
		result["symptom_after_note"] = symptomAfterNote
	}
}

// markChangesViewAfter marks the changes of the changes view with the restarts and the node conditions after each.
func markChangesViewAfter(result map[string]interface{}, changes []interface{}, total int, sourceRead func(string) bool) {
	if !faultOnset() || !sourceRead("pods") {
		return
	}
	var signals []symptomSignal
	var oldest time.Time
	symptom := func(row map[string]interface{}) bool {
		what, kind := fmt.Sprint(row["what"]), fmt.Sprint(row["kind"])
		if kind == "Pod" && what == "container restarted" {
			return true
		}
		if kind != "Node" || !strings.HasPrefix(what, "condition ") {
			return false
		}
		to := fmt.Sprint(row["to"])
		return (what == "condition Ready") != (to == "True")
	}
	for _, c := range changes {
		row, _ := c.(map[string]interface{})
		at := timeOf(row, "when")
		if row == nil || at.IsZero() {
			continue
		}
		if oldest.IsZero() || at.Before(oldest) {
			oldest = at
		}
		if !symptom(row) {
			continue
		}
		text := fmt.Sprintf("%s/%s %s", row["kind"], row["name"], row["what"])
		if reason, _ := row["reason"].(string); reason != "" {
			text += " (" + reason + ")"
		}
		signals = append(signals, symptomSignal{at: at, namespace: fmt.Sprint(row["namespace"]), kind: fmt.Sprint(row["kind"]), name: fmt.Sprint(row["name"]),
			text: text + " at " + at.UTC().Format(time.RFC3339)})
	}
	whole := len(changes) >= total
	covered := func(at time.Time) bool { return whole || (!oldest.IsZero() && oldest.Before(at)) }
	isChange := func(row map[string]interface{}) bool {
		kind := fmt.Sprint(row["kind"])
		return kind != "Pod" && kind != "Node"
	}
	if markAfter(changes, "when", signals, covered, isChange) {
		result["symptom_after_note"] = symptomAfterNote
	}
}
