// A write takes the arguments listed here and no other, and a value it cannot use as written is refused.
// ai-service refuses the same before the card (app/services/ai/write_args.py); both read
// tests/fixtures/write_args_cases.json.

package main

import (
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
)

type argKind string

const (
	kindString argKind = "string"
	kindBool   argKind = "bool"
	kindInt    argKind = "int"  // a whole number of 0 or more
	kindWords  argKind = "list" // words, or one line of them
	kindMap    argKind = "map"  // names to plain values
	kindAny    argKind = "any"
)

var writeArgs = func() map[string]map[string]argKind {
	with := func(base map[string]argKind, more map[string]argKind) map[string]argKind {
		out := map[string]argKind{}
		for k, v := range base {
			out[k] = v
		}
		for k, v := range more {
			out[k] = v
		}
		return out
	}
	target := map[string]argKind{"resource_type": kindString, "resource_name": kindString, "namespace": kindString}
	manifest := map[string]argKind{"yaml_content": kindString, "manifest": kindString, "resource_manifest": kindAny}
	removal := with(target, map[string]argKind{"keys": kindWords, "overwrite": kindBool})
	cronJob := map[string]argKind{"resource_name": kindString, "namespace": kindString}
	return map[string]map[string]argKind{
		"k8s_apply_manifest":  manifest,
		"k8s_create_resource": manifest,
		"k8s_delete_resource": with(target, map[string]argKind{"all": kindBool, "force": kindBool, "grace_period": kindInt,
			"wait": kindBool, "ignore_not_found": kindBool}),
		"k8s_patch_resource": with(target, map[string]argKind{"patch": kindAny, "patch_content": kindAny, "patch_body": kindAny,
			"patch_type": kindString}),
		"k8s_annotate_resource": with(target, map[string]argKind{"annotations": kindMap, "overwrite": kindBool}),
		"k8s_remove_annotation": removal,
		"k8s_label_resource":    with(target, map[string]argKind{"labels": kindMap, "overwrite": kindBool}),
		"k8s_remove_label":      removal,
		"k8s_scale":             with(target, map[string]argKind{"replicas": kindInt}),
		"k8s_rollout":           with(target, map[string]argKind{"action": kindString, "revision": kindInt, "timeout": kindString}),
		"k8s_execute_command": {"pod_name": kindString, "namespace": kindString, "container": kindString,
			"command": kindWords, "cmd": kindWords},
		"k8s_cordon_node":     {"resource_name": kindString, "uncordon": kindBool},
		"k8s_cronjob_suspend": with(cronJob, map[string]argKind{"suspend": kindBool}),
		"k8s_cronjob_trigger": cronJob,
	}
}()

// oneOf are the spellings of one thing: the handler reads the first it finds, so a call gives one.
var oneOf = [][]string{{"yaml_content", "manifest", "resource_manifest"}, {"patch", "patch_content", "patch_body"}, {"command", "cmd"}}

// saysNothing: an argument left empty asks for nothing.
func saysNothing(v interface{}) bool {
	if m, ok := v.(map[string]interface{}); ok {
		return len(m) == 0
	}
	return v == nil || v == ""
}

// writeArgsGate refuses a write whose arguments are not all ones it takes as written.
func writeArgsGate(tool string, args map[string]interface{}) error {
	if !requiresApproval(tool) {
		return nil
	}
	refused := func(format string, a ...interface{}) error {
		return wrapBadRequest(fmt.Sprintf(format, a...) + "; nothing was run")
	}
	takes := writeArgs[tool]
	names := make([]string, 0, len(args))
	for name, v := range args {
		// patch and resource_manifest may be an empty object, which names no argument the tool lacks
		if !saysNothing(v) {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	var unknown []string
	for _, name := range names {
		if _, ok := takes[name]; !ok {
			unknown = append(unknown, name)
		}
	}
	if len(unknown) > 0 {
		known := make([]string, 0, len(takes))
		for name := range takes {
			known = append(known, name)
		}
		sort.Strings(known)
		hint := ""
		if slices.Contains(unknown, "dry_run") {
			hint = ". It has no dry run: the call would change the cluster for real (k8s_diff previews a manifest)"
		}
		if slices.Contains(unknown, "namespace") && takes["yaml_content"] != "" {
			hint += ". The namespace goes in metadata.namespace of the manifest"
		}
		return refused("%s takes no argument %s (it takes %s)%s", tool, strings.Join(unknown, ", "), strings.Join(known, ", "), hint)
	}
	for _, name := range names {
		if want := usable(name, takes[name], args[name]); want != "" {
			given, _ := json.Marshal(args[name])
			return refused("%s must be %s, got %s", name, want, given)
		}
	}
	for _, group := range oneOf {
		var given []string
		for _, name := range group {
			if slices.Contains(names, name) {
				given = append(given, name)
			}
		}
		if len(given) > 1 {
			return refused("%s say the same thing and only one would be used: give one", strings.Join(given, " and "))
		}
	}
	if takes["resource_type"] != "" {
		if said := categoryRefusal(argString(args, "resource_type", "")); said != "" {
			return refused("%s", said)
		}
	}
	if namespace := argString(args, "namespace", ""); namespace != "" && takes["resource_type"] != "" {
		if one := clusterWideType(argString(args, "resource_type", "")); one != "" {
			return refused("%s is cluster-wide, so namespace %s would not limit the call to it: leave namespace out, or name a type that lives in %s", one, namespace, namespace)
		}
	}
	switch tool {
	case "k8s_delete_resource":
		if argBool(args, "all") && argString(args, "resource_name", "") != "" {
			return refused("all=true and resource_name cannot be given together")
		}
	case "k8s_rollout":
		action := argString(args, "action", "")
		if argInt(args, "revision", 0) > 0 && action != "undo" && action != "history" {
			return refused("revision goes with undo or history, not %s", action)
		}
		if argString(args, "timeout", "") != "" && action != "status" {
			return refused("timeout goes with status, not %s", action)
		}
	}
	return nil
}

// usable is "", or what the value of a must be for the run to use it as written.
func usable(name string, kind argKind, v interface{}) string {
	switch kind {
	case kindString:
		if _, ok := v.(string); !ok {
			return "a string"
		}
	case kindBool:
		if s, ok := v.(string); ok && (strings.EqualFold(s, "true") || strings.EqualFold(s, "false")) {
			return ""
		}
		if _, ok := v.(bool); !ok {
			return "true or false"
		}
	case kindInt:
		if n, err := strconv.ParseInt(fmt.Sprint(v), 10, 32); err != nil || n < 0 {
			return "a whole number of 0 or more"
		}
	case kindWords:
		switch list := v.(type) {
		case string:
			// split at commas when it has one, and never read as a shell would
			if name != "keys" && strings.ContainsAny(list, "\"'\\,") {
				return "an array of words"
			}
		case []interface{}:
			for _, item := range list {
				switch item := item.(type) {
				case string:
					if strings.TrimSpace(item) == "" {
						return "an array without empty words"
					}
				case json.Number, float64, int:
				default:
					return "an array of words"
				}
			}
		default:
			return "an array of words"
		}
	case kindMap:
		m, ok := v.(map[string]interface{})
		if !ok {
			return "an object of names and values"
		}
		for k, item := range m {
			switch item.(type) {
			case string, bool, json.Number, float64, int:
				if k != "" {
					continue
				}
			}
			return "an object whose names and values are not empty, null or nested"
		}
	}
	return ""
}
