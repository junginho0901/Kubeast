package main

import (
	"net/http"
	"strings"
	"testing"
)

// A key that starts before a cut and ends after it.
const straddling = "AKIAIOSFODNN7EXAMPLE"

func TestAStoreLineIsMaskedBeforeItIsCut(t *testing.T) {
	said := capStoreLines([]string{strings.Repeat("a ", 93) + straddling + strings.Repeat(" b", 40)})
	if len(said) != 1 || strings.Contains(said[0], "AKIA") || len([]rune(said[0])) > storeWarningMaxChars+1 {
		t.Fatalf("%q", said)
	}
	// cut before it came: the word at the cut is left out
	said = capStoreLines([]string{"token " + strings.Repeat("c", 10) + " " + strings.Repeat("d ", 120) + "AKIAIOSF…"})
	if len(said) != 1 || strings.Contains(said[0], "AKIA") {
		t.Fatalf("%q", said)
	}
	long := strings.Repeat("e ", maskedHeadBytes/2-5) + straddling
	if got := maskedHead(long, maskedHeadBytes); strings.Contains(got, "AKIA") {
		t.Fatalf("%q", got[len(got)-40:])
	}
}

func TestALogShapeIsMaskedBeforeItIsCut(t *testing.T) {
	for at := logShapeChars - 20; at < logShapeChars; at++ {
		if got := lineShape(strings.Repeat("x", at-1) + " " + straddling + " " + strings.Repeat("y", 40)); strings.Contains(got, "AKIA") {
			t.Fatalf("at %d: %q", at, got)
		}
	}
}

func TestAHelmTextAndAnAuditRowAreMaskedBeforeTheyAreCut(t *testing.T) {
	long := strings.Repeat("v ", helmTextCap/2-5) + straddling + strings.Repeat(" w", 100)
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, `{"section":"values","content":"` + long + `"}` })
	out, err := handleHelmRead(ctxFor("c1"), map[string]interface{}{"what": "values", "namespace": "shop", "release": "web"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out, "AKIA") || !strings.Contains(out, "truncated") {
		t.Fatalf("%q", out[len(out)-200:])
	}
	for at := auditDetailCap - 40; at < auditDetailCap; at += 4 {
		row := condenseAuditEntry(map[string]interface{}{"Before": map[string]interface{}{"note": strings.Repeat("n", at-10) + " " + straddling + " tail"}})
		said, _ := row["before"].(string)
		// the whole answer is masked once more on its way out
		if said, _ = redactToolOutput(said); strings.Contains(said, "AKIA") {
			t.Fatalf("at %d: %q", at, said)
		}
	}
}
