package main

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// A key that starts before a cut and ends after it.
const straddling = "AKIAIOSFODNN7EXAMPLE"

func TestAStoreLineIsMaskedBeforeItIsCut(t *testing.T) {
	said := capStoreLines([]string{strings.Repeat("a ", 93) + straddling + strings.Repeat(" b", 40)}, nil)
	if len(said) != 1 || strings.Contains(said[0], "AKIA") || len([]rune(said[0])) > storeWarningMaxChars+1 {
		t.Fatalf("%q", said)
	}
	// cut before it came: the word at the cut is left out
	said = capStoreLines([]string{"token " + strings.Repeat("c", 10) + " " + strings.Repeat("d ", 120) + "AKIAIOSF…"}, nil)
	if len(said) != 1 || strings.Contains(said[0], "AKIA") {
		t.Fatalf("%q", said)
	}
	long := strings.Repeat("e ", maskedHeadBytes/2-5) + straddling
	if got := maskedHead(long, maskedHeadBytes, nil); strings.Contains(got, "AKIA") {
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
		row := condenseAuditEntry(map[string]interface{}{"Before": map[string]interface{}{"note": strings.Repeat("n", at-10) + " " + straddling + " tail"}}, nil)
		said, _ := row["before"].(string)
		// the whole answer is masked once more on its way out
		if said, _ = redactToolOutput(said); strings.Contains(said, "AKIA") {
			t.Fatalf("at %d: %q", at, said)
		}
	}
}

func TestACutLineOfNoSpacesKeepsWhatComesBeforeAQuote(t *testing.T) {
	line := `{"level":"error","kind":"payment","body":"` + strings.Repeat("z", maskedHeadBytes) + `"}`
	if got := maskedHead(line, maskedHeadBytes, nil); !strings.Contains(got, "payment") {
		t.Fatalf("%q", got)
	}
}

func TestTwoPeopleKeepTwoNumbersWhereLinesAreCut(t *testing.T) {
	orig := redactOpts
	t.Cleanup(func() { redactOpts = orig })
	redactOpts = redact.Options{Enabled: true, PII: true, Numbered: true}
	tail := strings.Repeat(" b", 150)
	said := capStoreLines([]string{"from ann@example.com" + tail, "from bob@example.com" + tail}, &redact.Numbers{})
	if len(said) != 2 || !strings.Contains(said[0], "<EMAIL_1>") || !strings.Contains(said[1], "<EMAIL_2>") {
		t.Fatalf("%q", said)
	}
}

func TestAnAnswerCutAtTheOutputLimitHoldsNoPartOfASecret(t *testing.T) {
	limit := outputMaxBytes
	t.Cleanup(func() { outputMaxBytes = limit })
	pem := "-----BEGIN RSA PRIVATE KEY-----\n" + strings.Repeat("MIIEowIBAAKCAQEA0123456789abcdef\n", 5) + "-----END RSA PRIVATE KEY-----"
	for name, secret := range map[string]string{
		"aws": straddling, "github": "ghp_" + strings.Repeat("a1B2c3D4e5F6", 3),
		"jwt": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N7dH7HdHHd", "pem": pem,
		"url": "https://admin:zzqzzqzzq1234@db.example.com/x",
	} {
		// after the secret a text with no space or quote in it
		list := []byte("{\n \"items\": [\n  {\"data\": \"x " + secret + strings.Repeat("y", 80) + "\"}\n")
		from := strings.Index(string(list), secret)
		part := secret
		if name == "pem" {
			part = "MIIEowIBAAKC"
		} else if name == "url" {
			part = "zzqzzqzzq1234"
		}
		for cut := from + 1; cut < min(len(list), from+len(secret)+64); cut++ {
			outputMaxBytes = cut
			out, _ := redactToolOutput(capAnswer(list))
			if !strings.Contains(out, truncatedMarkerLead) {
				t.Fatalf("%s cut at %d: the marker is gone", name, cut)
			}
			if len(part) > 9 && strings.Contains(out, part[:9]) {
				t.Errorf("%s cut at %d: %q", name, cut, out)
				break
			}
		}
	}
	// a long line: at most the last 16 KiB go
	outputMaxBytes = 1 << 20
	for _, long := range []string{strings.Repeat("x", 2<<20), strings.Repeat("ab,", 1<<20), strings.Repeat("\"k\":1,", 1<<19)} {
		if kept := len(capAnswer([]byte(long))); kept < 1<<20-16<<10 {
			t.Errorf("kept %d", kept)
		}
	}
}

func BenchmarkCapAnswer(b *testing.B) {
	for name, text := range map[string]string{"no break": strings.Repeat("x", 2<<20), "many keys": strings.Repeat("-----BEGIN ", 1<<18),
		"many lists": strings.Repeat("args:[}", 1<<19), "open braces": "args:[" + strings.Repeat(`{"`, 1<<20)} {
		out := []byte(text)
		b.Run(name, func(b *testing.B) {
			for range b.N {
				capAnswer(out)
			}
		})
	}
}

func TestAKubectlErrorIsMaskedBeforeItIsCut(t *testing.T) {
	if got := trimKubectlError(strings.Repeat("e ", 145)+straddling+" tail", nil); strings.Contains(got, "AKIA") {
		t.Fatalf("%q", got)
	}
}

func TestAHelmTextThatMaskingAloneBringsWithinTheCapIsNotCalledCut(t *testing.T) {
	long := "password: " + strings.Repeat("p", helmTextCap+100)
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, `{"section":"values","content":"` + long + `"}` })
	out, err := handleHelmRead(ctxFor("c1"), map[string]interface{}{"what": "values", "namespace": "shop", "release": "web"}, bearer())
	if err != nil || strings.Contains(out, "truncated") {
		t.Fatalf("%v %q", err, out)
	}
}

// numberedPII turns personal data masking on for one test.
func numberedPII(t *testing.T, numbered bool) {
	t.Helper()
	orig := redactOpts
	t.Cleanup(func() { redactOpts = orig })
	redactOpts = redact.Options{Enabled: true, PII: true, Numbered: numbered}
}

func TestCutLinesGiveNoEmailNumberWhereAnswersAreNotNumbered(t *testing.T) {
	numberedPII(t, false)
	tail := strings.Repeat(" b", 150)
	said := capStoreLines([]string{"from ann@example.com" + tail, "from bob@example.com" + tail}, &redact.Numbers{})
	if len(said) != 2 || !strings.Contains(said[0], "<REDACTED:email>") || !strings.Contains(said[1], "<REDACTED:email>") {
		t.Fatalf("%q", said)
	}
}

func TestOnePersonGetsOneNumberWhereAnswersAreNotNumbered(t *testing.T) {
	numberedPII(t, false)
	said := capStoreLines([]string{"from ann@example.com 010-1234-5678" + strings.Repeat(" b", 150), "ann@example.com 010-1234-5678"}, &redact.Numbers{})
	content, _ := maskToolOutput(strings.Join(said, "\n")+"\nann@example.com", &redact.Numbers{})
	if strings.Contains(content, "<PHONE_") || strings.Contains(content, "<EMAIL_2>") || strings.Contains(content, "<EMAIL_3>") {
		t.Fatalf("%q", content)
	}
}

func TestAValueOfACutTextIsStillShownToThePersonWhoAsked(t *testing.T) {
	numberedPII(t, true)
	tail := strings.Repeat(" b", 300)
	numbers := &redact.Numbers{Reveal: true}
	said := capStoreLines([]string{"from ann@example.com" + tail}, numbers)
	row := condenseAuditEntry(map[string]interface{}{"Before": map[string]interface{}{"note": "bob@example.com" + tail}}, numbers)
	maskToolOutput(said[0]+" "+row["before"].(string), numbers)
	if got := numbers.Values(); got["<EMAIL_1>"] != "ann@example.com" || got["<EMAIL_2>"] != "bob@example.com" {
		t.Fatalf("%v %v", got, numbers.Held())
	}
}

func TestALongKubectlErrorNumbersWithTheAnswersTable(t *testing.T) {
	numberedPII(t, true)
	numbers := &redact.Numbers{}
	redact.TextNumbered("ann@example.com", redactOpts, numbers)
	if got := trimKubectlError("carl@example.com "+strings.Repeat("e ", 200), numbers); !strings.Contains(got, "<EMAIL_2>") {
		t.Fatalf("%q", got)
	}
}

func TestACallWithNoTableGivesOnePersonOneNumber(t *testing.T) {
	numberedPII(t, true)
	t.Setenv("AI_STORE_WARNINGS", "true")
	toolServerForSecrets(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(storeAnswerWith(`["from ann@example.com` + strings.Repeat(" b", 150) + `","bob@example.com and ann@example.com"]`)))
	})
	got := callTool(t, "prometheus_query", map[string]interface{}{"promql": `sum(up{pod="a"})`})
	if strings.Count(got.Content, "<EMAIL_1>") != 2 || strings.Count(got.Content, "<EMAIL_2>") != 1 {
		t.Fatalf("%s %s", got.Content, got.Error)
	}
}

func TestAWriteWithInputAnswersUpToTheLastBreak(t *testing.T) {
	limit := outputMaxBytes
	t.Cleanup(func() { outputMaxBytes = limit })
	fakeKubectl(t, func([]string) (string, error) { return `{"a":"b","k":"` + straddling + `"}`, nil })
	outputMaxBytes = len(`{"a":"b","k":"AKIAIOSF`)
	out, err := runKubectlWithInput(context.Background(), nil, "input", "apply", "-f", "-")
	if err != nil || strings.Contains(out, "AKIA") || !strings.HasPrefix(out, `{"a":"b","k":"`) {
		t.Fatalf("%v %q", err, out)
	}
}
