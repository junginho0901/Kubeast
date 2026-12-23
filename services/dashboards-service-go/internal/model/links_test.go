package model

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestLinkScheme_AsABrowserReadsIt(t *testing.T) {
	bom := string(rune(0xFEFF))
	for url, want := range map[string]string{
		"https://grafana.example.com/d/x": "https",
		"HTTP://example.com":              "http",
		"javascript:alert(1)":             "javascript",
		" \x01JavaScript:alert(1)":        "javascript",
		"java\tscr\nipt:alert(1)":         "javascript",
		"data:text/html,<p>":              "data",
		"vbscript:msgbox":                 "vbscript",
		"mailto:a@example.com":            "mailto",
		"/d/abc?var-x=${__value.raw}":     "",
		"d/abc":                           "",
		"//example.com/x":                 "",
		"${__url}":                        "",
		"${base}:8080/x":                  "",
		":x":                              "",
		"1abc:x":                          "",
		bom + "/a":                        "",
		"":                                "",
	} {
		if got := LinkScheme(url); got != want {
			t.Errorf("LinkScheme(%q) = %q, want %q", url, got, want)
		}
	}
}

// A panel has one one-click link at most: a second is a problem at its own oneClick, naming the first.
func TestValidate_RefusesASecondOneClickLink(t *testing.T) {
	d := valid()
	p := d.Spec.Panels["req-rate"]
	p.FieldDefaults.Links = []Link{{URL: "https://a", OneClick: true}, {URL: "https://b"}, {URL: "https://c", OneClick: true}}
	d.Spec.Panels["req-rate"] = p
	got := Validate(d)
	if len(got) != 1 || got[0].Path != "spec.panels.req-rate.fieldDefaults.links[2].oneClick" || !strings.Contains(got[0].Message, "links[0]") {
		t.Fatalf("problems %+v", got)
	}
	p.FieldDefaults.Links = []Link{{URL: "https://a"}, {URL: "https://b", OneClick: true}}
	d.Spec.Panels["req-rate"] = p
	if got := Validate(d); len(got) != 0 {
		t.Fatalf("one one-click link is fine, got %+v", got)
	}
}

// One click is a panel's data link: a dashboard link that holds it is a problem at its own oneClick.
func TestValidate_RefusesOneClickOnADashboardLink(t *testing.T) {
	d := valid()
	d.Spec.Links = []Link{{URL: "https://a"}, {URL: "https://b", OneClick: true}}
	got := Validate(d)
	if len(got) != 1 || got[0].Path != "spec.links[1].oneClick" {
		t.Fatalf("problems %+v", got)
	}
}

// A dashboard's links and a panel's (its data links, an override's and those Grafana gave the panel itself) are http
// or https addresses or paths: another scheme is a problem at the link's url.
func TestValidate_RefusesALinkOfAnotherScheme(t *testing.T) {
	d := valid()
	d.Spec.Links = []Link{{Title: "ok", URL: "https://example.com"}, {Title: "path", URL: "/d/abc"}, {Title: "bad", URL: "javascript:alert(1)"}}
	p := d.Spec.Panels["req-rate"]
	p.FieldDefaults.Links = []Link{{URL: "data:text/html,x"}, {URL: "/d/x?var-pod=${__value.raw}"}}
	p.Overrides[0].Set["links"] = json.RawMessage(`[{"title":"t","url":" vbscript:x"},{"url":"https://x"}]`)
	p.Ext = map[string]json.RawMessage{"links": json.RawMessage(`[{"url":"JAVASCRIPT:x","targetBlank":true}]`)}
	d.Spec.Panels["req-rate"] = p
	var got []string
	for _, pr := range Validate(d) {
		got = append(got, pr.Path)
	}
	want := []string{"spec.links[2].url", "spec.panels.req-rate.ext.links[0].url", "spec.panels.req-rate.fieldDefaults.links[0].url",
		"spec.panels.req-rate.overrides[0].set.links[0].url"}
	if !slices.Equal(got, want) {
		t.Fatalf("problems at %v, want %v", got, want)
	}
}
