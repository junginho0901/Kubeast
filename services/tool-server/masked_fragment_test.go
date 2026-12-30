package main

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

// A read may start inside a key's block, where the BEGIN mark is not: the body lines are masked all the same.
func TestALogReadFromInsideAKeyBlockMasksTheBody(t *testing.T) {
	secretsMasked(t)
	pem := strings.Split(strings.TrimRight(secretPEM("Ab3d"), "\n"), "\n")
	body, end := pem[1], pem[3]
	short := body[:16]
	kept := []string{"INFO ready", "digest " + strings.Repeat("0a1b", 16), strings.Repeat("0a1b", 16),
		"com/example/internal/handler/UserAuthenticationServiceImplementationOfTheStore", "done", "OK"}
	logs := map[string][]string{
		"the end of a block":      append([]string{body, body, short, end}, kept...),
		"inside a block":          append([]string{body, body}, kept...),
		"a body before the mark":  append([]string{body + end}, kept...),
		"the last line and after": append([]string{body, short}, kept...),
	}
	for name, texts := range logs {
		for _, whole := range []string{"true", "false"} {
			for _, search := range []string{"", "Ab3d", "INFO"} {
				t.Setenv("AI_LOG_READ_WHOLE", whole)
				lines := background(len(texts), logDay, time.Second, func(i int) string { return texts[i] })
				onePod(lines).serve(t)
				a := args{"pod_name": "web-1", "namespace": "shop", "container": "app", "tail_lines": float64(len(texts))}
				if search != "" {
					a["grep"] = search
				}
				out, err := handleGetPodLogs(context.Background(), a, http.Header{})
				got := sent(t, out, err)
				if strings.Contains(got, short) {
					t.Errorf("%s, whole=%s grep %q: a part of the key is in the answer:\n%s", name, whole, search, got)
				}
				if search == "" && whole == "false" {
					for _, line := range kept {
						if !strings.Contains(got, line) {
							t.Errorf("%s: %q is gone:\n%s", name, line, got)
						}
					}
				}
			}
		}
	}
}

// A store's lines and the lines of several containers go the same way, each stream by itself.
func TestKeyLinesOfAStoreAndOfSeveralContainers(t *testing.T) {
	secretsMasked(t)
	body := strings.Split(secretPEM("Ab3d"), "\n")[1]
	rows := []interface{}{}
	for i, line := range []string{body, body[:16], "done"} {
		rows = append(rows, map[string]interface{}{"ts": logDay.Add(time.Duration(i) * time.Second).Format(time.RFC3339Nano), "pod": "web-1", "line": line})
	}
	maskLogLines(context.Background(), rows)
	for i, want := range []string{"<REDACTED:pem>", "<REDACTED:pem>", "done"} {
		if got := rows[i].(map[string]interface{})["line"]; got != want {
			t.Errorf("line %d: %v, want %s", i, got, want)
		}
	}
	text := "[pod/web-1/app] " + body + "\n[pod/web-1/side] Done\n[pod/web-1/app] " + body[:16]
	want := "<REDACTED:pem>\n[pod/web-1/side] Done\n<REDACTED:pem>"
	if got := maskKeyFragments(context.Background(), text); got != want {
		t.Errorf("%q, want %q", got, want)
	}
}

// A certificate printed whole is masked by its shape and not counted as a private key; a private key beside it is, when
// its BEGIN mark was read, and shows none of its body either way.
func TestACertificateIsNotCountedAsAPrivateKey(t *testing.T) {
	secretsMasked(t)
	pem := strings.Split(strings.TrimRight(secretPEM("Ab3d"), "\n"), "\n")
	body := pem[1]
	mark := func(kind, edge string) string {
		return strings.Replace(pem[map[string]int{"BEGIN": 0, "END": 3}[edge]], "RSA PRIVATE KEY", kind, 1)
	}
	cert := []string{mark("CERTIFICATE", "BEGIN"), body, body, mark("CERTIFICATE", "END")}
	for name, c := range map[string]struct {
		texts             []string
		privateKeys, pems int
	}{
		"a certificate":                  {cert, 0, 1},
		"a key read from inside it":      {[]string{body, body, pem[3], "INFO ready"}, 0, 1},
		"a certificate then a key":       {append(append(slices.Clone(cert), "INFO ready"), pem...), 1, 1},
		"a key with no end":              {[]string{pem[0], body, body}, 1, 0},
		"a certificate cut before a key": {append([]string{cert[0], body, "INFO ready"}, pem...), 1, 1},
		"a mark only named":              {[]string{"ERROR no " + pem[0] + " in tls.key", "Done", "Started1"}, 0, 0},
	} {
		for _, whole := range []string{"true", "false"} {
			t.Setenv("AI_LOG_READ_WHOLE", whole)
			lines := background(len(c.texts), logDay, time.Second, func(i int) string { return c.texts[i] })
			onePod(lines).serve(t)
			masks := &readMasks{}
			ctx := context.WithValue(context.Background(), readMasksKey{}, masks)
			out, err := handleGetPodLogs(ctx, args{"pod_name": "web-1", "namespace": "shop", "container": "app"}, http.Header{})
			if err != nil {
				t.Fatal(err)
			}
			got, final := redactToolOutput(out)
			if strings.Contains(got, body[:16]) {
				t.Errorf("%s, whole=%s: body shown:\n%s", name, whole, got)
			}
			want := c.privateKeys
			if name == "a mark only named" {
				if !strings.Contains(got, "Done") || !strings.Contains(got, "Started1") {
					t.Errorf("%s, whole=%s: words masked:\n%s", name, whole, got)
				}
				if whole == "true" {
					want = 1 // the line-by-line read counts a BEGIN mark where it sees it
				}
			}
			private, pems := masks.stats.Kinds["private_key"], masks.stats.Kinds["pem"]
			if final != nil {
				private += final.Kinds["private_key"]
			}
			if private != want || pems != c.pems {
				t.Errorf("%s, whole=%s: private_key %d pem %d, want %d %d:\n%s", name, whole, private, pems, want, c.pems, got)
			}
		}
	}
}
