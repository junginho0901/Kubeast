package gitops

import (
	"encoding/json"
	"strings"
	"testing"
)

func obj(t *testing.T, raw string) map[string]interface{} {
	t.Helper()
	var m map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestStripCredentials(t *testing.T) {
	for in, want := range map[string]string{
		"https://user:tok@git.example/org/repo.git":        "https://git.example/org/repo.git",
		"https://tok@git.example/org/repo.git?token=abc#x": "https://git.example/org/repo.git",
		"https://git.example/org/a@b":                      "https://git.example/org/a@b",
		"git@github.com:org/repo.git":                      "git@github.com:org/repo.git",
		"ssh://git@host:22/org/repo":                       "ssh://host:22/org/repo",
		"":                                                 "",
		// a password holding a "/", "?" or "#" it did not encode: nothing of it stays
		"https://user:pa/ss@git.example/org/repo.git":  "https://git.example/org/repo.git",
		"https://user:pa?ss@git.example/org/repo.git":  "https://git.example/org/repo.git",
		"https://user:pa#ss@git.example/org/repo.git":  "https://git.example/org/repo.git",
		"https://git.example:8443/org/@scope/repo.git": "https://git.example:8443/org/@scope/repo.git",
		"https://[::1]:8443/org/@scope/repo.git":       "https://[::1]:8443/org/@scope/repo.git",
		// a password that is digits before the "/" it did not encode, or a token with a "/" and no user: nothing of it stays
		"https://u:12/ss@git.example/org/repo.git": "https://git.example/org/repo.git",
		"https://tok/en@git.example/org/repo.git":  "https://git.example/org/repo.git",
	} {
		if got := StripCredentials(in); got != want {
			t.Errorf("%q: got %q want %q", in, got, want)
		}
	}
}

func TestApplicationStagesAndCredentials(t *testing.T) {
	app := obj(t, `{"metadata":{"name":"api","namespace":"argocd"},"spec":{"project":"p",
	 "sources":[{"repoURL":"https://u:secret@git.example/a.git","path":"x"},{"repoURL":"https://charts.example","chart":"redis","targetRevision":"1.2"}],
	 "destination":{"server":"https://k:pw@cluster.example","namespace":"api"}},
	 "status":{"sync":{"status":"Synced","revision":"0123456789abcdef"},"health":{"status":"Healthy"},"operationState":{"phase":"Failed"}}}`)
	s := SummarizeApplication(app)
	if s["stage"] != StageCritical || s["sync_stage"] != StageOK || s["health_stage"] != StageOK {
		t.Fatalf("a failed operation makes it critical though sync and health are fine: %v", s)
	}
	text, _ := json.Marshal(s)
	if strings.Contains(string(text), "secret") || strings.Contains(string(text), "pw@") {
		t.Fatalf("credentials leaked: %s", text)
	}
	for in, want := range map[string]string{"Healthy": StageOK, "Progressing": StageWarning, "Suspended": StageWarning, "Missing": StageWarning, "Degraded": StageCritical, "Unknown": StageUnknown, "": StageUnknown} {
		if got := ArgoHealthStage(in); got != want {
			t.Errorf("health %q: %s", in, got)
		}
	}
	if ArgoSyncStage("OutOfSync") != StageWarning || ArgoSyncStage("Weird") != StageUnknown {
		t.Fatal("sync stages")
	}
	// An application with no status at all is unknown, never ok.
	if s := SummarizeApplication(obj(t, `{"metadata":{"name":"n"}}`)); s["stage"] != StageUnknown {
		t.Fatalf("no status: %v", s)
	}
}

func TestFluxStages(t *testing.T) {
	mk := func(spec, status string) map[string]interface{} {
		return obj(t, `{"kind":"Kustomization","metadata":{"name":"k","namespace":"flux-system"},"spec":`+spec+`,"status":`+status+`}`)
	}
	for name, c := range map[string]struct{ spec, status, stage string }{
		"ready":         {`{}`, `{"conditions":[{"type":"Ready","status":"True","reason":"ReconciliationSucceeded"}]}`, StageOK},
		"failed":        {`{}`, `{"conditions":[{"type":"Ready","status":"False","reason":"BuildFailed"}]}`, StageCritical},
		"retrying":      {`{}`, `{"conditions":[{"type":"Ready","status":"False","reason":"BuildFailed"},{"type":"Reconciling","status":"True","reason":"ProgressingWithRetry"}]}`, StageCritical},
		"first run":     {`{}`, `{"conditions":[{"type":"Reconciling","status":"True","reason":"Progressing"}]}`, StageWarning},
		"progressing":   {`{}`, `{"conditions":[{"type":"Ready","status":"Unknown","reason":"Progressing"},{"type":"Reconciling","status":"True"}]}`, StageWarning},
		"suspended":     {`{"suspend":true}`, `{"conditions":[{"type":"Ready","status":"True"}]}`, StageWarning},
		"no ready":      {`{}`, `{}`, StageUnknown},
		"ready unknown": {`{}`, `{"conditions":[{"type":"Ready","status":"Unknown"}]}`, StageUnknown},
	} {
		if got := SummarizeFlux(mk(c.spec, c.status))["stage"]; got != c.stage {
			t.Errorf("%s: %v want %s", name, got, c.stage)
		}
	}
	s := SummarizeFlux(obj(t, `{"kind":"GitRepository","metadata":{"name":"g"},"spec":{"url":"https://u:t@git.example/r.git"},"status":{"artifact":{"revision":"main@sha1:0123456789abcdef"}}}`))
	if s["source"] != "https://git.example/r.git" || s["revision"] != "main@01234567" {
		t.Fatalf("source: %v", s)
	}
	k := SummarizeFlux(mk(`{"sourceRef":{"kind":"GitRepository","name":"flux-system","namespace":"flux-system"}}`, `{"lastAppliedRevision":"main@sha1:aaaaaaaaaaaa"}`))
	if k["source"] != "flux-system/GitRepository/flux-system" {
		t.Fatalf("sourceRef: %v", k)
	}
}

func TestRolloutStages(t *testing.T) {
	r := SummarizeRollout(obj(t, `{"metadata":{"name":"r","namespace":"a"},"spec":{"replicas":4,"strategy":{"canary":{"steps":[{},{},{}]}},
	 "template":{"spec":{"containers":[{"image":"app:1"},{"image":"side:1"}]}}},
	 "status":{"phase":"Paused","readyReplicas":3,"currentStepIndex":1,"canary":{"weights":{"canary":{"weight":20}}}}}`))
	if r["stage"] != StageWarning || r["strategy"] != "canary" || r["step"] != "1/3" || r["weight"] != 20 || r["ready"] != int64(3) || r["desired"] != int64(4) || r["image"] != "app:1 (+1)" {
		t.Fatalf("canary: %v", r)
	}
	if SummarizeRollout(obj(t, `{"metadata":{"name":"r"},"spec":{"strategy":{"blueGreen":{}}}}`))["stage"] != StageUnknown {
		t.Fatal("no phase is unknown")
	}
	for in, want := range map[string]string{"Healthy": StageOK, "Degraded": StageCritical, "Progressing": StageWarning} {
		if RolloutStage(in) != want {
			t.Errorf("%s", in)
		}
	}
	if _, has := SummarizeRollout(obj(t, `{"metadata":{"name":"r"},"spec":{"strategy":{"canary":{}}}}`))["weight"]; has {
		t.Fatal("a weight the status does not give is not guessed")
	}
}

func TestRowCarriesAgeAndLeavesTheAIKeysOut(t *testing.T) {
	row := Row("argocd", obj(t, `{"metadata":{"name":"a","creationTimestamp":"2026-12-01T00:00:00Z"},"status":{"conditions":[{"type":"SyncError","message":"m"}]}}`))
	if row["created_at"] != "2026-12-01T00:00:00Z" || row["stage"] != StageCritical {
		t.Fatalf("%v", row)
	}
	for _, k := range []string{"problem", "sync_status", "conditions", "problem_resources"} {
		if _, has := row[k]; has {
			t.Errorf("%s", k)
		}
	}
}
