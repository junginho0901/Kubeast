//go:build parcalive

// Reads of this package against a running Parca, which the other tests stand in for with a fake server. It runs only
// with the build tag parcalive:
//
//	PARCA_LIVE_URL=http://127.0.0.1:7070 PARCA_LIVE_OUT=/tmp/parca go test -tags parcalive -run TestParcaLive -v ./internal/profiles/
//
// PARCA_LIVE_CLUSTER, PARCA_LIVE_NAMESPACE and PARCA_LIVE_POD name the series to read (deploy/kind/profiles-parca.yaml
// writes them). A fact that differs from what the code expects fails the test; one that this store cannot show is
// written to unchecked.txt, and one that differs from the design without breaking a read to differs.txt.
package profiles

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/apache/arrow-go/v18/arrow/ipc"
)

type keep struct{ last []byte }

func (k *keep) RoundTrip(r *http.Request) (*http.Response, error) {
	res, err := http.DefaultTransport.RoundTrip(r)
	if err != nil {
		return nil, err
	}
	b, err := io.ReadAll(res.Body)
	res.Body.Close()
	k.last, res.Body = b, io.NopCloser(bytes.NewReader(b))
	return res, err
}

func liveEnv(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}

func TestParcaLive(t *testing.T) {
	url, out := os.Getenv("PARCA_LIVE_URL"), os.Getenv("PARCA_LIVE_OUT")
	if url == "" || out == "" {
		t.Fatal("PARCA_LIVE_URL and PARCA_LIVE_OUT are needed")
	}
	cluster, namespace, pod := liveEnv("PARCA_LIVE_CLUSTER", "kubeast-v091"), liveEnv("PARCA_LIVE_NAMESPACE", "parca"), liveEnv("PARCA_LIVE_POD", "parca-self")
	kept := &keep{}
	client := &http.Client{Timeout: 60 * time.Second, Transport: kept}
	store, err := New(Config{Enabled: true, ClusterLabel: "cluster", NamespaceLabel: "namespace", ServiceLabel: "service_name",
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxNodes: 2048, Timeout: time.Minute, PerUserPerMinute: 1000})
	if err != nil {
		t.Fatal(err)
	}
	store.OwnStores = func(context.Context, string) []NamedPlace {
		return []NamedPlace{{Name: "live", Default: true, Place: Place{Kind: KindParca, URL: url, ClusterValue: cluster}}}
	}
	rd, err := store.at(context.Background(), "live")
	if err != nil {
		t.Fatal(err)
	}
	rd.client = client
	p := parca{rd}
	ctx := context.Background()
	end := time.Now()
	start := end.Add(-10 * time.Minute)
	matchers := []string{fmt.Sprintf(`cluster="%s"`, cluster)}

	var unchecked, differs []string
	write := func(name string, v any) {
		b, ok := v.([]byte)
		if !ok {
			b, _ = json.MarshalIndent(v, "", "  ")
		}
		if err := os.WriteFile(filepath.Join(out, name), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	defer func() {
		write("unchecked.txt", []byte(strings.Join(unchecked, "\n")))
		write("differs.txt", []byte(strings.Join(differs, "\n")))
	}()
	raw := func(path, query string) (int, string, []byte) {
		res, err := client.Get(url + path + "?" + query)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, res.Header.Get("Content-Type"), b
	}

	// types and the type ID string
	types, err := p.types(ctx, start, end)
	write("types.json", types)
	if err != nil {
		t.Fatalf("types: %v", err)
	}
	typeID := ""
	for _, ty := range types {
		// CPU first, as a scrape or Parca Agent names it
		cpu := strings.HasPrefix(ty.ID, "process_cpu:cpu:nanoseconds:") || strings.HasPrefix(ty.ID, "parca_agent:samples:count:cpu:")
		if checkFlameChart(Filter{Type: ty.ID, Pod: pod}, start, end) == nil && (typeID == "" || cpu) {
			typeID = ty.ID
		}
	}
	if typeID == "" {
		t.Fatalf("no type a flame chart can be made of among %d types (scraping for a minute?)", len(types))
	}

	// no data, and a path the store does not serve: 200 with a page
	old := rangeParams(end.Add(-48*time.Hour), end.Add(-47*time.Hour))
	old.Set("profile_type", typeID)
	for name, c := range map[string][2]string{"nodata": {"/api/profiles/labels", old.Encode()}, "unknown-path": {"/api/profiles/no-such-path", ""}} {
		status, media, body := raw(c[0], c[1])
		write(name+".txt", []byte(fmt.Sprintf("%d %s\n%.300s", status, media, body)))
		// a path not served is a page; no data is a page or JSON
		if status != http.StatusOK || !strings.HasPrefix(media, "text/html") && (name != "nodata" || !strings.HasPrefix(media, "application/json")) {
			differs = append(differs, fmt.Sprintf("%s answered %d %s", name, status, media))
		}
	}
	none, _, err := p.flame(ctx, matchers, typeID, end.Add(-48*time.Hour), end.Add(-47*time.Hour), 100, false)
	write("nodata-flame.json", none)
	if err != nil {
		t.Errorf("a range with no data: %v", err)
	}

	empty, err := p.flameChart(ctx, matchers, "namespace", typeID, end.Add(-48*time.Hour), end.Add(-47*time.Hour))
	write("nodata-flamechart.json", empty)
	if err != nil || len(empty.Lanes) != 0 {
		t.Errorf("a flame chart of a range with no data: %d lanes, %v", len(empty.Lanes), err)
	}
	wide, err := p.flameChart(ctx, append(matchers, fmt.Sprintf(`pod="%s"`, pod)), "namespace", typeID, end.Add(-14*time.Minute), end)
	write("flamechart-14m.json", wide)
	// a scrape's profiles share their time, which the 10 minute read below reports
	if err != nil && !errors.Is(err, errFlameMoment) {
		t.Errorf("a flame chart of 14 minutes: %v", err)
	}

	names, err := p.labelNames(ctx, matchers, typeID, start, end)
	write("labels.json", names)
	if err != nil || len(names) == 0 {
		t.Errorf("label names %v: %v", names, err)
	}
	values, err := p.labelValues(ctx, matchers, typeID, "namespace", start, end)
	write("namespaces.json", values)
	if err != nil || len(values) == 0 {
		t.Errorf("namespace values %v: %v", values, err)
	}
	if graph, _, err := p.flame(ctx, matchers, typeID, start, end, 2048, false); err != nil || len(graph.Names) < 2 {
		t.Errorf("flame graph: %d names, %v", len(graph.Names), err)
	}
	write("flamegraph-raw.json", kept.last)

	// the flame chart record: its column types, the grouping and its size
	chart, err := p.flameChart(ctx, append(matchers, fmt.Sprintf(`pod="%s"`, pod)), "namespace", typeID, start, end)
	write("flamechart-raw.json", kept.last)
	var in struct {
		FlamegraphArrow struct {
			Record []byte `json:"record"`
		} `json:"flamegraphArrow"`
	}
	_ = json.Unmarshal(kept.last, &in)
	var columns []string
	if r, rerr := ipc.NewReader(bytes.NewReader(in.FlamegraphArrow.Record)); rerr == nil {
		for _, f := range r.Schema().Fields() {
			columns = append(columns, fmt.Sprintf("%s %s", f.Name, f.Type))
		}
		r.Release()
	}
	write("columns.txt", []byte(strings.Join(columns, "\n")))
	write("sizes.txt", []byte(fmt.Sprintf("response %d bytes\nrecord %d bytes\n", len(kept.last), len(in.FlamegraphArrow.Record))))
	write("flamechart.json", chart)
	switch {
	// an Agent writes each sample's own time, so there the refusal is a failure
	case errors.Is(err, errFlameMoment) && !strings.HasPrefix(typeID, "parca_agent:"):
		unchecked = append(unchecked, "flame chart bars: the stacks of this store's profiles share their profile's time, as a scrape's do; read them where an Agent runs")
	case err != nil:
		t.Errorf("flame chart: %v (column types in columns.txt)", err)
	case len(chart.Bars) == 0:
		t.Errorf("flame chart: no bars for pod %q", pod)
	default:
		// a bar off the time axis would be a timestamp in another unit, which the read above refuses
		for _, b := range chart.Bars {
			if b[2] < -int64(flameChartSlack) || b[3] <= 0 || b[3] > int64(end.Sub(start)) {
				t.Errorf("flame chart: bar %v does not fit the range", b)
				break
			}
		}
		lanes, _ := json.Marshal(chart.Lanes)
		if !bytes.Contains(lanes, []byte(namespace)) {
			t.Errorf("no lane carries the namespace %q: %s", namespace, lanes)
		}
	}
	unchecked = append(unchecked, "thread_id and cpu lanes: written by Parca Agent only; read flamechart.json where an Agent runs")

	// a graph too large to send: the trimmed ask is taken by the store; the 429 itself needs a store this large
	q := rangeParams(start, end)
	q.Set("mode", "MODE_MERGE")
	q.Set("report_type", "REPORT_TYPE_FLAMEGRAPH_TABLE")
	q.Set("merge.query", typeID+selectorText(matchers))
	q.Set("merge.start", q.Get("start"))
	q.Set("merge.end", q.Get("end"))
	q.Set("node_trim_threshold", parcaTrim)
	q.Del("start")
	q.Del("end")
	status, media, body := raw("/api/profiles/query", q.Encode())
	write("trimmed.txt", []byte(fmt.Sprintf("%d %s %d bytes\n%.300s", status, media, len(body), body)))
	if status != http.StatusOK || !strings.HasPrefix(media, "application/json") {
		t.Errorf("node_trim_threshold: %d %s", status, media)
	}
	unchecked = append(unchecked, "429 \"received message larger than max\": this store holds too little to answer it")
}
