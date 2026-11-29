package helm

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"runtime"
	"sort"
	"strconv"
	"testing"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage"
	helmtime "helm.sh/helm/v3/pkg/time"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// The History tab's read against the same stand-in API server: the release's Secrets a page of ten at a time, each
// decoded into its history fields only, with the entries Helm's History gives.

// putRaw stores a revision Secret whose release JSON is written here, gzipped or as Helm wrote it before it gzipped.
func (a *releaseAPI) putRaw(name string, version int, status string, payload map[string]interface{}, gzipped bool) {
	raw, _ := json.Marshal(payload)
	if gzipped {
		var b bytes.Buffer
		gz := gzip.NewWriter(&b)
		_, _ = gz.Write(raw)
		_ = gz.Close()
		raw = b.Bytes()
	}
	a.put(&corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("%s.%s.v%d", storage.HelmStorageType, name, version),
			Labels: map[string]string{"name": name, "owner": "helm", "status": status, "version": strconv.Itoa(version)}},
		Type: SecretType,
		Data: map[string][]byte{"release": []byte(base64.StdEncoding.EncodeToString(raw))},
	})
}

// sdkHistoryFields are the history fields of what action.History answers, as GetHistory took them from it.
func sdkHistoryFields(t *testing.T, s *Service, name string) []HistoryEntry {
	t.Helper()
	cfg, err := s.actionConfig(context.Background(), apiNS)
	if err != nil {
		t.Fatal(err)
	}
	revs, err := action.NewHistory(cfg).Run(name)
	if err != nil {
		t.Fatal(err)
	}
	out := make([]HistoryEntry, 0, len(revs))
	for _, r := range revs {
		e := HistoryEntry{Revision: r.Version}
		if r.Info != nil {
			e.Status = r.Info.Status.String()
			e.Updated = r.Info.LastDeployed.Time
			e.Description = r.Info.Description
		}
		if r.Chart != nil && r.Chart.Metadata != nil {
			e.ChartVersion = r.Chart.Metadata.Version
			e.AppVersion = r.Chart.Metadata.AppVersion
		}
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Revision > out[j].Revision })
	return out
}

func historyJSON(t *testing.T, entries []HistoryEntry) string {
	t.Helper()
	b, err := json.Marshal(entries)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestHistoryFieldsAreTheSDKs(t *testing.T) {
	a := newReleaseAPI(t)
	var rels []*release.Release
	for _, status := range []release.Status{release.StatusUnknown, release.StatusDeployed, release.StatusUninstalled, release.StatusSuperseded,
		release.StatusFailed, release.StatusUninstalling, release.StatusPendingInstall, release.StatusPendingUpgrade, release.StatusPendingRollback} {
		rels = append(rels, revisionOf("shop", len(rels)+1, status))
	}
	next := func(status release.Status) *release.Release {
		r := revisionOf("shop", len(rels)+1, status)
		rels = append(rels, r)
		return r
	}
	next(release.StatusSuperseded).Info.LastDeployed = helmtime.Time{}
	next(release.StatusSuperseded).Chart = nil
	next(release.StatusSuperseded).Chart = &chart.Chart{}
	next(release.StatusFailed).Info.Description = "Rollback to 3 failed: naïve “quoted” <b>&amp; é\n2nd line"
	next(release.StatusSuperseded).Chart.Metadata.AppVersion = ""
	a.store(t, rels...)
	v := len(rels)
	// what Helm's driver does not write: a release without info (its labels need a status), JSON without gzip, and data
	// that does not decode, which both reads leave out
	v++
	a.putRaw("shop", v, "deployed", map[string]interface{}{"name": "shop", "version": v, "chart": map[string]interface{}{"metadata": map[string]string{"name": "c", "version": "9.0.0", "appVersion": "9"}}}, true)
	v++
	a.putRaw("shop", v, "superseded", map[string]interface{}{"name": "shop", "version": v, "info": map[string]string{"status": "superseded", "description": "Install complete",
		"last_deployed": "2026-10-31T23:59:58.123456789+09:00"}, "chart": map[string]interface{}{"metadata": map[string]string{"name": "c", "version": "0.1.0"}}}, false)
	v++
	a.put(&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("sh.helm.release.v1.shop.v%d", v),
		Labels: map[string]string{"name": "shop", "owner": "helm", "status": "deployed", "version": strconv.Itoa(v)}}, Type: SecretType,
		Data: map[string][]byte{"release": []byte("not a release")}})
	a.store(t, revisions("other", 2)...)

	s := a.service()
	got, err := s.GetHistory(context.Background(), apiNS, "shop")
	if err != nil {
		t.Fatal(err)
	}
	for _, ask := range a.lists(false) {
		if ask.limit != strconv.Itoa(historyPage) || ask.selector != "name=shop,owner=helm" {
			t.Errorf("a list of the history asked %+v, want pages of %d of name=shop,owner=helm", ask, historyPage)
		}
	}
	want := sdkHistoryFields(t, s, "shop")
	if len(got) != v-1 || historyJSON(t, got) != historyJSON(t, want) {
		t.Errorf("history (%d entries)\n%s\nthe SDK's (%d)\n%s", len(got), historyJSON(t, got), len(want), historyJSON(t, want))
	}
}

func TestHistoryReadsInPages(t *testing.T) {
	a := newReleaseAPI(t)
	a.store(t, revisions("shop", 157)...)
	s := a.service()
	got, err := s.GetHistory(context.Background(), apiNS, "shop")
	if err != nil {
		t.Fatal(err)
	}
	pages := a.lists(false)
	if len(pages) != 16 || len(a.lists(true)) != 0 || len(a.gets()) != 0 {
		t.Errorf("%d lists with data, %d metadata lists, %d Secrets read, want 16 pages and nothing else", len(pages), len(a.lists(true)), len(a.gets()))
	}
	for i, ask := range pages {
		cont := ""
		if i > 0 {
			cont = strconv.Itoa(i * historyPage)
		}
		if ask.limit != "10" || ask.cont != cont {
			t.Errorf("page %d asked limit %q continue %q, want 10 and %q", i, ask.limit, ask.cont, cont)
		}
	}
	if len(got) != 157 || !sort.SliceIsSorted(got, func(i, j int) bool { return got[i].Revision > got[j].Revision }) || got[0].Revision != 157 || got[0].Status != "deployed" {
		t.Errorf("%d entries, newest %+v, want 157 newest first", len(got), got[0])
	}
	whole := historyJSON(t, got)

	t.Run("a page the server no longer answers is read again through the SDK", func(t *testing.T) {
		a.reset()
		a.expired = func(ask apiAsk) bool { return ask.cont == "30" }
		got, err := s.GetHistory(context.Background(), apiNS, "shop")
		if err != nil {
			t.Fatal(err)
		}
		var whole0 int
		for _, ask := range a.lists(false) {
			if ask.limit == "" {
				whole0++
			}
		}
		if whole0 != 1 || historyJSON(t, got) != whole {
			t.Errorf("%d unpaged lists, history equal to the paged one: %v", whole0, historyJSON(t, got) == whole)
		}
	})
}

// A page of ten Secrets is what the history holds at once, however many revisions the release keeps.
func TestHistoryMemoryDoesNotGrowWithRevisions(t *testing.T) {
	if testing.Short() {
		t.Skip("stores 157 revisions of a quarter MiB each")
	}
	peakAbove := func(n int) float64 {
		a := newReleaseAPI(t)
		a.store(t, bigRevisions("shop", n)...)
		s := a.service()
		ctx := context.Background()
		if _, err := s.GetHistory(ctx, apiNS, "shop"); err != nil {
			t.Fatal(err)
		}
		base := liveHeap()
		peak := peakLive(func() {
			if got, err := s.GetHistory(ctx, apiNS, "shop"); err != nil || len(got) != n {
				t.Errorf("GetHistory: %v", err)
			}
		})
		runtime.KeepAlive(a)
		return float64(peak-min(peak, base)) / (1 << 20)
	}
	// both in several pages, so both have the moments a page's answer and the page before are held together
	few, many := peakAbove(40), peakAbove(157)
	t.Logf("peak live heap above the start: 40 revisions %.1f MiB, 157 revisions %.1f MiB", few, many)
	// Helm's History took 110 MiB more
	if many-few > 16 {
		t.Errorf("157 revisions took %.1f MiB more than 40 to read the history, want under 16", many-few)
	}
}
