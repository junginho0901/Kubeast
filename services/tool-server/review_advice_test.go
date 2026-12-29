package main

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// A refusal that quotes why the list of kinds could not be read quotes the reason, not the table printed before it.
func TestARefusedManifestSaysWhyTheKindsCouldNotBeRead(t *testing.T) {
	fakeKubectl(t, func([]string) (string, error) {
		return kubectlErr(strings.Repeat("widgets   w   example.com/v1   true   Widget\n", 300) + "error: unable to retrieve the complete list of server APIs: metrics.k8s.io/v1beta1")
	})
	err := besideNamespace(ctxFor("why-unread"), bearer(), []gitops.Object{{Group: "example.com", Kind: "Widget", Name: "w"}})
	if err == nil || !strings.Contains(err.Error(), "(unable to retrieve") || strings.Contains(err.Error(), "widgets   w") {
		t.Fatalf("%v", err)
	}
}

// A name list that is full before the next namespace is read is a cut list.
func TestANameListFullBeforeTheNextNamespaceSaysItIsCut(t *testing.T) {
	fakeKubectl(t, func([]string) (string, error) {
		var b strings.Builder
		for i := range candidateListCap {
			b.WriteString("a   w" + strconv.Itoa(i) + "\n")
		}
		return b.String(), nil
	})
	if _, _, truncated, _ := listNames(ctxFor("c1"), bearer(), "configmaps", []string{"a", "b"}, ""); !truncated {
		t.Fatal("not said to be cut")
	}
}

// The list of kinds is read once for a word it does not hold, and a read's note does not read it again.
func TestAWordTheClusterDoesNotHoldDoesNotReadTheKindsTwice(t *testing.T) {
	calls := fakeKubectl(t, func([]string) (string, error) { return "NAME   SHORTNAMES   APIVERSION   NAMESPACED   KIND\n", nil })
	ctx := ctxFor("once-" + time.Now().String())
	if _, err := writeNamesOneKind(ctx, bearer(), "nothings", "shop"); err != nil || len(*calls) != 1 {
		t.Fatalf("%d reads %v", len(*calls), err)
	}
	withKindNote(ctx, bearer(), "nothings", "x")
	if len(*calls) != 1 {
		t.Fatalf("a note read again: %d reads", len(*calls))
	}
}

// A search of logs that finds nothing says how many lines hold a hidden value, whatever was searched for.
func TestASearchWithoutAMatchSaysHowManyLinesHoldHiddenValues(t *testing.T) {
	lines := []fixLine{{at: logDay, text: "INFO connect password=hunter2secret"}, {at: logDay.Add(time.Second), text: "INFO ready"}}
	const said = "# 1 of the lines read holds a value Kubeast hides"
	for _, whole := range []string{"false", "true"} {
		t.Setenv("AI_LOG_READ_WHOLE", whole)
		onePod(lines).serve(t)
		for _, needle := range []string{"hunter2", "no-such-word"} {
			if out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "grep": needle}); !strings.Contains(out, said) {
				t.Errorf("whole=%s %s: %s", whole, needle, out)
			}
		}
		if out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "grep": "ready"}); strings.Contains(out, "Kubeast hides") {
			t.Errorf("whole=%s: said with a match: %s", whole, out)
		}
	}
}

// Masking a line that holds a hidden value is slow: over a long log the count stops, so the search still reads all of it.
func TestTheCountOfHiddenLinesOfALongLogStops(t *testing.T) {
	t.Setenv("AI_LOG_READ_WHOLE", "true")
	var lines []fixLine
	for i := range 1200 {
		lines = append(lines, fixLine{at: logDay.Add(time.Duration(i) * time.Second), text: "INFO connect password=hunter" + strconv.Itoa(i)})
	}
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "grep": "no-such-word"})
	if !strings.Contains(out, "0 of 1200 lines matched") || !strings.Contains(out, "# At least 1000 of the lines read hold a value Kubeast hides") {
		t.Fatal(out)
	}
}

// With two or more trace stores the answer of a trace read names the store it was read from.
func TestATraceAnswerNamesTheStoreRead(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("X-Kubeast-Trace-Source", "tempo-b")
		_, _ = w.Write([]byte(`{"traces":[]}`))
	}))
	orig := k8sServiceURL
	k8sServiceURL = srv.URL
	t.Cleanup(func() { k8sServiceURL = orig; srv.Close() })
	out, err := buildToolRegistry()["traces_search"].Handler(ctxFor("c1"), args{"traceql": `{ status = error }`}, bearer())
	if err != nil || !strings.Contains(out, `"trace_store":"tempo-b"`) {
		t.Fatalf("%s %v", out, err)
	}
}

// The reads of the past search no log line for the word "error" and name no setup's labels.
func TestPastReadsAskForTheLevelFilterNotAWord(t *testing.T) {
	for _, backend := range []string{"loki", "victorialogs"} {
		t.Setenv("LOG_SEARCH_BACKEND", backend)
		said := pastReads("shop")
		for _, not := range []string{"(?i)", "error|", "k8s_namespace_name", "k8s.namespace.name"} {
			if strings.Contains(said, not) {
				t.Errorf("%s: %s", backend, said)
			}
		}
		// logs_labels does not always have a level filter to give
		if !strings.Contains(said, `{<namespace label>="shop"} <level filter>`) || !strings.Contains(said, "its level filter where it gives one") {
			t.Errorf("%s: %s", backend, said)
		}
	}
}
