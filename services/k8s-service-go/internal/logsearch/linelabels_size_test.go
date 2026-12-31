package logsearch

import (
	"context"
	"fmt"
	"maps"
	"testing"
	"time"
)

// The size and time of an answer of 1,000 lines with 20 labels each, without and with sources (go test -v -run Measure).
func TestMeasureSourcesAnswer(t *testing.T) {
	const lines = 1000
	labels := numbered(20, "label_", "value-0123456789")
	for _, c := range []struct {
		name    string
		streams int
	}{{"20 streams", 20}, {"a stream a line", lines}} {
		var streams []lokiStream
		for i := range c.streams {
			own := maps.Clone(labels)
			own["label_000"] = fmt.Sprintf("stream-%04d", i)
			var values [][]any
			for j := i; j < lines; j += c.streams {
				values = append(values, value(j, "GET /api/items 200 12ms request done", map[string]string{"detected_level": "info", "trace": "0123456789abcdef"}, nil))
			}
			streams = append(streams, lokiStream{own, values})
		}
		body := lokiBody(t, true, streams...)
		for _, sources := range []bool{false, true} {
			srv, _ := labelStore(t, body)
			s, err := New(testConfig(srv.URL))
			if err != nil {
				t.Fatal(err)
			}
			req := QueryRequest{Cluster: "self", Query: `{app="web"}`, Start: labelBase.Add(-time.Hour), End: labelBase.Add(time.Hour), Limit: lines, Forward: true, Sources: sources}
			var res Result
			const reads = 20
			start := time.Now()
			for range reads {
				if res, err = s.Query(context.Background(), req); err != nil {
					t.Fatal(err)
				}
			}
			t.Logf("%s, sources %v: store answer %d bytes, console answer %d bytes, %d streams, labelsCut %v, %v a read",
				c.name, sources, len(body), jsonSize(res), len(res.Streams), res.LabelsCut, time.Since(start)/reads)
		}
	}
}
