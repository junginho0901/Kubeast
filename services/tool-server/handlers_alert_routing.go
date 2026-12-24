// alerts_list with routing=true (AI_ALERT_ROUTING, chart ai.alertRouting, off by default): where the alert store sends
// alerts. k8s-service reads the store's status and answers the route tree, the receivers by name and kind with their
// listed non-secret settings (a secret, token or URL is only said to be set) and, for an alert name or labels, the
// routes such an alert takes.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// alertRoutingMaxBytes is the most an answer of the routing holds.
const alertRoutingMaxBytes = 256 << 10

const routingNoConfigAlternative = "The alert store did not give its configuration, so where alerts go cannot be read. Call alerts_list without routing for the alerts and their states, and say that routes and inhibit rules are not visible here."

// alertStoreNote is written in front of every answer: nothing in it says which object the store is, and no address is given.
const alertStoreNote = "Kubeast reads the alert store set in its chart value features.alertStore.url. This answer does not say which cluster, namespace or object that is: an Alertmanager found by name may be another one. Before naming an object to edit or restart, say that it is not confirmed to be this store."

// receiverSettingsAbout is written before receiver_settings where a field of them is only said to be set.
const receiverSettingsAbout = "A field in set is configured but its value is not given here; it is in the configuration the store runs with. The Alerts screens show a receiver's name, kind and number of routes only."

// alertRouting is AI_ALERT_ROUTING by the one switch rule, read at each call.
func alertRouting() bool { return config.EnvSwitch("AI_ALERT_ROUTING") }

func handleAlertRouting(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	q := url.Values{"settings": {"true"}} // the receivers' listed settings, which the screen does not ask for
	if name := strings.TrimSpace(argString(args, "alertname", "")); name != "" {
		q.Set("alertname", name)
	}
	labels := argStringMap(args, "alert_labels")
	keys := make([]string, 0, len(labels))
	for k := range labels {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		q.Add("label", k+"="+labels[k])
	}
	status, body, err := k8sServiceGet(ctx, headers, "/alertstore/routing", q)
	if err != nil {
		return "", err
	}
	// a store that answers its status with no configuration: the alert store is there, so the "none configured" words
	// of the alternative would be wrong; the reason is k8s-service's, the way out is the alerts and silences read
	if detail := detailOf(body); status == http.StatusNotFound && strings.Contains(detail, "without a configuration") {
		out, err := marshalJSON(map[string]interface{}{"status": "unavailable", "feature": "alertStore", "reason": detail, "alternative": routingNoConfigAlternative})
		return out, err
	}
	reply, out, err := featureReply("alertStore", alertsAlternative, status, body)
	if err != nil || out != "" {
		return out, err
	}
	// explain first (the model reads a long answer to its length), then the receivers; the rule list and the tree
	// last, since they are the first to go when the answer is past its size
	// receiver_settings goes last without an explain: past the model's length it is what is cut, never the tree
	first, last := []string{"alert_store_note", "explain", "receivers"}, []string{"inhibit", "route", "intervals", "evaluated_at", "receiver_settings_note", "receiver_settings_about", "receiver_settings"}
	reply["alert_store_note"] = alertStoreNote
	ex, _ := reply["explain"].(map[string]interface{})
	for _, key := range []string{"inhibit", "silences"} {
		if items, ok := ex[key].([]interface{}); ok { // how many there were stays in front when the list is cut behind
			if ex[key+"_total"] == nil { // k8s-service counts the silences before it cuts them
				ex[key+"_total"] = len(items)
			}
		}
	}
	// the intervals of one alert's routes are in the explain; the whole configuration's beside them would say them twice
	if ex["intervals"] != nil {
		delete(reply, "intervals")
		delete(reply, "evaluated_at")
	}
	splitBlocking(ex)
	if err := receiverSettings(reply, ex, first, last); err != nil {
		return "", err
	}
	answer, err := marshalRouting(reply, first, last)
	if err != nil || len(answer) <= alertRoutingMaxBytes {
		return answer, err
	}
	reply["truncated"] = true
	delete(reply, "inhibit")
	// the explain keeps its routes, its store line and its notes; its lists of rules and silences give way first
	capList(ex, "silences", 5)
	capList(ex, "inhibit", 10)
	delete(ex, "silences_other")
	delete(ex, "inhibit_other")
	answer, err = marshalRouting(reply, first, last)
	if err != nil || len(answer) <= alertRoutingMaxBytes {
		return answer, err
	}
	reply["route"] = "omitted: the route tree is past the answer's size; see explain for one alert and receivers for where alerts go"
	delete(reply, "intervals")
	delete(reply, "evaluated_at")
	if rs, ok := reply["receivers"].([]interface{}); ok && len(rs) > 200 {
		reply["receivers"] = rs[:200]
	}
	answer, err = marshalRouting(reply, first, nil)
	if err != nil || len(answer) <= alertRoutingMaxBytes {
		return answer, err
	}
	delete(reply, "explain")
	return marshalOrdered(reply, nil, nil)
}

// blockingFront is the most silences and the most inhibit rules written before the routes, sourcesFront the most
// source alerts named in each of those rules.
const (
	blockingFront = 4
	sourcesFront  = 2
)

// splitBlocking leaves in silences and inhibit what mutes these labels now (a running silence that covers them for
// sure, a rule with a source in the store), at most blockingFront of each, and moves the rest, in their order, to
// silences_other and inhibit_other, which are written after the routes: however many there are, the routes and what
// mutes now stay in the characters the model reads.
func splitBlocking(ex map[string]interface{}) {
	split := func(key string, now func(map[string]interface{}) bool) {
		items, ok := ex[key].([]interface{})
		if !ok {
			return
		}
		var blocking, other []interface{}
		for _, it := range items {
			if row, _ := it.(map[string]interface{}); now(row) && len(blocking) < blockingFront {
				blocking = append(blocking, it)
			} else {
				other = append(other, it)
			}
		}
		delete(ex, key)
		if blocking != nil {
			ex[key] = blocking
		}
		if other != nil {
			ex[key+"_other"] = other
		}
	}
	split("silences", func(r map[string]interface{}) bool {
		return r["state"] == "active" && r["depends_on_labels_not_given"] == nil
	})
	split("inhibit", func(r map[string]interface{}) bool { return r["predicted"] == true })
	rules, _ := ex["inhibit"].([]interface{})
	for _, it := range rules {
		row, _ := it.(map[string]interface{})
		sources, _ := row["source_alerts"].([]interface{})
		if len(sources) <= sourcesFront {
			continue
		}
		row["source_alerts"] = sources[:sourcesFront]
		count, _ := row["source_count"].(float64)
		row["source_alerts_left_out"] = max(int(count), len(sources)) - sourcesFront
	}
}

// The model reads answerRead characters of an answer. The receivers' settings take at most receiverSettingsMax of
// it, and of an explain whose answer is already past that length at most receiverSettingsReached.
const (
	answerRead              = 6000
	receiverSettingsMax     = 2500
	receiverSettingsReached = 1000
)

// receiverSettings moves the settings k8s-service gave with the receivers to receiver_settings. With an explain, those
// of the receivers the alert reaches (its routes and the store's line) go into it after the routes, as many as there
// is room for, and no other's are given; with none, they are written after everything else.
func receiverSettings(reply, ex map[string]interface{}, first, last []string) error {
	rows, _ := reply["receivers"].([]interface{})
	reached := map[interface{}]bool{}
	matches, _ := ex["matches"].([]interface{})
	for _, m := range matches {
		row, _ := m.(map[string]interface{})
		reached[row["receiver"]] = true
	}
	stored, _ := ex["store"].([]interface{})
	for _, a := range stored {
		row, _ := a.(map[string]interface{})
		names, _ := row["receivers"].([]interface{})
		for _, n := range names {
			reached[n] = true
		}
	}
	var all []map[string]interface{}
	for _, r := range rows {
		row, _ := r.(map[string]interface{})
		settings, ok := row["settings"]
		if !ok {
			continue
		}
		one := map[string]interface{}{"name": row["name"], "settings": settings}
		if omitted := row["settings_omitted"]; omitted != nil {
			one["settings_omitted"] = omitted
		}
		delete(row, "settings")
		delete(row, "settings_omitted")
		if ex == nil || reached[row["name"]] {
			all = append(all, one)
		}
	}
	if len(all) == 0 {
		return nil
	}
	budget, into := receiverSettingsMax, reply
	if ex != nil {
		into = ex
		whole, err := marshalRouting(reply, first, last)
		if err != nil {
			return err
		}
		upTo := map[string]interface{}{}
		for _, k := range explainBlocking {
			if v, ok := ex[k]; ok {
				upTo[k] = v
			}
		}
		front, err := json.Marshal(upTo)
		if err != nil {
			return err
		}
		// the two texts of the answer are read with the settings: the store's note stands before the explain (whole counts
		// it already, front does not), and what is said about the settings before them
		keys := len(`,"receiver_settings":[]`)
		about := 0
		if slices.ContainsFunc(all, hasSetField) {
			about = len(`,"receiver_settings_about":""`) + len(receiverSettingsAbout)
		}
		note := len(`"alert_store_note":"","explain":,`) + len(alertStoreNote)
		room := max(answerRead-len(whole)-about-keys, min(receiverSettingsReached, answerRead-len(front)-note-about-keys))
		budget = min(receiverSettingsMax, max(room, 0))
	}
	var picked []interface{}
	used, anySet := 0, false
	for _, one := range all {
		size, err := json.Marshal(one)
		if err != nil {
			return err
		}
		// a receiver that does not fit gives its first integrations, as many as do, and counts the rest; it is left out
		// only where its first alone does not
		for items, _ := one["settings"].([]interface{}); used+len(size) > budget && len(items) > 1; {
			items = items[:len(items)-1]
			omitted, _ := one["settings_omitted"].(float64)
			one["settings"], one["settings_omitted"] = items, omitted+1
			if size, err = json.Marshal(one); err != nil {
				return err
			}
		}
		if used+len(size) > budget {
			continue
		}
		used += len(size)
		picked = append(picked, one)
		anySet = anySet || hasSetField(one)
	}
	if picked != nil {
		into["receiver_settings"] = picked
	}
	if anySet {
		into["receiver_settings_about"] = receiverSettingsAbout
	}
	if left := len(all) - len(picked); left > 0 {
		note := fmt.Sprintf("The settings of %d receivers are not shown (answer size).", left)
		if ex == nil {
			note += " Give alertname and alert_labels for those of the receivers an alert reaches."
		}
		into["receiver_settings_note"] = note
	}
	return nil
}

// hasSetField reports a receiver's settings with a field that is only said to be set.
func hasSetField(one map[string]interface{}) bool {
	integrations, _ := one["settings"].([]interface{})
	return slices.ContainsFunc(integrations, func(it interface{}) bool {
		in, _ := it.(map[string]interface{})
		set, _ := in["set"].([]interface{})
		return len(set) > 0
	})
}

// explainBlocking are the explain's first fields: what the store decided, what mutes now, and the routes taken with
// their receivers. explainFirst and explainLast are the order of all of them. The model reads the start of an answer
// to its length (6,000 characters, 12,000 for a cause question), and a map's keys are written by name otherwise.
var (
	explainBlocking = []string{"labels", "store_total", "store_states", "store_note", "store", "store_time_note", "silences_total", "silences_blocking", "silences", "inhibit_total", "inhibit_note", "inhibit", "matches"}
	explainFirst    = append(append([]string{}, explainBlocking...), "receiver_settings_note", "receiver_settings_about", "receiver_settings", "notes", "evaluated_at", "intervals", "config_hash", "read_at")
	explainLast     = []string{"ended_silences", "silences_other", "inhibit_other"}
)

// marshalRouting is marshalOrdered with the explain, a map from the decoding of k8s-service's answer, written in its own order.
func marshalRouting(reply map[string]interface{}, first, last []string) (string, error) {
	out := make(map[string]interface{}, len(reply))
	for k, v := range reply {
		out[k] = v
	}
	if ex, ok := reply["explain"].(map[string]interface{}); ok {
		s, err := marshalOrdered(ex, explainFirst, explainLast)
		if err != nil {
			return "", err
		}
		out["explain"] = json.RawMessage(s)
	}
	return marshalOrdered(out, first, last)
}
