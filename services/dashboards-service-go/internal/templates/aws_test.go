package templates

import (
	"os"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

const exporterValues = "../../../../deploy/examples/target-cluster/yace-values.yaml"

type cloudWatch struct{ job, metric, statistic string }

// The series YACE v0.69.0 names for the metrics of the example values, written out by hand.
var exporterSeries = map[string]cloudWatch{
	"aws_applicationelb_request_count_sum":              {"AWS/ApplicationELB", "RequestCount", "Sum"},
	"aws_applicationelb_httpcode_target_5_xx_count_sum": {"AWS/ApplicationELB", "HTTPCode_Target_5XX_Count", "Sum"},
	"aws_applicationelb_httpcode_elb_5_xx_count_sum":    {"AWS/ApplicationELB", "HTTPCode_ELB_5XX_Count", "Sum"},
	"aws_applicationelb_active_connection_count_sum":    {"AWS/ApplicationELB", "ActiveConnectionCount", "Sum"},
	"aws_applicationelb_target_response_time_average":   {"AWS/ApplicationELB", "TargetResponseTime", "Average"},
	"aws_applicationelb_healthy_host_count_minimum":     {"AWS/ApplicationELB", "HealthyHostCount", "Minimum"},
	"aws_applicationelb_un_healthy_host_count_maximum":  {"AWS/ApplicationELB", "UnHealthyHostCount", "Maximum"},
	"aws_applicationelb_un_healthy_host_count_minimum":  {"AWS/ApplicationELB", "UnHealthyHostCount", "Minimum"},
	"aws_networkelb_active_flow_count_average":          {"AWS/NetworkELB", "ActiveFlowCount", "Average"},
	"aws_networkelb_new_flow_count_sum":                 {"AWS/NetworkELB", "NewFlowCount", "Sum"},
	"aws_networkelb_processed_bytes_sum":                {"AWS/NetworkELB", "ProcessedBytes", "Sum"},
	"aws_networkelb_tcp_target_reset_count_sum":         {"AWS/NetworkELB", "TCP_Target_Reset_Count", "Sum"},
	"aws_networkelb_healthy_host_count_minimum":         {"AWS/NetworkELB", "HealthyHostCount", "Minimum"},
	"aws_networkelb_un_healthy_host_count_maximum":      {"AWS/NetworkELB", "UnHealthyHostCount", "Maximum"},
	"aws_networkelb_un_healthy_host_count_minimum":      {"AWS/NetworkELB", "UnHealthyHostCount", "Minimum"},
	"aws_natgateway_bytes_out_to_destination_sum":       {"AWS/NATGateway", "BytesOutToDestination", "Sum"},
	"aws_natgateway_bytes_in_from_destination_sum":      {"AWS/NATGateway", "BytesInFromDestination", "Sum"},
	"aws_natgateway_active_connection_count_maximum":    {"AWS/NATGateway", "ActiveConnectionCount", "Maximum"},
	"aws_natgateway_error_port_allocation_sum":          {"AWS/NATGateway", "ErrorPortAllocation", "Sum"},
	"aws_natgateway_packets_drop_count_sum":             {"AWS/NATGateway", "PacketsDropCount", "Sum"},
	"aws_rds_cpuutilization_average":                    {"AWS/RDS", "CPUUtilization", "Average"},
	"aws_rds_database_connections_average":              {"AWS/RDS", "DatabaseConnections", "Average"},
	"aws_rds_freeable_memory_average":                   {"AWS/RDS", "FreeableMemory", "Average"},
	"aws_rds_free_storage_space_minimum":                {"AWS/RDS", "FreeStorageSpace", "Minimum"},
	"aws_rds_read_latency_average":                      {"AWS/RDS", "ReadLatency", "Average"},
	"aws_rds_write_latency_average":                     {"AWS/RDS", "WriteLatency", "Average"},
}

// The exporter's own series and Prometheus's up, which no job of the values names.
var exporterOwn = []string{"up", "yace_cloudwatch_requests_total", "yace_cloudwatch_getmetricdata_metrics_billable_requests_total", "yace_cloudwatch_request_errors"}

func awsTemplates(t *testing.T) []Template {
	t.Helper()
	var out []Template
	for _, tpl := range All() {
		if strings.HasPrefix(tpl.ID, "aws-") {
			out = append(out, tpl)
		}
	}
	if len(out) != 5 {
		t.Fatalf("%d AWS templates", len(out))
	}
	return out
}

func TestAWSTemplatesReadOnlyWhatTheExampleExporterValuesProduce(t *testing.T) {
	raw, err := os.ReadFile(exporterValues)
	if err != nil {
		t.Fatal(err)
	}
	var values struct {
		ServiceMonitor struct {
			Relabelings []struct{ Action, Regex string }
		} `yaml:"serviceMonitor"`
		Config string
	}
	if err := yaml.Unmarshal(raw, &values); err != nil {
		t.Fatal(err)
	}
	var config struct {
		Discovery struct {
			Jobs []struct {
				Type      string
				NilToZero bool `yaml:"nilToZero"`
				Metrics   []struct {
					Name       string
					Statistics []string
				}
			}
		}
	}
	if err := yaml.Unmarshal([]byte(values.Config), &config); err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(values.ServiceMonitor.Relabelings, struct{ Action, Regex string }{"labeldrop", "namespace"}) {
		t.Error("the values must drop the exporter's namespace label")
	}
	produced := map[cloudWatch]bool{}
	for _, j := range config.Discovery.Jobs {
		// AWS reports the network load balancer metrics always, so a missing value is unknown and not 0
		if j.Type == "AWS/NetworkELB" && j.NilToZero {
			t.Error("the values turn a missing network load balancer value into 0")
		}
		for _, m := range j.Metrics {
			// both ends of the unhealthy count: the panels read the minimum, the maximum shows what some nodes see
			if m.Name == "UnHealthyHostCount" && !(slices.Contains(m.Statistics, "Minimum") && slices.Contains(m.Statistics, "Maximum")) {
				t.Errorf("%s: unhealthy hosts are read as %v", j.Type, m.Statistics)
			}
			for _, s := range m.Statistics {
				produced[cloudWatch{j.Type, m.Name, s}] = true
			}
		}
	}
	for _, tpl := range awsTemplates(t) {
		for _, n := range RequiredMetrics(&tpl.Dashboard) {
			if slices.Contains(exporterOwn, n) {
				continue
			}
			if from, ok := exporterSeries[n]; !ok || !produced[from] {
				t.Errorf("%s: the example values do not produce %s", tpl.ID, n)
			}
		}
	}
}

// CloudWatch answers once a period and costs money, and a period with no data is a gap, not a zero.
func TestAWSTemplatesReadSlowlyAndDrawNoZeroForNoData(t *testing.T) {
	for _, tpl := range awsTemplates(t) {
		spec := tpl.Dashboard.Spec
		if spec.Refresh != "5m" {
			t.Errorf("%s: refresh %q, want 5m", tpl.ID, spec.Refresh)
		}
		queries := 0
		for _, v := range spec.Variables {
			if v.Kind == model.VarQuery && v.Refresh != model.RefreshOnLoad {
				t.Errorf("%s: variable %s is read again after the load", tpl.ID, v.Name)
			}
		}
		for pid, p := range spec.Panels {
			queries += len(p.Queries)
			if p.FieldDefaults.NoValue != "" {
				t.Errorf("%s: %s replaces no data with a value", tpl.ID, pid)
			}
			for _, q := range p.Queries {
				if strings.Contains(q.Expr, "vector(") {
					t.Errorf("%s: %s fills a gap: %s", tpl.ID, pid, q.Expr)
				}
				// a load balancer also reports each availability zone and target group: a sum over them counts twice
				if strings.Contains(q.Expr, "elb_") && !(strings.Contains(q.Expr, `dimension_AvailabilityZone=""`) && strings.Contains(q.Expr, "dimension_TargetGroup")) {
					t.Errorf("%s: %s does not pick one kind of series: %s", tpl.ID, pid, q.Expr)
				}
				if strings.Contains(q.Expr, "(aws_") && (strings.Contains(q.Expr, "rate(") || strings.Contains(q.Expr, "increase(")) {
					t.Errorf("%s: %s takes a rate of a CloudWatch gauge: %s", tpl.ID, pid, q.Expr)
				}
			}
		}
		if queries > 8 {
			t.Errorf("%s: %d panel queries, more than the other templates' 8", tpl.ID, queries)
		}
	}
}

func TestAWSTemplatesComeAfterTheOthers(t *testing.T) {
	var aws []bool
	for _, tpl := range All() {
		aws = append(aws, strings.HasPrefix(tpl.ID, "aws-"))
	}
	if i := slices.Index(aws, true); i < 0 || slices.Contains(aws[i:], false) || aws[0] {
		t.Errorf("AWS templates are not last: %v", aws)
	}
}
