package connectioncheck

import (
	"os"
	"regexp"
	"strings"
	"testing"
	"unicode"
)

// githubSlug is how GitHub makes the anchor of a heading: lower case, everything but letters, numbers, spaces, hyphens and
// underscores dropped, each space a hyphen.
func githubSlug(heading string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(heading)) {
		switch {
		case r == ' ':
			b.WriteRune('-')
		case r == '-' || r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r):
			b.WriteRune(r)
		}
	}
	return b.String()
}

var (
	headingLine = regexp.MustCompile(`(?m)^#{1,6} +(.+?) *$`)
	anchorTag   = regexp.MustCompile(`<a id="([^"]+)"></a>`)
)

// anchorsOf are the anchors a page offers: the slug of each heading and each `<a id>`.
func anchorsOf(t *testing.T, path string) map[string]bool {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]bool{}
	for _, m := range headingLine.FindAllStringSubmatch(string(raw), -1) {
		out[githubSlug(m[1])] = true
	}
	for _, m := range anchorTag.FindAllStringSubmatch(string(raw), -1) {
		out[m[1]] = true
	}
	return out
}

// Every page and anchor a fix points at is in the docs, in English and in Korean: the link the screen draws lands on its section.
func TestEveryDocAnchorIsAHeadingOfItsPage(t *testing.T) {
	docs := []string{DocRBAC, DocMetrics, DocStack, DocPrometheus, DocLoki, DocTempo, DocSettings, DocAWS}
	sections := []Section{{Rows: make([]Row, len(docs))}}
	for i, d := range docs {
		sections[0].Rows[i].Fix = &Fix{Doc: d}
	}
	Localize(sections)
	for _, row := range sections[0].Rows {
		for _, c := range []struct{ dir, ref string }{{"../../../../docs/", row.Fix.Doc}, {"../../../../docs/ko/", row.Fix.DocKo}} {
			page, anchor, _ := strings.Cut(c.ref, "#")
			anchors := anchorsOf(t, c.dir+page)
			if anchor != "" && !anchors[anchor] {
				t.Errorf("%s%s has no anchor %q", c.dir, page, anchor)
			}
		}
	}
}

func TestGithubSlug(t *testing.T) {
	for heading, want := range map[string]string{
		"1. Permissions (RBAC) — every target cluster": "1-permissions-rbac--every-target-cluster",
		"1. 권한(RBAC) — 모든 대상 클러스터":                     "1-권한rbac--모든-대상-클러스터",
		"Loki and collector":                           "loki-and-collector",
	} {
		if got := githubSlug(heading); got != want {
			t.Errorf("%q = %q, want %q", heading, got, want)
		}
	}
}
