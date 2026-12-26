package alerting

import (
	"errors"
	"strings"

	"sigs.k8s.io/yaml"
)

// The marks of an object Kubeast made.
const (
	ManagedByLabel     = "app.kubernetes.io/managed-by"
	ManagedByKubeast   = "kubeast"
	SourceAnnotation   = "kubeast.io/source"
	ClusterAnnotation  = "kubeast.io/cluster"
	RuleKeysAnnotation = "kubeast.io/template-rule-keys"

	ruleAPIVersion = "monitoring.coreos.com/v1"
	ruleKind       = "PrometheusRule"
)

type ruleObject struct {
	APIVersion string   `json:"apiVersion"`
	Kind       string   `json:"kind"`
	Metadata   metadata `json:"metadata"`
	Spec       spec     `json:"spec"`
}

type metadata struct {
	Name            string            `json:"name"`
	Namespace       string            `json:"namespace"`
	ResourceVersion string            `json:"resourceVersion,omitempty"`
	Labels          map[string]string `json:"labels,omitempty"`
	Annotations     map[string]string `json:"annotations,omitempty"`
}

type spec struct {
	Groups []group `json:"groups"`
}

type group struct {
	Name  string     `json:"name"`
	Rules []yamlRule `json:"rules"`
}

type yamlRule struct {
	Alert       string            `json:"alert"`
	Expr        string            `json:"expr"`
	For         string            `json:"for,omitempty"`
	Labels      map[string]string `json:"labels,omitempty"`
	Annotations map[string]string `json:"annotations,omitempty"`
}

func objectOf(in Input, clusterID string) ruleObject {
	labels := map[string]string{ManagedByLabel: ManagedByKubeast}
	for k, v := range in.Labels {
		labels[k] = v
	}
	notes := map[string]string{SourceAnnotation: in.Source, ClusterAnnotation: clusterID}
	if len(in.RuleKeys) > 0 {
		notes[RuleKeysAnnotation] = strings.Join(in.RuleKeys, ",")
	}
	g := group{Name: in.Name}
	for _, r := range in.Rules {
		rule := yamlRule{Alert: r.Alert, Expr: r.Expr, For: r.For, Labels: map[string]string{"severity": r.Severity}}
		for key, value := range map[string]string{"summary": r.Summary, "description": r.Description, "runbook_url": r.Runbook} {
			if value == "" {
				continue
			}
			if rule.Annotations == nil {
				rule.Annotations = map[string]string{}
			}
			rule.Annotations[key] = value
		}
		g.Rules = append(g.Rules, rule)
	}
	return ruleObject{APIVersion: ruleAPIVersion, Kind: ruleKind,
		Metadata: metadata{Name: in.Name, Namespace: in.Namespace, Labels: labels, Annotations: notes},
		Spec:     spec{Groups: []group{g}}}
}

// Object is the normalized input as the map a dynamic client sends.
func Object(in Input, clusterID string) (map[string]any, error) {
	raw, err := Render(in, clusterID)
	if err != nil {
		return nil, err
	}
	out := map[string]any{}
	return out, yaml.Unmarshal(raw, &out)
}

// Render writes a normalized input as YAML: the same input gives the same bytes, whoever asks and whenever. It reads
// its own answer back and refuses one that is not the object that was asked for.
func Render(in Input, clusterID string) ([]byte, error) {
	raw, err := yaml.Marshal(objectOf(in, clusterID))
	if err != nil {
		return nil, err
	}
	var back ruleObject
	if err := yaml.UnmarshalStrict(raw, &back); err != nil {
		return nil, err
	}
	if back.Kind != ruleKind || back.Metadata.Namespace != in.Namespace || back.Metadata.Name != in.Name ||
		len(back.Spec.Groups) != 1 || len(back.Spec.Groups[0].Rules) != len(in.Rules) {
		return nil, errors.New("alerting: the rendered object is not the one asked for")
	}
	for i, r := range back.Spec.Groups[0].Rules {
		if r.Expr != in.Rules[i].Expr {
			return nil, errors.New("alerting: the rendered expression is not the one asked for")
		}
	}
	return raw, nil
}
