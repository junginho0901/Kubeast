package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"time"
)

// Cluster states made up for the issues answer's tests: each a fault of one object and the failures it causes, among
// rows of other namespaces that fail for their own reasons. Each answers as k8s-service would: wiring rows, timing and
// (in a named namespace) changed_near with with_discovery, the owner of a pod row, a port's support and the namespaces'
// creation with with_shape, and the rows sorted as mergeEvents sorts them.

var fixtureNow = time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)

func ago(minutes float64) string {
	return fixtureNow.Add(-time.Duration(minutes * float64(time.Minute))).Format(time.RFC3339)
}

type fixtureRow struct {
	row           map[string]interface{}
	owner         string                   // with with_shape
	timing        map[string]interface{}   // with with_discovery
	near          []map[string]interface{} // with with_discovery in a named namespace
	discoveryOnly bool                     // a wiring row
	shapeOnly     bool                     // a row the wiring check gives with with_shape too
	shapeSeverity string                   // the severity with with_shape
	shapeMessage  string                   // added to the message with with_shape
	support       []string                 // with with_shape
}

type issuesFixture struct {
	name, about string
	faulty      string // the name of the object at fault
	namespace   string // the namespace the call names, "" for the cluster
	rows        []fixtureRow
	created     map[string]string // namespaces_created with with_shape
}

func fxRow(kind, ns, name, severity, reason, message string) map[string]interface{} {
	id := kind + "/" + name
	if ns != "" {
		id = kind + "/" + ns + "/" + name
	}
	row := map[string]interface{}{"id": id, "kind": kind, "name": name, "severity": severity}
	if ns != "" {
		row["namespace"] = ns
	}
	if reason != "" {
		row["reason"] = reason
	}
	if message != "" {
		row["message"] = message
	}
	return row
}

// fxPod is a pod row of a workload with its newest event and restarts, begun minutes ago.
func fxPod(ns, name, owner, severity, reason, message string, restarts, events int, began float64) fixtureRow {
	row := fxRow("Pod", ns, name, severity, reason, message)
	if restarts > 0 {
		row["restarts"] = restarts
	}
	if events > 0 {
		row["events"] = events
		row["last_seen"] = ago(1)
	}
	timing := map[string]interface{}{"first": ago(began), "last": ago(1), "still": "yes"}
	if restarts > 0 {
		timing["count"], timing["count_of"] = restarts, "restarts"
	} else if events > 0 {
		timing["count"], timing["count_of"] = events, "events"
	}
	return fixtureRow{row: row, owner: owner, timing: timing}
}

// fxWorkload is a workload's own row.
func fxWorkload(kind, ns, name, severity, reason, message string, began float64) fixtureRow {
	return fixtureRow{row: fxRow(kind, ns, name, severity, reason, message), timing: map[string]interface{}{"first": ago(began), "still": "yes"}}
}

// fxEvent is a row an object's newest Warning event made.
func fxEvent(kind, ns, name, reason, message string, count int, began float64) fixtureRow {
	row := fxRow(kind, ns, name, "warning", reason, message)
	row["events"], row["last_seen"] = count, ago(1)
	return fixtureRow{row: row, timing: map[string]interface{}{"count": count, "count_of": "events", "first": ago(began), "last": ago(1), "still": "yes"}}
}

// fxPodEvent is a row a pod's newest Warning event made, the pod made by owner.
func fxPodEvent(ns, name, owner, reason, message string, count int, began float64) fixtureRow {
	r := fxEvent("Pod", ns, name, reason, message, count, began)
	r.owner = owner
	return r
}

// noise is rows of namespaces that fail for their own reasons: what a busy cluster's check gives besides the fault.
func noise() []fixtureRow {
	var rows []fixtureRow
	for i, ns := range []string{"reports", "archive", "gallery", "mailer"} {
		owner := fmt.Sprintf("Deployment/%s/%s-indexer", ns, ns)
		rows = append(rows, fxWorkload("Deployment", ns, ns+"-indexer", "warning", "Unavailable", "available 1/2", 50+float64(i)))
		rows = append(rows, fxPod(ns, fmt.Sprintf("%s-indexer-5c8d7f9b4-%c2x", ns, 'a'+i), owner, "warning", "Restarted: Error", "", 4+i, 0, 40))
		rows = append(rows, fxPod(ns, fmt.Sprintf("%s-api-7b9c6d5f8-%c7k", ns, 'k'+i), "Deployment/"+ns+"/"+ns+"-api", "info", "Restarted: OOMKilled", "", 1, 0, 300))
		rows = append(rows, fxPodEvent(ns, fmt.Sprintf("%s-api-7b9c6d5f8-%c9q", ns, 'k'+i), "Deployment/"+ns+"/"+ns+"-api", "Unhealthy",
			"Readiness probe failed: Get \"http://10.244.3.17:8080/ready\": context deadline exceeded (Client.Timeout exceeded while awaiting headers)", 12+i, 30))
	}
	rows = append(rows,
		fxWorkload("CronJob", "batch", "nightly-export", "warning", "LastRunNotSucceeded", "last schedule "+ago(120)+", last success "+ago(1560), 120),
		fxWorkload("Job", "batch", "nightly-export-29384756", "warning", "Failed", "failed 6, succeeded 0", 120),
		fxWorkload("HorizontalPodAutoscaler", "archive", "archive-api", "info", "AtMaxReplicas", "current 10, max 10", 200),
		fxWorkload("DaemonSet", "monitoring", "node-exporter", "warning", "Unavailable", "ready 5/6", 90),
		fxPodEvent("monitoring", "node-exporter-x7k2p", "DaemonSet/monitoring/node-exporter", "BackOff",
			"Back-off restarting failed container node-exporter in pod node-exporter-x7k2p_monitoring(1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b)", 31, 90),
	)
	return rows
}

func crashPods(ns, workload, hash string, n int, message string, began float64) []fixtureRow {
	var rows []fixtureRow
	for i := 0; i < n; i++ {
		rows = append(rows, fxPod(ns, fmt.Sprintf("%s-%s-%c%c%c%c%c", workload, hash, 'p'+i, 'x', 'q'+i, '4', 'z'), "Deployment/"+ns+"/"+workload, "critical", "CrashLoopBackOff",
			fmt.Sprintf("BackOff: Back-off restarting failed container %s in pod %s-%s-%c%c%c%c%c_%s", workload, workload, hash, 'p'+i, 'x', 'q'+i, '4', 'z', ns), 6+i, 20+i, began))
	}
	return rows
}

func issuesFixtures() []issuesFixture {
	near := func(what, kind, name, relation string, minutes float64, note string) map[string]interface{} {
		ch := map[string]interface{}{"when": ago(minutes), "kind": kind, "name": name, "what": what, "relation": relation, "from_start": "1m0s before", "by": "helm"}
		if note != "" {
			ch["note"] = note
		}
		return ch
	}
	var out []issuesFixture

	// 1. A key removed from a ConfigMap: its workload's pods cannot start, those calling it crash.
	f := issuesFixture{name: "config-key", about: "a key removed from a ConfigMap", faulty: "ordering-settings"}
	f.rows = append(f.rows, fxWorkload("Deployment", "ordering", "ordering-api", "critical", "Unavailable", "available 0/3", 18))
	for i := 0; i < 3; i++ {
		f.rows = append(f.rows, fxPod("ordering", fmt.Sprintf("ordering-api-6d4f9b7c5-%c4m2t", 'a'+i), "Deployment/ordering/ordering-api", "critical", "CreateContainerConfigError",
			"Failed: Error: couldn't find key DB_HOST in ConfigMap ordering/ordering-settings", 0, 9, 18))
	}
	f.rows = append(f.rows, fixtureRow{row: fxRow("Service", "ordering", "ordering-api", "warning", "NoReadyEndpoints", "3 pods match its selector and none is ready, so requests to it find no ready endpoint"), shapeOnly: true})
	f.rows = append(f.rows, fxWorkload("Deployment", "tills", "tills-web", "critical", "Unavailable", "available 0/4", 15))
	f.rows = append(f.rows, crashPods("tills", "tills-web", "7c9d8f6b5", 4, "", 15)...)
	f.rows = append(f.rows, fxWorkload("Deployment", "invoicing", "invoicing-worker", "warning", "Unavailable", "available 1/2", 14))
	f.rows = append(f.rows, fxPod("invoicing", "invoicing-worker-5f6d8c7b9-z2v8n", "Deployment/invoicing/invoicing-worker", "warning", "Restarted: Error", "", 3, 0, 14))
	f.rows = append(f.rows, noise()...)
	out = append(out, f)

	// 2. A Service's selector names no pod (a typo): its callers' readiness fails, its own pods are fine.
	f = issuesFixture{name: "selector-typo", about: "a Service whose selector matches no pod", faulty: "lookup-index"}
	for i := 0; i < 4; i++ {
		f.rows = append(f.rows, fxPod("portal", fmt.Sprintf("portal-8b7c6d5f4-%c9w3e", 'a'+i), "Deployment/portal/portal", "warning", "Ready 0/1",
			"Unhealthy: Readiness probe failed: HTTP probe failed with statuscode: 503", 0, 40+i, 25))
	}
	f.rows = append(f.rows, fxWorkload("Deployment", "portal", "portal", "critical", "Unavailable", "available 0/4", 25))
	f.rows = append(f.rows, fixtureRow{row: fxRow("Service", "listings", "lookup-index", "warning", "NoReadyEndpoints", "its selector matches no pod, so requests to it find no endpoint"), shapeOnly: true})
	f.rows = append(f.rows, crashPods("suggest", "suggest-api", "6f5d4c3b2", 2, "", 24)...)
	f.rows = append(f.rows, fxWorkload("Deployment", "suggest", "suggest-api", "critical", "Unavailable", "available 0/2", 24))
	f.rows = append(f.rows, noise()...)
	out = append(out, f)

	// 3. A node stopped reporting: its pods' workloads are short, their new pods cannot be placed.
	f = issuesFixture{name: "node-down", about: "a node that stopped reporting", faulty: "worker-3"}
	f.rows = append(f.rows, fixtureRow{row: fxRow("Node", "", "worker-3", "critical", "NotReady", "NodeStatusUnknown Kubelet stopped posting node status."), timing: map[string]interface{}{"first": ago(22), "still": "yes"}})
	for i, ns := range []string{"members", "signin", "basket", "gallery"} {
		severity, msg := "critical", "available 0/2"
		if i == 3 {
			severity, msg = "warning", "available 1/2"
		}
		f.rows = append(f.rows, fxWorkload("Deployment", ns, ns+"-api", severity, "Unavailable", msg, 20))
		f.rows = append(f.rows, fxPod(ns, ns+"-api-9d8c7b6a5-r2d2x", "Deployment/"+ns+"/"+ns+"-api", "warning", "Phase Pending",
			"FailedScheduling: 0/4 nodes are available: 1 node(s) had untolerated taint {node.kubernetes.io/unreachable: }, 3 Insufficient cpu. preemption: 0/4 nodes are available: 4 No preemption victims found for incoming pod.", 0, 14, 20))
	}
	f.rows = append(f.rows, noise()...)
	out = append(out, f)

	// 4. An admission webhook's backend is down: no new pod can be made anywhere it applies.
	f = issuesFixture{name: "webhook-down", about: "a validating webhook whose backend is down", faulty: "policy-guard"}
	for _, ns := range []string{"remittance", "rosters", "parcels"} {
		f.rows = append(f.rows, fxWorkload("Deployment", ns, ns+"-api", "warning", "Unavailable", "available 1/3", 12))
		f.rows = append(f.rows, fxEvent("ReplicaSet", ns, ns+"-api-5b4c3d2e1", "FailedCreate",
			"Error creating: Internal error occurred: failed calling webhook \"validate.policy-guard.io\": failed to call webhook: Post \"https://policy-guard.security.svc:443/validate?timeout=10s\": dial tcp 10.96.4.12:443: connect: connection refused", 25, 12))
	}
	f.rows = append(f.rows, crashPods("legacy", "legacy-sync", "4c3b2a1f9", 3, "", 300)...)
	f.rows = append(f.rows, fxWorkload("Deployment", "legacy", "legacy-sync", "critical", "Unavailable", "available 0/3", 300))
	f.rows = append(f.rows, crashPods("analytics", "analytics-etl", "8e7d6c5b4", 2, "", 200)...)
	f.rows = append(f.rows, fxWorkload("Deployment", "analytics", "analytics-etl", "critical", "Unavailable", "available 0/2", 200))
	f.rows = append(f.rows, noise()...)
	out = append(out, f)

	// 5. A claim no StorageClass can provision: the database cannot start, its clients crash.
	f = issuesFixture{name: "pvc-pending", about: "a claim whose StorageClass does not exist", faulty: "pg-data"}
	pvc := fxEvent("PersistentVolumeClaim", "data", "pg-data", "ProvisioningFailed", "storageclass.storage.k8s.io \"fast-ssd\" not found", 30, 16)
	pvc.row["reason"], pvc.row["message"] = "Pending", "ProvisioningFailed: storageclass.storage.k8s.io \"fast-ssd\" not found"
	f.rows = append(f.rows, pvc)
	f.rows = append(f.rows, fxWorkload("StatefulSet", "data", "pg", "critical", "NotReady", "ready 0/1", 16))
	f.rows = append(f.rows, fxPod("data", "pg-0", "StatefulSet/data/pg", "warning", "Phase Pending",
		"FailedScheduling: 0/3 nodes are available: pod has unbound immediate PersistentVolumeClaims. preemption: 0/3 nodes are available: 3 Preemption is not helpful for scheduling.", 0, 8, 16))
	for _, w := range []string{"api", "jobs"} {
		f.rows = append(f.rows, fxWorkload("Deployment", "app", w, "critical", "Unavailable", "available 0/3", 15))
		f.rows = append(f.rows, crashPods("app", w, "6c5b4a3d2", 3, "", 15)...)
	}
	f.rows = append(f.rows, noise()...)
	out = append(out, f)

	// 6. The cluster DNS crashes: every workload that looks a name up fails.
	f = issuesFixture{name: "dns-down", about: "the cluster DNS crashing", faulty: "coredns"}
	f.rows = append(f.rows, fxWorkload("Deployment", "kube-system", "coredns", "critical", "Unavailable", "available 0/2", 11))
	for _, p := range []string{"coredns-5d78c9869d-8xk2p", "coredns-5d78c9869d-q7m4n"} {
		f.rows = append(f.rows, fxPod("kube-system", p, "Deployment/kube-system/coredns", "critical", "CrashLoopBackOff",
			"BackOff: Back-off restarting failed container coredns in pod "+p+"_kube-system", 7, 30, 11))
	}
	for _, ns := range []string{"members", "invoicing", "listings", "tills"} {
		f.rows = append(f.rows, fxWorkload("Deployment", ns, ns+"-api", "critical", "Unavailable", "available 0/2", 9))
		for _, suffix := range []string{"k2j9d", "m3n8b"} {
			f.rows = append(f.rows, fxPod(ns, ns+"-api-7f6e5d4c3-"+suffix, "Deployment/"+ns+"/"+ns+"-api", "critical", "CrashLoopBackOff",
				"BackOff: Back-off restarting failed container api; last log: dial tcp: lookup postgres.data.svc.cluster.local on 10.96.0.10:53: read udp 10.244.1.9:41832->10.96.0.10:53: i/o timeout", 5, 18, 9))
		}
	}
	f.rows = append(f.rows, noise()...)
	out = append(out, f)

	// 7. A namespace deployed minutes ago, one image tag wrong; a Service sends to a port its ready pods do not declare
	// and listen on all the same.
	created := func(kind, name, relation string) map[string]interface{} {
		return near("created", kind, name, relation, 6, "")
	}
	firstRollout := func(name string) map[string]interface{} {
		return near("rollout", "Deployment", name, "workload", 6, "no earlier revision is kept, so nothing is compared")
	}
	f = issuesFixture{name: "fresh-namespace", about: "a namespace deployed minutes ago, one image tag wrong", faulty: "ledger-worker", namespace: "ledger",
		created: map[string]string{"ledger": ago(6)}}
	nearOf := func(workload string) []map[string]interface{} {
		return []map[string]interface{}{firstRollout(workload), created("ConfigMap", "ledger-config", "config"), created("Service", workload, "selects_it")}
	}
	add := func(r fixtureRow, workload string) {
		r.near = nearOf(workload)
		f.rows = append(f.rows, r)
	}
	add(fxWorkload("Deployment", "ledger", "ledger-worker", "critical", "Unavailable", "available 0/2", 5), "ledger-worker")
	for _, s := range []string{"b8k2q", "t5w9z"} {
		add(fxPod("ledger", "ledger-worker-7f8e9d6c5-"+s, "Deployment/ledger/ledger-worker", "critical", "ImagePullBackOff",
			"Failed: Failed to pull image \"registry.example.internal/ledger-worker:v1.4.0-rc\": rpc error: code = NotFound desc = failed to pull and unpack image: not found", 0, 11, 5), "ledger-worker")
	}
	add(fxWorkload("Deployment", "ledger", "ledger-api", "critical", "Unavailable", "available 0/3", 4), "ledger-api")
	for i, r := range crashPods("ledger", "ledger-api", "5d6c7b8a9", 3, "", 4) {
		r.row["message"] = fmt.Sprintf("BackOff: Back-off restarting failed container api; last log: worker queue ledger-worker.ledger.svc:7000 not reachable (try %d)", i+3)
		add(r, "ledger-api")
	}
	add(fxWorkload("Deployment", "ledger", "ledger-web", "warning", "Unavailable", "available 1/2", 4), "ledger-web")
	add(fxPod("ledger", "ledger-web-6a5b4c3d2-j7h3k", "Deployment/ledger/ledger-web", "warning", "Restarted: Error", "", 2, 0, 4), "ledger-web")
	port := fixtureRow{row: fxRow("Service", "ledger", "ledger-web", "warning", "TargetPortNotExposed",
		"port 80 (web) sends to port 8080, which 2 of the 2 pods its selector matches do not declare among the ports they do declare (ledger-web-6a5b4c3d2-j7h3k, ledger-web-6a5b4c3d2-m2n8p): connections to them there may be refused"),
		discoveryOnly: true, shapeSeverity: "info",
		shapeMessage: "; nothing else read supports it: its pods are ready endpoints, no probe failure names the port and no Warning event is about the Service or names it with a connection failure — a pod may listen on a port it does not declare"}
	port.row["id"] = "Service/ledger/ledger-web/TargetPortNotExposed/80"
	f.rows = append(f.rows, port)
	out = append(out, f)

	// 8. A Secret a gateway mounts is gone: its pods never start, the services behind it crash calling it.
	f = issuesFixture{name: "secret-missing", about: "a Secret a gateway mounts that is gone", faulty: "gateway-tls"}
	f.rows = append(f.rows, fxWorkload("Deployment", "edge", "gateway", "critical", "Unavailable", "available 0/2", 13))
	for _, s := range []string{"h2k8l", "w9c4v"} {
		f.rows = append(f.rows, fxPod("edge", "gateway-6b7c8d9e1-"+s, "Deployment/edge/gateway", "warning", "Phase Pending, ContainerCreating",
			"FailedMount: MountVolume.SetUp failed for volume \"tls\" : secret \"gateway-tls\" not found", 0, 16, 13))
	}
	for _, ns := range []string{"members", "ordering", "partners"} {
		f.rows = append(f.rows, fxWorkload("Deployment", ns, ns+"-api", "critical", "Unavailable", "available 0/2", 12))
		f.rows = append(f.rows, crashPods(ns, ns+"-api", "3b4c5d6e7", 2, "", 12)...)
	}
	f.rows = append(f.rows, noise()...)
	out = append(out, f)
	return out
}

// answer is what k8s-service gives a call with query q.
func (f issuesFixture) answer(q url.Values) string {
	discovery, shape, namespace := q.Get("with_discovery") == "true", q.Get("with_shape") == "true", q.Get("namespace")
	rank := map[string]int{"critical": 0, "warning": 1, "info": 2}
	var rows []map[string]interface{}
	for _, r := range f.rows {
		ns, _ := r.row["namespace"].(string)
		if (r.discoveryOnly && !discovery) || (r.shapeOnly && !(discovery && shape)) || (namespace != "" && ns != namespace && r.row["kind"] != "Node") {
			continue
		}
		row := make(map[string]interface{}, len(r.row)+4)
		for k, v := range r.row {
			row[k] = v
		}
		if discovery && r.timing != nil {
			row["timing"] = r.timing
		}
		if discovery && namespace != "" && len(r.near) > 0 {
			row["changed_near"] = r.near
		}
		if shape {
			if r.owner != "" {
				row["owner"] = r.owner
			}
			if r.shapeSeverity != "" {
				row["severity"] = r.shapeSeverity
			}
			if r.shapeMessage != "" {
				row["message"] = row["message"].(string) + r.shapeMessage
			}
			if len(r.support) > 0 {
				row["support"] = r.support
			}
		}
		rows = append(rows, row)
	}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if rank[a["severity"].(string)] != rank[b["severity"].(string)] {
			return rank[a["severity"].(string)] < rank[b["severity"].(string)]
		}
		if a["kind"] != b["kind"] {
			return a["kind"].(string) < b["kind"].(string)
		}
		return a["id"].(string) < b["id"].(string)
	})
	reply := map[string]interface{}{"window_minutes": 60, "generated_at": fixtureNow.Format(time.RFC3339), "issues": rows}
	if shape {
		created := map[string]string{}
		for ns, at := range f.created {
			created[ns] = at
		}
		for _, row := range rows {
			if ns, _ := row["namespace"].(string); ns != "" && created[ns] == "" {
				created[ns] = ago(24 * 60)
			}
		}
		reply["namespaces_created"] = created
	}
	out, _ := json.Marshal(reply)
	return string(out)
}
