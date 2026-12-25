package connectioncheck

import (
	"fmt"
	"math"
	"slices"
	"strings"
)

// The parts of AWSExporterQuery's answer. The exporter is YACE (v0.69.0 read): its tagging API counter exists from the
// start of the process and counts a call before it is sent, so it stays 0 only when the exporter never got AWS
// credentials; its CloudWatch counters appear with their first call, and count a call before it is sent too.
const (
	awsUp          = "yace"              // tagging API calls since the start
	awsUpBefore    = "yace_before"       // the same 15 minutes ago, of the series that are there now
	awsCalls       = "yace_calls"        // CloudWatch calls since the start
	awsCallsBefore = "yace_calls_before" // the same an hour ago, of the series that are there now
	awsCallsHour   = "yace_calls_1h"     // CloudWatch calls in the last hour
	awsErrors      = "yace_errors"       // failed CloudWatch calls since the start
	awsErrorsHour  = "yace_errors_1h"    // failed CloudWatch calls in the last hour
	awsSeries      = "aws_series"        // series of AWS resources the exporter serves now
	awsOtherExport = "cloudwatch_exporter"
)

const awsRowID = "aws_exporter"

// AWSExporterQuery is the one instant query of the row. Every part is grouped by the namespace label, so a label the
// scrape left on the exporter's series comes back with them; the AWS series are also grouped by their account.
func AWSExporterQuery(namespaceLabel string) string {
	const up = "yace_cloudwatch_resourcegrouptaggingapi_requests_total"
	const calls = "yace_cloudwatch_requests_total"
	parts := []struct{ id, agg, expr string }{
		{awsUp, "sum", up},
		{awsUpBefore, "sum", up + " offset 15m and " + up},
		{awsCalls, "sum", calls},
		// static and customNamespace jobs never call the tagging API: whether calls stopped is read off this counter
		{awsCallsBefore, "sum", calls + " offset 1h and " + calls},
		{awsCallsHour, "sum", "increase(" + calls + "[1h])"},
		{awsErrors, "sum", "yace_cloudwatch_request_errors"},
		{awsErrorsHour, "sum", "increase(yace_cloudwatch_request_errors[1h])"},
		{awsSeries, "count", `{__name__=~"aws_.+",account_id!=""}`},
		{awsOtherExport, "sum", "cloudwatch_requests_total"},
	}
	out := make([]string, len(parts))
	for i, p := range parts {
		by := namespaceLabel
		switch {
		case p.id == awsSeries:
			by += ", account_id"
		case p.id == awsOtherExport && namespaceLabel == "namespace":
			by += ", exported_namespace"
		}
		out[i] = fmt.Sprintf(`label_replace(%s by (%s) (%s), "m", "%s", "", "")`, p.agg, by, p.expr, p.id)
	}
	return strings.Join(out, " or ")
}

// AWSSample is one series of the answer: its part, the value of its namespace label and its value.
type AWSSample struct {
	Part      string
	Namespace string
	Account   string // of the AWS series only
	Exported  string // exported_namespace, of cloudwatch_exporter only
	Value     float64
}

// AWSExporterRow says how the CloudWatch exporter of the cluster stands. An install without one reads as off, never as
// something to fix. sharedName and sharedValue are the cluster label of a shared metrics store, "" otherwise.
// scopedReads is whether a grant limited to namespaces may read this Prometheus, where a namespace label matters.
func AWSExporterRow(samples []AWSSample, namespaceLabel, sharedName, sharedValue string, scopedReads bool) Row {
	has := map[string]bool{}
	sum := map[string]float64{}
	var namespaces, accounts []string
	for _, s := range samples {
		has[s.Part] = true
		sum[s.Part] += s.Value
		if s.Account != "" && !slices.Contains(accounts, s.Account) {
			accounts = append(accounts, s.Account)
		}
		// only what is served now: the parts that look back keep the label for an hour after the scrape drops it.
		// A value with "/" is CloudWatch's own namespace (AWS/ELB), not a Kubernetes one.
		current := s.Part == awsUp || s.Part == awsCalls || s.Part == awsSeries
		// cloudwatch_exporter has a namespace label of its own, CloudWatch's (AWS/ELB, ContainerInsights). The scrape's
		// namespace is there only when the metric's own was moved aside to exported_namespace.
		if s.Part == awsOtherExport {
			current = namespaceLabel != "namespace" || s.Exported != ""
		}
		if current && s.Namespace != "" && !strings.Contains(s.Namespace, "/") && !slices.Contains(namespaces, s.Namespace) {
			namespaces = append(namespaces, s.Namespace)
		}
	}
	yace, other := has[awsUp], has[awsOtherExport]
	gone := !yace && sum[awsCallsHour] > 0
	if !yace && !other && !gone {
		row := Row{ID: awsRowID, State: Off, Detail: "no CloudWatch exporter series"}
		if sharedName != "" && sharedValue != "" {
			row.Detail += fmt.Sprintf(" with %s=%q", sharedName, sharedValue)
		}
		return row
	}

	row := Row{ID: awsRowID, State: Ok}
	var says []string
	warn := func(text string) {
		row.State = Warn
		says = append(says, text)
	}
	logs := false
	switch {
	case yace:
		old := has[awsUpBefore]
		longRunning := has[awsCallsBefore]
		calls, hour := sum[awsCalls], math.Round(sum[awsCallsHour])
		failed := math.Round(sum[awsErrorsHour])
		const young = "the exporter was first scraped less than 15 minutes ago and has "
		switch {
		case calls == 0 && !old:
			row.State, logs = Unchecked, true
			says = append(says, young+"made no CloudWatch call yet: check again later")
		case calls == 0 && sum[awsUp] == 0:
			logs = true
			warn("the exporter has sent AWS no resource or metric request: it could not use its IAM role (the role annotation, the trust policy or the STS Region)")
		case calls == 0:
			logs = true
			warn("the exporter asked for tagged resources and has made no CloudWatch call: the role may not call tag:GetResources, or no resource carries the tags in searchTags")
		// only a counter that was there an hour ago can have stopped: a newer one shows no increase yet
		case longRunning && hour == 0:
			logs = true
			warn("the exporter made no CloudWatch call in the last hour")
		case failed > 0:
			logs = true
			warn(fmt.Sprintf("%.0f of %.0f CloudWatch calls failed in the last hour (IAM permission or throttling)", failed, math.Max(hour, failed)))
		case sum[awsSeries] == 0 && sum[awsErrors] > 0:
			logs = true
			warn("CloudWatch calls have failed and there is no AWS series: the role may lack a CloudWatch permission")
		case sum[awsSeries] == 0:
			row.State = Unchecked
			says = append(says, "CloudWatch calls show no error, but there is no AWS series yet: a new exporter needs a few minutes, and CloudWatch has nothing for a resource without traffic")
		default:
			say := "the CloudWatch exporter (YACE) is scraped"
			if hour > 0 {
				say += fmt.Sprintf("; %.0f CloudWatch API calls in the last hour", hour)
			}
			// a role that fails before its first CloudWatch call leaves no error count, only no series of its account
			if len(accounts) > 0 {
				say += fmt.Sprintf("; AWS series of %d account(s)", len(accounts))
			}
			says = append(says, say)
		}
		if other {
			warn("cloudwatch_exporter series are there too")
		}
	case gone:
		warn("the CloudWatch exporter made calls in the last hour but is not scraped now")
	default:
		says = append(says, "cloudwatch_exporter is scraped: it has no active maintainers, and Kubeast's AWS templates read the names of YACE")
	}

	if len(namespaces) > 0 && scopedReads {
		slices.Sort(namespaces)
		warn(fmt.Sprintf("the exporter's series carry %s=%s: a user limited to that namespace reads every AWS metric", namespaceLabel, listCapped(namespaces, 3)))
		row.Fix = &Fix{Kind: "values", Doc: DocAWS, Text: "serviceMonitor:\n  relabelings:\n    - action: labeldrop\n      regex: " + namespaceLabel}
	}
	if row.Fix == nil && logs {
		row.Fix = &Fix{Kind: "command", Doc: DocAWS, Text: "kubectl -n <exporter-namespace> logs deploy/<exporter-deployment>"}
	}
	row.Detail = strings.Join(says, ". ")
	return row
}
