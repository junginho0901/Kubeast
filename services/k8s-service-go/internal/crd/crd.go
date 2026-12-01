// Package crd is a CustomResourceDefinition as Kubeast lists it, one row for the list and the live list updates alike.
package crd

import (
	"encoding/json"
	"errors"
	"io"
	"sort"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	utiljson "k8s.io/apimachinery/pkg/util/json"
)

// Info is the definition's row. version is the storage version, which the instance pages ask the API for;
// served_versions are the versions the API serves, sorted, as kubectl's VERSIONS column (apiextensions-apiserver
// v0.37 tableconvertor) lists them.
func Info(u *unstructured.Unstructured) map[string]interface{} {
	spec, _ := u.Object["spec"].(map[string]interface{})
	group, _ := spec["group"].(string)
	scope, _ := spec["scope"].(string)
	names, _ := spec["names"].(map[string]interface{})
	kind, _ := names["kind"].(string)

	version := ""
	served := []string{}
	versions, _ := spec["versions"].([]interface{})
	for _, v := range versions {
		vm, _ := v.(map[string]interface{})
		name, _ := vm["name"].(string)
		if storage, _ := vm["storage"].(bool); storage && version == "" {
			version = name
		}
		if ok, _ := vm["served"].(bool); ok {
			served = append(served, name)
		}
	}
	if version == "" && len(versions) > 0 {
		vm, _ := versions[0].(map[string]interface{})
		version, _ = vm["name"].(string)
	}
	sort.Strings(served)

	createdAt := ""
	if ts := u.GetCreationTimestamp(); !ts.IsZero() {
		createdAt = ts.UTC().Format("2006-01-02T15:04:05Z")
	}
	return map[string]interface{}{
		"name":            u.GetName(),
		"group":           group,
		"version":         version,
		"served_versions": served,
		"scope":           scope,
		"kind":            kind,
		"created_at":      createdAt,
		"labels":          u.GetLabels(),
		"annotations":     u.GetAnnotations(),
	}
}

// Rows reads a CustomResourceDefinitionList as the API server sends it and gives each definition's row, the row Info
// gives of the whole object. It holds one item's bytes at a time and decodes of each only what Info reads (listed), so
// no definition's schema, printer columns or status is made into maps: a schema is often tens of KiB, and client-go's
// dynamic client decodes a whole list two times over. An item with a field of another type than an API server sends is
// decoded whole, and its row is still Info's.
func Rows(r io.Reader) ([]map[string]interface{}, error) {
	dec := json.NewDecoder(r)
	if err := delim(dec, '{'); err != nil {
		return nil, err
	}
	rows := []map[string]interface{}{}
	var raw json.RawMessage // one item's bytes, its room kept for the next
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return nil, err
		}
		if key != "items" {
			if err := dec.Decode(&raw); err != nil {
				return nil, err
			}
			continue
		}
		start, err := dec.Token()
		if err != nil {
			return nil, err
		}
		if start == nil {
			continue
		}
		if start != json.Delim('[') {
			return nil, errNotAList
		}
		for dec.More() {
			if err := dec.Decode(&raw); err != nil {
				return nil, err
			}
			row, err := rowOf(raw)
			if err != nil {
				return nil, err
			}
			rows = append(rows, row)
		}
		if err := delim(dec, ']'); err != nil {
			return nil, err
		}
	}
	if err := delim(dec, '}'); err != nil {
		return nil, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errNotAList
	}
	return rows, nil
}

var errNotAList = errors.New("not a list of CustomResourceDefinitions")

func delim(dec *json.Decoder, want json.Delim) error {
	t, err := dec.Token()
	if err != nil {
		return err
	}
	if t != want {
		return errNotAList
	}
	return nil
}

// listed is what Info reads of a definition, read with the case-sensitive decoder the whole object is read with.
type listed struct {
	Metadata struct {
		Name              string            `json:"name"`
		CreationTimestamp string            `json:"creationTimestamp"`
		Labels            map[string]string `json:"labels"`
		Annotations       map[string]string `json:"annotations"`
	} `json:"metadata"`
	Spec struct {
		Group string `json:"group"`
		Scope string `json:"scope"`
		Names struct {
			Kind string `json:"kind"`
		} `json:"names"`
		Versions []struct {
			Name    string `json:"name"`
			Served  bool   `json:"served"`
			Storage bool   `json:"storage"`
		} `json:"versions"`
	} `json:"spec"`
}

// rowOf is the row of one item of the list: of what listed reads of it, or of the whole item when a field it reads is of
// another type.
func rowOf(raw []byte) (map[string]interface{}, error) {
	var l listed
	if err := utiljson.Unmarshal(raw, &l); err == nil {
		return Info(l.object()), nil
	}
	u := &unstructured.Unstructured{}
	if err := utiljson.Unmarshal(raw, &u.Object); err != nil {
		return nil, err
	}
	return Info(u), nil
}

// object is the part of the definition l read, as the whole decoder would have made it.
func (l *listed) object() *unstructured.Unstructured {
	metadata := map[string]interface{}{"name": l.Metadata.Name, "creationTimestamp": l.Metadata.CreationTimestamp}
	if l.Metadata.Labels != nil {
		metadata["labels"] = stringMap(l.Metadata.Labels)
	}
	if l.Metadata.Annotations != nil {
		metadata["annotations"] = stringMap(l.Metadata.Annotations)
	}
	versions := make([]interface{}, 0, len(l.Spec.Versions))
	for _, v := range l.Spec.Versions {
		versions = append(versions, map[string]interface{}{"name": v.Name, "served": v.Served, "storage": v.Storage})
	}
	return &unstructured.Unstructured{Object: map[string]interface{}{
		"metadata": metadata,
		"spec": map[string]interface{}{
			"group": l.Spec.Group, "scope": l.Spec.Scope, "names": map[string]interface{}{"kind": l.Spec.Names.Kind}, "versions": versions,
		},
	}}
}

func stringMap(m map[string]string) map[string]interface{} {
	out := make(map[string]interface{}, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}
