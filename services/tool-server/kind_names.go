// What a resource_type word means to the cluster where it is no built-in kind: a category (several kinds), a kind of
// two API groups, or one kind. The built-in words are kubectl's preferred group's (write_namespace.go).
package main

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
)

// kindsNamed lists <plural>.<group> of the kinds the cluster's discovery has under word; custom false for a built-in
// word, a list and a word that names its group, which are not asked about. A word it does not hold is read anew once:
// the kind may have been made since. anew false (a read's note) reads the kept list only.
func kindsNamed(ctx context.Context, headers http.Header, resourceType string, anew bool) (kinds []string, custom bool, err error) {
	word := strings.ToLower(strings.TrimSpace(resourceType))
	if _, builtin := builtinKinds[word]; builtin || word == "" || strings.ContainsAny(word, ".,") {
		return nil, false, nil
	}
	reads := []func(context.Context, http.Header) ([]map[string]interface{}, error){apiResources}
	if anew && keptAPIResources(ctx) { // without a kept list the first read is a new one
		reads = append(reads, readAPIResources)
	}
	for _, read := range reads {
		resources, err := read(ctx, headers)
		if err != nil {
			return nil, true, err
		}
		for _, r := range resources {
			if !resourceNamed(r, word) {
				continue
			}
			name, _ := r["name"].(string)
			apiVersion, _ := r["apiVersion"].(string)
			if group, _, grouped := strings.Cut(apiVersion, "/"); grouped {
				name += "." + group
			}
			if !slices.Contains(kinds, name) {
				kinds = append(kinds, name)
			}
		}
		if len(kinds) > 0 {
			break
		}
	}
	return kinds, true, nil
}

// writeNamesOneKind is the word a write runs with, <plural>.<group> of the one kind it names: kubectl looks a bare word
// up among the categories first, and a category of the same word would take other kinds. It refuses a word that could
// reach more than the kind meant: two groups hold it, or, with no namespace to hold it to, it is not one kind the
// cluster lists.
func writeNamesOneKind(ctx context.Context, headers http.Header, resourceType, namespace string) (string, error) {
	kinds, custom, err := kindsNamed(ctx, headers, resourceType, true)
	switch {
	case !custom:
		return resourceType, nil
	case len(kinds) == 1:
		return kinds[0], nil
	case len(kinds) > 1:
		return "", wrapBadRequest("nothing was changed: " + resourceType + " is a kind of several API groups. Call again with the one meant: " + strings.Join(kinds, ", "))
	case namespace != "":
		return resourceType, nil
	case err != nil:
		return "", wrapBadRequest("no namespace was given, so nothing was changed: the cluster's list of kinds could not be read, so whether " +
			resourceType + " is one kind is not known. Call again as <plural>.<group>, or give the namespace the user named")
	}
	return "", wrapBadRequest("no namespace was given, so nothing was changed: the cluster lists no kind " + resourceType +
		", so it may be a category of several kinds. Name one kind, or give the namespace the user named")
}

// withKindNote adds to a read's answer that the word it was given is a kind of several groups and it holds one.
func withKindNote(ctx context.Context, headers http.Header, resourceType, out string) string {
	kinds, _, _ := kindsNamed(ctx, headers, resourceType, false)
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
