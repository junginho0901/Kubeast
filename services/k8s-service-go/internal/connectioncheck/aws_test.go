package connectioncheck

import (
	"strings"
	"testing"
)

func TestAWSExporterRow(t *testing.T) {
	s := func(part string, v float64) AWSSample { return AWSSample{Part: part, Value: v} }
	working := []AWSSample{s(awsUp, 8), s(awsUpBefore, 7), s(awsCalls, 40), s(awsCallsBefore, 30), s(awsCallsHour, 22), s(awsErrors, 1), s(awsErrorsHour, 0), s(awsSeries, 90)}
	with := func(base []AWSSample, part string, v float64) []AWSSample {
		var out []AWSSample
		for _, x := range base {
			if x.Part != part {
				out = append(out, x)
			}
		}
		if v >= 0 {
			out = append(out, s(part, v))
		}
		return out
	}
	labelled := func(ns string) []AWSSample {
		return append(with(working, awsSeries, -1), AWSSample{Part: awsSeries, Namespace: ns, Value: 90})
	}
	for name, c := range map[string]struct {
		samples []AWSSample
		state   State
		says    string
		fix     string // the fix's kind, "" for no fix
	}{
		"no exporter":                                       {nil, Off, "no CloudWatch exporter series", ""},
		"unrelated aws series":                              {[]AWSSample{s(awsSeries, 3)}, Off, "no CloudWatch exporter series", ""},
		"working, one old error":                            {working, Ok, "22 CloudWatch API calls", ""},
		"young, no call":                                    {[]AWSSample{s(awsUp, 0)}, Unchecked, "check again later", "command"},
		"no credentials":                                    {[]AWSSample{s(awsUp, 0), s(awsUpBefore, 0)}, Warn, "could not use its IAM role", "command"},
		"no tag permission or tags":                         {[]AWSSample{s(awsUp, 8), s(awsUpBefore, 7)}, Warn, "tag:GetResources", "command"},
		"calls stopped":                                     {with(working, awsCallsHour, 0), Warn, "no CloudWatch call in the last hour", "command"},
		"calls fail":                                        {with(working, awsErrorsHour, 4), Warn, "4 of 22", "command"},
		"denied since the start":                            {with(with(working, awsSeries, -1), awsErrors, 2), Warn, "lack a CloudWatch permission", "command"},
		"no data yet":                                       {with(with(working, awsSeries, -1), awsErrors, -1), Unchecked, "no AWS series yet", ""},
		"not scraped now":                                   {[]AWSSample{s(awsCallsHour, 9)}, Warn, "not scraped now", ""},
		"other exporter":                                    {[]AWSSample{s(awsOtherExport, 12)}, Ok, "no active maintainers", ""},
		"restarted after an IAM fix":                        {[]AWSSample{s(awsUp, 6), s(awsUpBefore, 0), s(awsCalls, 40), s(awsSeries, 90)}, Ok, "is scraped", ""},
		"label only on old series":                          {append(with(working, awsErrors, -1), AWSSample{Part: awsCallsHour, Namespace: "cloudwatch-exporter"}, AWSSample{Part: awsErrorsHour, Namespace: "cloudwatch-exporter"}, AWSSample{Part: awsUpBefore, Namespace: "cloudwatch-exporter"}), Ok, "API calls", ""},
		"static jobs that stopped":                          {[]AWSSample{s(awsUp, 0), s(awsUpBefore, 0), s(awsCalls, 500), s(awsCallsBefore, 480), s(awsCallsHour, 0)}, Warn, "no CloudWatch call in the last hour", "command"},
		"half an hour between scrapes, new":                 {[]AWSSample{s(awsUp, 6), s(awsUpBefore, 6), s(awsCalls, 40), s(awsCallsHour, 0), s(awsSeries, 90)}, Ok, "is scraped", ""},
		"other exporter, the scrape's namespace":            {[]AWSSample{{Part: awsOtherExport, Namespace: "monitoring", Exported: "AWS/ELB", Value: 12}}, Warn, "namespace=monitoring", "values"},
		"other exporter, CloudWatch's name without a slash": {[]AWSSample{{Part: awsOtherExport, Namespace: "ContainerInsights", Value: 12}}, Ok, "no active maintainers", ""},
		"two accounts":                                      {append(with(working, awsSeries, -1), AWSSample{Part: awsSeries, Account: "111111111111", Value: 4}, AWSSample{Part: awsSeries, Account: "222222222222", Value: 5}), Ok, "AWS series of 2 account(s)", ""},
		"both":                                              {with(working, awsOtherExport, 12), Warn, "are there too", ""},
		"namespace label":                                   {labelled("monitoring"), Warn, "namespace=monitoring", "values"},
		"CloudWatch's own namespace":                        {labelled("AWS/ELB"), Ok, "API calls", ""},
	} {
		row := AWSExporterRow(c.samples, "namespace", "", "", true)
		kind := ""
		if row.Fix != nil {
			kind = row.Fix.Kind
		}
		if row.ID != "aws_exporter" || row.State != c.state || !strings.Contains(row.Detail, c.says) || kind != c.fix {
			t.Errorf("%s: %+v (fix %q)", name, row, kind)
		}
	}
	// a new exporter's counters show no increase yet: no count is said rather than none
	fresh := AWSExporterRow([]AWSSample{s(awsUp, 6), s(awsUpBefore, 0), s(awsCalls, 40), s(awsCallsHour, 0.2), s(awsErrorsHour, 0), s(awsSeries, 90)}, "namespace", "", "", true)
	if strings.Contains(fresh.Detail, "0 CloudWatch") {
		t.Errorf("fresh: %+v", fresh)
	}
	shared := AWSExporterRow(nil, "namespace", "cluster", "prod", true)
	if shared.State != Off || !strings.Contains(shared.Detail, `cluster="prod"`) || shared.Fix != nil {
		t.Errorf("shared store: %+v", shared)
	}
	other := AWSExporterRow([]AWSSample{{Part: awsUp, Namespace: "cw", Value: 1}}, "k8s_namespace_name", "", "", true)
	if other.Fix == nil || !strings.HasSuffix(other.Fix.Text, "regex: k8s_namespace_name") {
		t.Errorf("another namespace label: %+v", other.Fix)
	}
}

// With no switch that lets a grant limited to namespaces read Prometheus, a namespace label exposes nothing.
func TestAWSExporterRowNamespaceLabelWithoutScopedReads(t *testing.T) {
	row := AWSExporterRow([]AWSSample{{Part: awsUp, Namespace: "monitoring", Value: 8}, {Part: awsCalls, Value: 40}, {Part: awsSeries, Namespace: "monitoring", Value: 90}}, "namespace", "", "", false)
	if row.State != Ok || row.Fix != nil || strings.Contains(row.Detail, "namespace") {
		t.Errorf("%+v", row)
	}
}

func TestAWSExporterQuery(t *testing.T) {
	q := AWSExporterQuery("k8s_namespace_name")
	if n := strings.Count(q, "by (k8s_namespace_name"); n != 9 || strings.Count(q, " or ") != 8 {
		t.Errorf("parts: %d, %s", n, q)
	}
	// 15 minutes ago only of the series there are now: a replaced exporter pod must not count as the old one
	const up = "yace_cloudwatch_resourcegrouptaggingapi_requests_total"
	if !strings.Contains(q, "("+up+" offset 15m and "+up+")") || !strings.Contains(q, "count by (k8s_namespace_name, account_id)") {
		t.Errorf("%s", q)
	}
	const calls = "yace_cloudwatch_requests_total"
	if !strings.Contains(q, "("+calls+" offset 1h and "+calls+")") || !strings.Contains(q, "(cloudwatch_requests_total)") {
		t.Errorf("calls an hour ago, cloudwatch_exporter as it is now: %s", q)
	}
	if std := AWSExporterQuery("namespace"); !strings.Contains(std, "sum by (namespace, exported_namespace) (cloudwatch_requests_total)") {
		t.Errorf("%s", std)
	}
}
