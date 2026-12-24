package grafana

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// A Grafana title can be longer than the 100 characters a dashboard here may have: the import keeps its first 100
// characters (never half of one) and the report says so, so the dashboard can be saved without editing the source.
func TestImport_LongTitleIsCutAndSaid(t *testing.T) {
	long := strings.Repeat("가", 150)
	src := []byte(`{"title":"` + long + `","schemaVersion":41,"panels":[{"id":1,"type":"text","title":"t","gridPos":{"x":0,"y":0,"w":6,"h":3},"options":{"content":"x","mode":"markdown"}}]}`)
	d, rep, err := Import(src)
	if err != nil {
		t.Fatal(err)
	}
	if n := utf8.RuneCountInString(d.Metadata.Title); n != 100 {
		t.Fatalf("title has %d characters, want 100", n)
	}
	if !utf8.ValidString(d.Metadata.Title) || !strings.HasPrefix(long, d.Metadata.Title) {
		t.Fatalf("title is not the start of the source's")
	}
	found := false
	for _, f := range rep.Adjusted {
		if f.Path == "title" {
			found = true
		}
	}
	if !found {
		t.Fatalf("report does not say the title was cut: %+v", rep.Adjusted)
	}
	for _, p := range model.Validate(d) {
		if strings.Contains(p.Path, "title") {
			t.Fatalf("title problem: %v", p)
		}
	}
}

func TestImport_TitleOfExactlyTheLimitIsNotAdjusted(t *testing.T) {
	src := []byte(`{"title":"` + strings.Repeat("a", 100) + `","schemaVersion":41,"panels":[{"id":1,"type":"text","title":"t","gridPos":{"x":0,"y":0,"w":6,"h":3},"options":{"content":"x","mode":"markdown"}}]}`)
	_, rep, err := Import(src)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range rep.Adjusted {
		if f.Path == "title" {
			t.Fatalf("a title of the limit is adjusted: %+v", f)
		}
	}
}
