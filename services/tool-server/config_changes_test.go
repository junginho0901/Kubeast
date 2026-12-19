package main

import (
	"errors"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

// configReply is a changes answer of k8s-service with the users of three writes: a ConfigMap a Deployment mounts, written
// at -5m; a Secret no running pod uses, at -3m; a ConfigMap a Deployment reads through env, at -40m.
func configReply(now time.Time, notRead string) string {
	at := func(d time.Duration) string { return now.Add(-d).UTC().Format(time.RFC3339) }
	extra := ""
	if notRead != "" {
		extra = `,"config_users_not_read":"` + notRead + `"`
	}
	return `{"changes":[{"when":"` + at(3*time.Minute) + `","kind":"Secret","name":"tls","namespace":"shop","what":"written","by":"cert-manager"},` +
		`{"when":"` + at(5*time.Minute) + `","kind":"ConfigMap","name":"storefront-config","namespace":"shop","what":"written","by":"kubectl-patch"}],` +
		`"summary":{"changes_total":3,"changes_shown":2,"by_source":{"configmaps":2,"secrets":1}},` +
		`"config_in_use":[` +
		`{"when":"` + at(3*time.Minute) + `","kind":"Secret","name":"tls","namespace":"shop","what":"written","by":"cert-manager","keys":["tls.crt","tls.key"],"used_by":[]},` +
		`{"when":"` + at(5*time.Minute) + `","kind":"ConfigMap","name":"storefront-config","namespace":"shop","what":"written","by":"kubectl-patch","keys":["cart_path"],` +
		`"earlier_writers":[{"when":"` + at(5*time.Hour) + `","by":"kubectl-client-side-apply"}],"used_by":[{"workload":"Deployment/storefront","pods":1,"as":["volume"],"pods_with_new_data":1,"pods_with_old_data":0}]},` +
		`{"when":"` + at(40*time.Minute) + `","kind":"ConfigMap","name":"api-env","namespace":"shop","what":"written","by":"helm","used_by":[{"workload":"Deployment/api","pods":2,"as":["env"],"pods_with_new_data":0,"pods_with_old_data":2}]}]` +
		extra + `}`
}

func configAnswer(t *testing.T, switchValue string, a args, reply string) (string, *http.Request) {
	t.Helper()
	t.Setenv("AI_QUIET_CHANGES", switchValue)
	seen := fakeK8sService(t, func(*http.Request) (int, string) { return 200, reply })
	out, err := handleTimeline(ctxFor("c1"), a, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 1 {
		t.Fatalf("asked %d times", len(*seen))
	}
	return out, (*seen)[0]
}

func configNames(t *testing.T, out string) []string {
	t.Helper()
	rows, _ := decode(t, out)["config_in_use"].([]interface{})
	var names []string
	for _, r := range rows {
		names = append(names, r.(map[string]interface{})["name"].(string))
	}
	return names
}

// Off, whatever k8s-service answers and whatever near_time says, the answer and the request are those of the view
// without the users, and a near_time no time reads is not refused.
func TestConfigChanges_OffTheAnswerAndTheRequestAreAsBefore(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	// the window ends at a whole second, so the requests of two calls cannot differ by a second passing between them
	until := now.UTC().Format(time.RFC3339)
	plain := args{"view": "changes", "namespace": "shop", "until_time": until}
	want, wantAsked := configAnswer(t, "", plain, configReply(now, ""))
	if strings.Contains(want, "config_in_use") || strings.Contains(want, "from_near_time") {
		t.Fatalf("off: %s", want)
	}
	withoutUsers := strings.Split(configReply(now, ""), `,"config_in_use"`)[0] + "}"
	for _, value := range []string{"", "false", "0", "no", "t"} {
		for _, a := range []args{plain, {"view": "changes", "namespace": "shop", "until_time": until, "near_time": "not a time"}, {"view": "changes", "namespace": "shop", "until_time": until, "near_time": "10m"}} {
			got, asked := configAnswer(t, value, a, configReply(now, "the pods were not read"))
			if got != want || asked.URL.RawQuery != wantAsked.URL.RawQuery || asked.URL.Path != wantAsked.URL.Path {
				t.Errorf("%q %v: %s asked %s", value, a, got, asked.URL)
			}
		}
		if got, _ := configAnswer(t, value, plain, withoutUsers); got != want {
			t.Errorf("%q: an answer without the users reads %s, want %s", value, got, want)
		}
	}
}

// On, the writes come before the list of changes: those a running pod uses first, the nearest to near_time first, each
// saying how far it is from it, with a note on what a volume, env and subPath read; the request is the same.
func TestConfigChanges_OnTheWritesInUseNearestFirstComeBeforeTheChanges(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	// the window ends at a whole second, as the writes' times are written, so how far each is from it is exact
	window := args{"view": "changes", "namespace": "shop", "until_time": now.UTC().Format(time.RFC3339)}
	_, offAsked := configAnswer(t, "", window, configReply(now, ""))
	for _, value := range []string{"true", "1", "on", " yes "} {
		out, asked := configAnswer(t, value, window, configReply(now, ""))
		if asked.URL.String() != offAsked.URL.String() {
			t.Errorf("%q: asked %s, off %s", value, asked.URL, offAsked.URL)
		}
		// by the window's end: storefront-config (in use, 5m) before api-env (in use, 40m), then tls (not in use)
		if got := configNames(t, out); !reflect.DeepEqual(got, []string{"storefront-config", "api-env", "tls"}) {
			t.Fatalf("%q: config_in_use %v", value, got)
		}
		if strings.Index(out, `"config_in_use":`) > strings.Index(out, `"changes":[`) || strings.Index(out, `"config_in_use_note":`) > strings.Index(out, `"config_in_use":`) {
			t.Fatalf("%q: the writes are not ahead of the changes: %s", value, out)
		}
		first := decode(t, out)["config_in_use"].([]interface{})[0].(map[string]interface{})
		if first["from_near_time"] != "5m0s before" || !reflect.DeepEqual(first["keys"], []interface{}{"cart_path"}) {
			t.Fatalf("%q: first %v", value, first)
		}
		note, _ := decode(t, out)["config_in_use_note"].(string)
		for _, says := range []string{"3 of the 3", "the window's end", "volume", "pods_with_old_data", "never a value"} {
			if !strings.Contains(note, says) {
				t.Errorf("%q: the note does not say %q: %s", value, says, note)
			}
		}
	}
}

// near_time moves which write is nearest; a write more than configLate after it comes after the others in use, since
// what began at near_time began before it.
func TestConfigChanges_NearTimeOrdersTheWritesAndALaterWriteComesAfter(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	near := now.Add(-38 * time.Minute).UTC().Format(time.RFC3339)
	out, _ := configAnswer(t, "true", args{"view": "changes", "namespace": "shop", "near_time": near}, configReply(now, ""))
	// api-env is 2m before; storefront-config is 33m after, later than configLate
	if got := configNames(t, out); !reflect.DeepEqual(got, []string{"api-env", "storefront-config", "tls"}) {
		t.Fatalf("config_in_use %v", got)
	}
	rows := decode(t, out)["config_in_use"].([]interface{})
	if gap := rows[0].(map[string]interface{})["from_near_time"]; gap != "2m0s before" {
		t.Fatalf("api-env from_near_time %v", gap)
	}
	if gap := rows[1].(map[string]interface{})["from_near_time"]; gap != "33m0s after" {
		t.Fatalf("storefront-config from_near_time %v", gap)
	}
	if note, _ := decode(t, out)["config_in_use_note"].(string); !strings.Contains(note, "closest to near_time") {
		t.Fatalf("note %s", note)
	}
	// relative, as since_time reads it: 6m back from the window's end
	out, _ = configAnswer(t, "true", args{"view": "changes", "namespace": "shop", "near_time": "6m"}, configReply(now, ""))
	if got := configNames(t, out); got[0] != "storefront-config" {
		t.Fatalf("near 6m: %v", got)
	}
	t.Setenv("AI_QUIET_CHANGES", "true")
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, configReply(now, "") })
	if _, err := handleTimeline(ctxFor("c1"), args{"view": "changes", "namespace": "shop", "near_time": "yesterday"}, bearer()); !errors.Is(err, errBadRequest) {
		t.Fatalf("near_time yesterday: %v, want a bad request", err)
	}
}

// At most configInUseMax writes are kept; who uses them not known is said, and passed on.
func TestConfigChanges_ItKeepsAFewAndSaysWhenTheUsersAreNotKnown(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	var rows []string
	for i := 0; i < configInUseMax+4; i++ {
		rows = append(rows, `{"when":"`+now.Add(-time.Duration(i+1)*time.Minute).UTC().Format(time.RFC3339)+`","kind":"ConfigMap","name":"cm-`+string(rune('a'+i))+`","namespace":"shop","what":"written","used_by":null}`)
	}
	reply := `{"changes":[],"summary":{"changes_total":10,"changes_shown":0,"by_source":{"configmaps":10}},"config_in_use":[` + strings.Join(rows, ",") +
		`],"config_users_not_read":"the pods could not be read, so who uses these is not known: pods is forbidden"}`
	out, _ := configAnswer(t, "true", args{"view": "changes", "namespace": "shop"}, reply)
	if got := configNames(t, out); len(got) != configInUseMax || got[0] != "cm-a" {
		t.Fatalf("config_in_use %v, want the %d newest", got, configInUseMax)
	}
	m := decode(t, out)
	if m["config_users_not_read"] != "the pods could not be read, so who uses these is not known: pods is forbidden" {
		t.Fatalf("config_users_not_read %v", m["config_users_not_read"])
	}
	if note, _ := m["config_in_use_note"].(string); !strings.Contains(note, "not known, not none") || !strings.Contains(note, "6 of the 10") {
		t.Fatalf("note %s", note)
	}
}

// The issue check is asked for the Services with no ready endpoint only with the switch; off, what is asked and answered
// is as before, and on, the Service rows k8s-service answers are kept and counted like the others.
func TestQuietChanges_TheIssueCheckAsksForServicesWithNoReadyEndpointOnlyWithTheSwitch(t *testing.T) {
	reply := func(r *http.Request) (int, string) {
		row := ""
		if r.URL.Query().Get("with_endpoints") == "true" {
			row = `,{"id":"Service/shop/payments","kind":"Service","name":"payments","namespace":"shop","reason":"NoReadyEndpoints","severity":"warning","message":"its selector matches no pod, so requests to it find no endpoint"}`
		}
		return 200, `{` + issuesWindow + `,"issues":[{"id":"Pod/shop/web-1","kind":"Pod","name":"web-1","namespace":"shop","reason":"CrashLoopBackOff","severity":"critical"}` + row + `]}`
	}
	answer := func(value string) (string, string) {
		t.Helper()
		t.Setenv("AI_QUIET_CHANGES", value)
		seen := fakeK8sService(t, reply)
		out, err := handleIssues(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if len(*seen) != 1 {
			t.Fatalf("asked %d times", len(*seen))
		}
		return out, (*seen)[0].URL.RawQuery
	}
	off, offAsked := answer("")
	if strings.Contains(offAsked, "with_endpoints") || strings.Contains(off, "NoReadyEndpoints") {
		t.Fatalf("off: asked %q, answered %s", offAsked, off)
	}
	for _, value := range []string{"false", "0", "no"} {
		if got, asked := answer(value); got != off || asked != offAsked {
			t.Errorf("%q: asked %q, answered %s", value, asked, got)
		}
	}
	for _, value := range []string{"true", "1", " on "} {
		on, asked := answer(value)
		if !strings.Contains(asked, "with_endpoints=true") {
			t.Errorf("%q: asked %q", value, asked)
		}
		m := decode(t, on)
		if counts, _ := m["counts"].(map[string]interface{}); counts["warning"] != float64(1) || m["total"] != float64(2) || !strings.Contains(on, `"reason":"NoReadyEndpoints"`) {
			t.Errorf("%q: %s", value, on)
		}
	}
}

// When k8s-service could not run the endpoint check (no shared cache), its Collector row reaches the model as a source not
// read — in not_read for a namespace's answer — so "no Service row" does not read as "no Service without endpoints".
func TestQuietChanges_AnEndpointCheckNotRunIsSaidAsNotRead(t *testing.T) {
	t.Setenv("AI_QUIET_CHANGES", "true")
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{` + issuesWindow + `,"issues":[{"id":"Collector/service_endpoints","kind":"Collector","name":"service_endpoints","severity":"info","reason":"NotChecked","message":"Services with no ready endpoint were not checked: the check reads the Services from Kubeast's shared cache only, and the shared cache is not running for this cluster now"}]}`
	})
	out, err := handleIssues(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	notRead, _ := m["not_read"].(map[string]interface{})
	if why, _ := notRead["service_endpoints"].(string); !strings.Contains(why, "shared cache") || m["total"] != float64(0) || m["hint"] != nil {
		t.Fatalf("answer %s", out)
	}
}
