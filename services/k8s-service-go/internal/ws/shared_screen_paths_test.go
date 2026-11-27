package ws

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

var (
	// screenNamespace is a namespace a screen writes as a variable in a path.
	screenNamespace = regexp.MustCompile(`\$\{(namespace|selectedNamespace|ns)\}`)
	watchPathKey    = regexp.MustCompile(`watchPath:[^\n]*`)
)

// screenWatchPaths reads the paths the screens hand to a live list — the quoted paths in a call of useKubeWatchList or
// useDrawerFollowsObject, and in a page's watchPath — each with the files it is in, a namespace written as a variable
// read as team-a. A path with another part worked out at run time is left out.
func screenWatchPaths(t *testing.T) map[string][]string {
	t.Helper()
	found := map[string][]string{}
	add := func(path, file string) {
		path = screenNamespace.ReplaceAllString(path, "team-a")
		if strings.Contains(path, "$") {
			return
		}
		if !slices.Contains(found[path], file) {
			found[path] = append(found[path], file)
		}
	}
	err := filepath.WalkDir(frontendSources, func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() || strings.Contains(path, ".test.") || !(strings.HasSuffix(path, ".ts") || strings.HasSuffix(path, ".tsx")) {
			return err
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		source, file := string(raw), strings.TrimPrefix(path, frontendSources+"/")
		for _, call := range watchCall.FindAllStringIndex(source, -1) {
			body := source[call[1]:]
			if end := strings.Index(body, "\n  })"); end >= 0 {
				body = body[:end]
			}
			for _, match := range apiPath.FindAllStringSubmatch(body, -1) {
				add(match[1], file)
			}
		}
		for _, line := range watchPathKey.FindAllString(source, -1) {
			for _, match := range apiPath.FindAllStringSubmatch(line, -1) {
				add(match[1], file)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return found
}

// TestEveryListAScreenWatchesOfASharedKindIsShared holds the paths the screens watch the kinds of groups 1, 2 and 3 on
// to the paths a hub follows, each to the kind its last part names with that kind's own group: a screen on a path the
// hub does not take would keep a watch per person with the sharing on. It also lists them by kind (SHARED_SCREEN_PATHS_OUT).
func TestEveryListAScreenWatchesOfASharedKindIsShared(t *testing.T) {
	paths := screenWatchPaths(t)
	groupOf := map[string]watchKindGroup{}
	for group, names := range watchKindGroups {
		for _, name := range names {
			groupOf[name] = group
		}
	}
	type row struct{ kind, path, shared, files string }
	var rows []row
	seen := map[string]bool{}
	for _, path := range slices.Sorted(maps.Keys(paths)) {
		name := path[strings.LastIndex(path, "/")+1:]
		group := groupOf[name]
		if !sharedGroup(group) {
			continue
		}
		gvr := watchKinds[name]
		k, ok := sharedKindOf(RequestMessage{Path: path, Query: "watch=1"}, kindConditionHolds)
		shared := "no"
		if ok {
			shared = k.group
			if k.namespace != "" {
				shared += " in " + k.namespace
			}
		}
		rows = append(rows, row{gvr.Resource, path, shared, strings.Join(paths[path], ", ")})
		seen[gvr.Resource] = true
		switch {
		case !ok:
			t.Errorf("%s (%s): a screen watches a kind of %s on a path no hub follows", path, strings.Join(paths[path], ", "), kindGroupName(group))
		case k.gvr.Group != gvr.Group || k.gvr.Resource != gvr.Resource:
			t.Errorf("%s: shared as %v, want %v", path, k.gvr, gvr)
		}
	}
	if len(seen) < 40 {
		t.Fatalf("read %d shared kinds from the screens' watches, too few to trust the search", len(seen))
	}
	var unwatched []string
	for _, group := range []watchKindGroup{watchGroupNodes, watchGroupClusterScoped, watchGroupNamespaced} {
		for _, name := range watchKindGroups[group] {
			if r := watchKinds[name].Resource; !seen[r] && !slices.Contains(unwatched, r) {
				unwatched = append(unwatched, r)
			}
		}
	}
	slices.SortFunc(rows, func(a, b row) int { return strings.Compare(a.kind+a.path, b.kind+b.path) })
	var out strings.Builder
	out.WriteString("kind\tpath\tshared\tfiles\n")
	for _, r := range rows {
		fmt.Fprintf(&out, "%s\t%s\t%s\t%s\n", r.kind, r.path, r.shared, r.files)
	}
	for _, r := range unwatched {
		fmt.Fprintf(&out, "%s\t-\tno screen path read\t-\n", r)
	}
	t.Logf("%d paths of %d shared kinds the screens watch; no literal path read for %v", len(rows), len(seen), unwatched)
	if path := os.Getenv("SHARED_SCREEN_PATHS_OUT"); path != "" {
		if err := os.WriteFile(path, []byte(out.String()), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// TestTheCorePathsAreSharedWithTheBytesOfTheirOwnWatch: on the core path the screens use (/api/v1/<name>, and of a
// namespace /api/v1/namespaces/<ns>/<name>), every kind of groups 2 and 3 of another group than the core one is shared,
// and its DATA is the bytes of the list's own watch on that path.
func TestTheCorePathsAreSharedWithTheBytesOfTheirOwnWatch(t *testing.T) {
	own := newNSRig(t, nil)
	shared := newNSRig(t, &namespacedOn)
	type place struct{ name, ns, path, object string }
	var places []place
	for _, group := range []watchKindGroup{watchGroupClusterScoped, watchGroupNamespaced} {
		for _, name := range watchKindGroups[group] {
			resource := watchKinds[name].Resource
			if group == watchGroupClusterScoped {
				places = append(places, place{name, "", "/api/v1/" + name, kindEvent("ADDED", resource, "o-"+resource, "101")})
				continue
			}
			event := nsEvent("ADDED", resource, "team-a", "o-"+resource, "101")
			places = append(places, place{name, "team-a", "/api/v1/namespaces/team-a/" + name, event}, place{name, "", "/api/v1/" + name, event})
		}
	}
	for _, p := range places {
		resource := watchKinds[p.name].Resource
		own.api.set(func(a *kindAPI) { a.events[resource] = []string{p.object} })
		ownConn := socketTo(t, own.m, everyCluster)
		request(t, ownConn, "REQUEST", "c1", p.path, "watch=1")
		var ownRaw json.RawMessage
		if err := ownConn.ReadJSON(&ownRaw); err != nil {
			t.Fatal(err)
		}
		conn := socketTo(t, shared.m, everyCluster)
		request(t, conn, "REQUEST", "c1", p.path, "watch=1")
		firstResync(t, conn)
		waitShared(t, p.path+"'s hub on", func() bool { return shared.api.openedIn(resource, p.ns) == 1 })
		shared.api.sendTo(resource, p.ns, p.object)
		var sharedRaw json.RawMessage
		if err := conn.ReadJSON(&sharedRaw); err != nil {
			t.Fatal(err)
		}
		if string(sharedRaw) != string(ownRaw) {
			t.Errorf("%s: shared frame\n%s\nown watch's frame\n%s", p.path, sharedRaw, ownRaw)
		}
		_ = conn.Close()
		_ = ownConn.Close()
		waitShared(t, p.path+" off the hub", func() bool { return shared.onHubIn(resource, p.ns) == 0 })
	}
}
