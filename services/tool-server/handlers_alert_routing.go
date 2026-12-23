// alerts_list with routing=true (AI_ALERT_ROUTING, chart ai.alertRouting, off by default): where the alert store sends
// alerts. k8s-service reads the store's status and answers the route tree, the receivers by name and kind and, for an
// alert name or labels, the routes such an alert takes; no receiver setting (URL, token, address) is read or kept.

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// alertRoutingMaxBytes is the most an answer of the routing holds.
const alertRoutingMaxBytes = 256 << 10

const routingNoConfigAlternative = "The alert store did not give its configuration, so where alerts go cannot be read. Call alerts_list without routing for the alerts and their states, and say that routes and inhibit rules are not visible here."

// alertRouting is AI_ALERT_ROUTING by the one switch rule, read at each call.
func alertRouting() bool { return config.EnvSwitch("AI_ALERT_ROUTING") }

func handleAlertRouting(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	q := url.Values{}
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
	first, last := []string{"explain", "receivers"}, []string{"inhibit", "route", "intervals", "evaluated_at"}
	ex, _ := reply["explain"].(map[string]interface{})
	for _, key := range []string{"inhibit", "silences"} {
		if items, ok := ex[key].([]interface{}); ok { // how many there were stays in front when the list is cut behind
			ex[key+"_total"] = len(items)
		}
	}
	// the intervals of one alert's routes are in the explain; the whole configuration's beside them would say them twice
	if ex["intervals"] != nil {
		delete(reply, "intervals")
		delete(reply, "evaluated_at")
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

// explainFirst and explainLast are the order of the explain's own fields: the routes and the store's decision first,
// its long lists last. The model reads the start of an answer to its length (6,000 characters, 12,000 for a cause
// question), and a map's keys are written by name otherwise, which puts the store's decision after the lists.
var (
	explainFirst = []string{"labels", "matches", "evaluated_at", "intervals", "store", "store_time_note", "notes", "inhibit_note", "inhibit_total", "silences_total", "config_hash", "read_at"}
	explainLast  = []string{"inhibit", "silences"}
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
