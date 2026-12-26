package cluster

import (
	"strings"
	"testing"
)

func TestAlertingValidate(t *testing.T) {
	good := DefaultAlerting("c")
	if err := good.Validate(); err != nil {
		t.Fatalf("the defaults: %v", err)
	}
	good.WriteTarget, good.AMTarget = WriteTargetDirect, AMTargetMimir
	good.RuleNamespace, good.AMNamespace, good.RulerStore = "monitoring", "monitoring", "default"
	good.RuleLabelKey, good.RuleLabelValue = "release", "kube-prometheus-stack"
	if err := good.Validate(); err != nil {
		t.Fatalf("a filled form: %v", err)
	}
	for name, change := range map[string]func(*Alerting){
		"pr target":         func(a *Alerting) { a.WriteTarget = WriteTargetPR },
		"no target":         func(a *Alerting) { a.WriteTarget = "" },
		"receiver target":   func(a *Alerting) { a.AMTarget = "slack" },
		"rule namespace":    func(a *Alerting) { a.RuleNamespace = "../kube-system" },
		"am namespace":      func(a *Alerting) { a.AMNamespace = strings.Repeat("a", 64) },
		"key without value": func(a *Alerting) { a.RuleLabelValue = "" },
		"value without key": func(a *Alerting) { a.RuleLabelKey = "" },
		"label key":         func(a *Alerting) { a.RuleLabelKey = "a b" },
		"label value":       func(a *Alerting) { a.RuleLabelValue = "a b" },
		"store name":        func(a *Alerting) { a.RulerStore = "a/b" },
	} {
		a := good
		change(&a)
		if a.Validate() == nil {
			t.Errorf("%s passed", name)
		}
	}
}
