// What a resource_type word means to the cluster where it is no built-in kind: a category (several kinds), a kind of
// two API groups, or one kind. The built-in words are kubectl's preferred group's (write_namespace.go).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
)

// kindsNamed lists <plural>.<group> of the kinds the cluster's discovery has under word, for what a read says of them;
// custom false for a built-in word, a list and a word that names its group, which are not asked about. It reads the kept
// list only.
func kindsNamed(ctx context.Context, headers http.Header, resourceType string) (kinds []string, custom bool, err error) {
	word := strings.ToLower(strings.TrimSpace(resourceType))
	if _, builtin := builtinKinds[word]; builtin || word == "" || strings.ContainsAny(word, ".,") {
		return nil, false, nil
	}
	resources, err := apiResources(ctx, headers)
	if err != nil {
		return nil, true, err
	}
	return listedNames(resources, word), true, nil
}

// listedNames is <plural>.<group> of each kind of resources that word names.
func listedNames(resources []map[string]interface{}, word string) (names []string) {
	for _, r := range resources {
		if !resourceNamed(r, word) {
			continue
		}
		name, _ := r["name"].(string)
		apiVersion, _ := r["apiVersion"].(string)
		if group, _, grouped := strings.Cut(apiVersion, "/"); grouped {
			name += "." + group
		}
		if !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	return names
}

// categoryTypes are kubectl's own categories (kubectlCategories), which no write takes, each with the types to name
// instead. ai-service says the same before the card (app/services/ai/write_args.py).
var categoryTypes = map[string]string{
	"all":            "pods,services,deployments,statefulsets,daemonsets,replicasets,jobs,cronjobs,horizontalpodautoscalers",
	"api-extensions": "customresourcedefinitions,apiservices,mutatingwebhookconfigurations,validatingwebhookconfigurations",
	"gateway-api":    "gateways.gateway.networking.k8s.io,httproutes.gateway.networking.k8s.io,grpcroutes.gateway.networking.k8s.io",
}

// categoryRefusal says why a write's resource_type holds a category, or "".
func categoryRefusal(resourceType string) string {
	for _, one := range strings.Split(resourceType, ",") {
		word := strings.ToLower(strings.TrimSpace(one))
		if types := categoryTypes[word]; types != "" {
			return word + " is a kubectl category of several types, so a write cannot name it. Call again with the types meant " +
				"by name, such as " + types + ", so that the approval shows them (a write by resource_name takes the one type of that object)"
		}
	}
	return ""
}

// writtenKind is the one type a word of a write names. custom: the cluster's list was asked, which also says whether
// the type lives in a namespace.
type writtenKind struct {
	name               string // as the answer says it
	whole              string // as kubectl gets it
	custom, namespaced bool
}

// writeTypes is a write's resource_type as kubectl gets it, every type of the list by a whole name, and the types taken
// from the cluster's list. kubectl resolves a word by its own rules (categories first, then a CRD's singular and the
// start of a group's name), so a word as given could reach other types than the one meant. every: the write takes every
// object of the types.
func writeTypes(ctx context.Context, headers http.Header, resourceType string, every bool) (string, []writtenKind, error) {
	if said := categoryRefusal(resourceType); said != "" {
		return "", nil, wrapBadRequest("nothing was changed: " + said)
	}
	var names []string
	var listed []writtenKind
	for _, one := range strings.Split(resourceType, ",") {
		kind, err := writeNamesOneKind(ctx, headers, strings.TrimSpace(one), every)
		if err != nil {
			return "", nil, err
		}
		names = append(names, kind.whole)
		if kind.custom {
			listed = append(listed, kind)
		}
	}
	return strings.Join(names, ","), listed, nil
}

var versionWord = regexp.MustCompile(`^v[0-9]+((alpha|beta)[0-9]+)?$`)

// builtinName is the whole name of a built-in word, alone or with its own group (or its version and group), or "".
func builtinName(word string) string {
	lower := strings.ToLower(word)
	if kind, ok := builtinKinds[lower]; ok {
		return kind.whole
	}
	first, of, _ := strings.Cut(lower, ".")
	kind, ok := builtinKinds[first]
	if !ok {
		return ""
	}
	version, group, _ := strings.Cut(of, ".")
	if (kind.group != "" && of == kind.group) || (versionWord.MatchString(version) && group == kind.group && strings.Contains(of, ".")) {
		plural, _, _ := strings.Cut(kind.whole, ".")
		return plural + "." + of
	}
	return ""
}

// writeNamesOneKind is the one type word names: a built-in one, or the one row of the cluster's list that holds it.
// kubectl gets that row's <plural>.<version>.<group>: given <plural>.<group> it takes a group that only starts with those
// letters when none has that name. It refuses a word that no row or more than one holds.
// Every object of a type goes by a list read now, and a whole one.
func writeNamesOneKind(ctx context.Context, headers http.Header, word string, every bool) (writtenKind, error) {
	none := writtenKind{}
	if name := builtinName(word); name != "" {
		return writtenKind{name: name, whole: name}, nil
	}
	if word == "" {
		return none, wrapBadRequest("nothing was changed: resource_type holds an empty name")
	}
	lower := strings.ToLower(word)
	_, of, dotted := strings.Cut(lower, ".")
	holds := listedAs(lower)
	if !dotted {
		holds = func(r map[string]interface{}) bool { return resourceNamed(r, lower) }
	}
	read := apiResources
	if every {
		read = readAPIResources
	}
	did := "changed"
	if every {
		did = "deleted"
	}
	kept := keptAPIResources(ctx) // without a kept list the first read is a new one
	resources, err := read(ctx, headers)
	if err == nil && !every && kept && !slices.ContainsFunc(resources, holds) {
		resources, err = readAPIResources(ctx, headers) // the kind may have been made since the list was kept
	}
	var partial *partialList
	if errors.As(err, &partial) {
		rows := partial.resources
		read := slices.ContainsFunc(rows, holds)
		switch {
		case dotted && groupUnanswered(err, of) && !slices.ContainsFunc(rows, func(r map[string]interface{}) bool { return holds(r) && groupOf(r) == of }):
			return none, wrapBadRequest("nothing was " + did + ": the API group of " + word + " did not answer, so the type it names " +
				"is not known. Try again once it answers: " + lastSaid(err))
		case dotted || (read && !every):
			// a type named with its group is its row, and a write of named objects takes a bare word's type from the rows
			// read, though another group did not answer
			resources, err = rows, nil
		case read:
			return none, wrapBadRequest("nothing was deleted: an API group did not answer, so " + word + " may be a type of that group " +
				"too. Call again with the one meant: " + strings.Join(listedNames(rows, lower), ", "))
		}
	}
	if err != nil {
		if every {
			return none, fmt.Errorf("nothing was deleted: the cluster's list of kinds could not be read, so what every %s "+
				"covers is not known. Call again once it can be read: %w", word, err)
		}
		return none, wrapBadRequest("nothing was changed: the cluster's list of kinds could not be read, so which type " +
			word + " is is not known. Call again once it can be read")
	}
	var found []writtenKind
	var names []string
	for _, r := range resources {
		if !holds(r) {
			continue
		}
		plural, _ := r["name"].(string)
		group, version := groupOf(r), versionOf(r)
		name := plural + "." + group
		if group == "" || (dotted && of != group) {
			name = plural + "." + version + "." + group
		}
		whole := plural + "." + version + "." + group
		if !slices.ContainsFunc(found, func(k writtenKind) bool { return k.whole == whole }) {
			namespaced, _ := r["namespaced"].(bool)
			names = append(names, name)
			found = append(found, writtenKind{name, whole, true, namespaced})
		}
	}
	switch {
	case len(found) == 1:
		return found[0], nil
	case len(found) > 1:
		return none, wrapBadRequest("nothing was changed: " + word + " is a kind of several API groups. Call again with the one meant: " + strings.Join(names, ", "))
	case dotted:
		first, _, _ := strings.Cut(lower, ".")
		also := " (k8s_get_available_api_resources lists them)"
		if near := typesLike(resources, first, of); len(near) > 0 {
			also = ", such as " + strings.Join(near, ", ")
		}
		return none, wrapBadRequest("nothing was " + did + ": the cluster lists no type " + word + ". Call again as <plural>.<group> of a type it lists" + also)
	}
	return none, wrapBadRequest("nothing was changed: the cluster lists no kind " + word +
		", so it may be a category of several kinds. Call again as <plural>.<group> of one kind (k8s_get_available_api_resources lists them)")
}

// typesLike is <plural>.<group> of the rows first names whose group starts as of does, or is that of a version of of:
// what a refused word may have meant.
func typesLike(resources []map[string]interface{}, first, of string) (names []string) {
	version, rest, _ := strings.Cut(of, ".")
	for _, r := range resources {
		group := groupOf(r)
		if resourceNamed(r, first) && group != "" && (strings.HasPrefix(group, of) || (versionWord.MatchString(version) && group == rest)) {
			name, _ := r["name"].(string)
			names = append(names, name+"."+group)
		}
	}
	return names
}

// groupUnanswered says whether kubectl's failure names the group of (or of a version and group) as not answering.
func groupUnanswered(err error, of string) bool {
	groups := []string{of}
	if version, rest, _ := strings.Cut(of, "."); versionWord.MatchString(version) {
		groups = append(groups, rest)
	}
	said := " " + lastSaid(err) // what follows the table kubectl printed, whose rows hold group names too
	return slices.ContainsFunc(groups, func(g string) bool { return g != "" && strings.Contains(said, " "+g+"/") })
}

// withKindNote adds to a read's answer that the word it was given is a kind of several groups and it holds one.
func withKindNote(ctx context.Context, headers http.Header, resourceType, out string) string {
	kinds, _, _ := kindsNamed(ctx, headers, resourceType)
	if len(kinds) < 2 {
		return out
	}
	return noted(out, "kind_note", severalGroupsNote(resourceType, kinds))
}

func severalGroupsNote(resourceType string, kinds []string) string {
	return resourceType + " is a kind of several API groups (" + strings.Join(kinds, ", ") + "): this answer holds one of them. Name <plural>.<group> to read another"
}

// noted puts a note in front of an answer, where the model's cut of a long one keeps it: the first key of a JSON object,
// else the first line (after what an author declared about a service, which ai-service reads at the start).
func noted(out, key, note string) string {
	if text := strings.TrimSpace(out); strings.HasPrefix(text, "{") && json.Valid([]byte(text)) {
		field, _ := json.Marshal(map[string]string{key: note})
		rest := strings.TrimSpace(text[1:])
		if rest != "}" {
			rest = "," + rest
		}
		return strings.TrimSuffix(string(field), "}") + rest
	}
	if strings.HasPrefix(out, noResourcesFound) { // short, and known by how it starts
		return strings.TrimRight(out, "\n") + "\n# " + note
	}
	declared := ""
	if at := strings.IndexByte(out, '\n') + 1; at > 0 && strings.HasPrefix(out, "<<<SERVICE_CONTEXT ") {
		declared, out = out[:at], out[at:]
	}
	return declared + "# " + note + "\n" + out
}
