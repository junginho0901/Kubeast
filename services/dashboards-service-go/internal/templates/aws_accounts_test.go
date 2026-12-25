package templates

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/variables"
)

// Names of databases, load balancers and the like are unique within one account and region only: two accounts, or two
// regions, with the same name must stay two lines with two legends. An aggregation keeps of a series the labels it
// groups by, so two series are put through each panel's grouping and legend.
func TestAWSPanelsKeepSameNamesOfTwoAccountsOrRegionsApart(t *testing.T) {
	plain := strings.NewReplacer("$account", ".*", "$region", ".*", "$lb", ".*", "$name", ".*")
	others := map[string][2]string{"account": {"222222222222", "us-east-1"}, "region": {"111111111111", "eu-west-1"}}
	for _, tpl := range awsTemplates(t) {
		if tpl.ID == "aws-exporter" {
			continue
		}
		for pid, p := range tpl.Dashboard.Spec.Panels {
			for _, q := range p.Queries {
				expr, err := parser.NewParser(parser.Options{}).ParseExpr(plain.Replace(q.Expr))
				if err != nil {
					t.Fatalf("%s: %s: %v", tpl.ID, pid, err)
				}
				var grouping []string
				parser.Inspect(expr, func(n parser.Node, _ []parser.Node) error {
					if a, ok := n.(*parser.AggregateExpr); ok && !a.Without {
						grouping = a.Grouping
					}
					return nil
				})
				for what, other := range others {
					lines, legends := map[string]bool{}, map[string]bool{}
					for _, at := range [][2]string{{"111111111111", "us-east-1"}, other} {
						series := labels.FromStrings("account_id", at[0], "region", at[1], "dimension_LoadBalancer", "same",
							"dimension_TargetGroup", "same", "dimension_NatGatewayId", "same", "dimension_DBInstanceIdentifier", "same")
						legend, line := q.Legend, ""
						series.Range(func(l labels.Label) {
							value := ""
							if slices.Contains(grouping, l.Name) {
								value = l.Value
								line += l.Name + "=" + value + ","
							}
							legend = strings.ReplaceAll(legend, "{{"+l.Name+"}}", value)
						})
						lines[line], legends[legend] = true, true
					}
					if len(lines) != 2 || len(legends) != 2 {
						t.Errorf("%s: %s: two series that differ by %s only draw %d lines with %d legends", tpl.ID, pid, what, len(lines), len(legends))
					}
				}
			}
		}
	}
}

// Account, region and resource are separate lists. With nothing saved each picks its own first value, which can name
// a region or a resource of another account and leave every panel empty, so each starts on All.
func TestAWSVariablesStartOnAll(t *testing.T) {
	seen := 0
	for _, tpl := range awsTemplates(t) {
		for _, v := range tpl.Dashboard.Spec.Variables {
			if v.Kind != model.VarQuery {
				continue
			}
			seen++
			var current struct {
				Value []string `json:"value"`
			}
			if err := json.Unmarshal(v.Current, &current); err != nil || !slices.Equal(current.Value, []string{variables.All}) || !v.IncludeAll {
				t.Errorf("%s: variable %s starts on %s, not All", tpl.ID, v.Name, v.Current)
			}
		}
	}
	if seen != 12 {
		t.Errorf("%d AWS query variables, want 12", seen)
	}
}
