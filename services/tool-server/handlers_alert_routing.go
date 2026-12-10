// alerts_list with routing=true (AI_ALERT_ROUTING, chart ai.alertRouting, off by default): where the alert store sends
// alerts. k8s-service reads the store's status and answers the route tree, the receivers by name and kind and, for an
// alert name or labels, the routes such an alert takes; no receiver setting (URL, token, address) is read or kept.

package main

import (
	"context"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// alertRoutingMaxBytes is the most an answer of the routing holds.
const alertRoutingMaxBytes = 256 << 10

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
	reply, out, err := featureReply("alertStore", alertsAlternative, status, body)
	if err != nil || out != "" {
		return out, err
	}
	answer, err := marshalOrdered(reply, []string{"explain", "receivers"}, []string{"route"})
	if err != nil || len(answer) <= alertRoutingMaxBytes {
		return answer, err
	}
	reply["route"] = "omitted: the route tree is past the answer's size; see explain for one alert and receivers for where alerts go"
	reply["truncated"] = true
	if rs, ok := reply["receivers"].([]interface{}); ok && len(rs) > 200 {
		reply["receivers"] = rs[:200]
	}
	answer, err = marshalOrdered(reply, []string{"explain", "receivers"}, nil)
	if err != nil || len(answer) <= alertRoutingMaxBytes {
		return answer, err
	}
	delete(reply, "explain")
	return marshalOrdered(reply, nil, nil)
}
