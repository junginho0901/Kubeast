package api

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// memAIFeedback is the AIFeedbackStore in memory; the Postgres one is held to the same answers by internal/store's tests.
type memAIFeedback struct {
	mu     sync.Mutex
	rows   map[string]store.AIFeedback
	pruned []time.Time
	asked  [2]time.Time
	cap    int
}

func newMemAIFeedback() *memAIFeedback {
	return &memAIFeedback{rows: map[string]store.AIFeedback{}, cap: store.MaxAIFeedbackPerDay}
}

func (m *memAIFeedback) AIFeedbackPut(_ context.Context, f store.AIFeedback) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := f.UserID + "/" + f.AnswerID
	if old, ok := m.rows[key]; ok {
		old.Value, old.Reason = f.Value, f.Reason
		m.rows[key] = old
		return true, nil
	}
	n := 0
	for _, r := range m.rows {
		if r.UserID == f.UserID {
			n++
		}
	}
	if n >= m.cap {
		return false, store.ErrAIFeedbackLimit
	}
	m.rows[key] = f
	return false, nil
}

func (m *memAIFeedback) AIFeedbackPrune(_ context.Context, before time.Time) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pruned = append(m.pruned, before)
	return 0, nil
}

// AIFeedbackSummary counts every row held (the period is the Postgres store's to cut, held by its own test) and keeps
// the period it was asked for.
func (m *memAIFeedback) AIFeedbackSummary(_ context.Context, since, until time.Time) (store.AIFeedbackSummary, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.asked = [2]time.Time{since, until}
	out := store.AIFeedbackSummary{Rows: []store.AIFeedbackModelCount{}, Reasons: []store.AIFeedbackReasonCount{}}
	at := map[[3]string]int{}
	reasons := map[[2]string]int{}
	for _, r := range m.rows {
		k := [3]string{r.Surface, r.Task, r.Model}
		if at[k] == 0 {
			out.Rows = append(out.Rows, store.AIFeedbackModelCount{Surface: r.Surface, Task: r.Task, Model: r.Model})
			at[k] = len(out.Rows)
		}
		c := &out.Rows[at[k]-1]
		if r.Value == "up" {
			c.Up++
		} else {
			c.Down++
			if r.Reason != "" {
				reasons[[2]string{r.Task, r.Reason}]++
			}
		}
	}
	for k, n := range reasons {
		out.Reasons = append(out.Reasons, store.AIFeedbackReasonCount{Task: k[0], Reason: k[1], Count: n})
	}
	return out, nil
}

var (
	assister      = auth.TokenPayload{UserID: "u-assist", Email: "assist@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "ai.tool.dashboards_assist"}}}
	assistLimited = auth.TokenPayload{UserID: "u-assist-ns", Email: "assist-ns@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "ai.tool.dashboards_assist"}},
		Namespaces: map[string][]string{"c1": {"web"}}}
	noneNS = auth.TokenPayload{UserID: "u-assist-none", Email: "none@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "ai.tool.dashboards_assist"}},
		Namespaces: map[string][]string{"c1": {}}}
)

const answerOne = "00000000-0000-4000-8000-0000000000a1"

func feedbackBody(over map[string]any) map[string]any {
	b := map[string]any{"cluster": "c1", "surface": "editor", "task": "explain_panel", "answer_id": answerOne, "value": "up"}
	for k, v := range over {
		if v == nil {
			delete(b, k)
		} else {
			b[k] = v
		}
	}
	return b
}

func feedbackHarnessWith(t *testing.T) (*harness, *memAIFeedback) {
	hs := newHarness(t)
	mem := newMemAIFeedback()
	hs.api.AIFeedback = mem
	return hs, mem
}

func TestAMarkIsStoredChangedAndLeavesItsRows(t *testing.T) {
	hs, mem := feedbackHarnessWith(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	rec := hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(map[string]any{"dashboard_id": id, "value": "down", "reason": "wrong", "model": "gpt-5.1-2026-01-01"}))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"changed":false`) {
		t.Fatalf("mark = %d %s", rec.Code, rec.Body.String())
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionAIFeedbackCreate || row.Result != audit.ResultSuccess || row.TargetID != id || row.Cluster != "c1" || row.ActorUserID != assister.UserID {
		t.Fatalf("row = %+v", row)
	}
	if field(t, row.After, "value") != "down" || field(t, row.After, "reason") != "wrong" || field(t, row.After, "changed") != false {
		t.Fatalf("row after = %s", row.After)
	}
	// a changed mind is the same row
	rec = hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(map[string]any{"dashboard_id": id}))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"changed":true`) {
		t.Fatalf("change = %d %s", rec.Code, rec.Body.String())
	}
	if got := mem.rows["u-assist/"+answerOne]; len(mem.rows) != 1 || got.Value != "up" || got.Reason != "" || got.Surface != "editor" || got.Model != "gpt-5.1-2026-01-01" {
		t.Fatalf("stored = %+v (%d rows)", got, len(mem.rows))
	}
	if field(t, one(t, hs.rows.take()).After, "changed") != true {
		t.Fatal("the second row does not say it changed a mark")
	}
	// Explore: no dashboard, and a grant limited to namespaces marks as it reads
	if rec := hs.do(assistLimited, http.MethodPost, "/ai-feedback", feedbackBody(map[string]any{"surface": "explore", "task": "write_query"})); rec.Code != http.StatusOK {
		t.Fatalf("explore mark = %d %s", rec.Code, rec.Body.String())
	}
}

func TestTheTransformationTasksTakeAMarkAndAnUnknownTaskDoesNot(t *testing.T) {
	hs, mem := feedbackHarnessWith(t)
	for i, task := range []string{"write_transform", "explain_transform"} {
		id := []string{"00000000-0000-4000-8000-0000000000b1", "00000000-0000-4000-8000-0000000000b2"}[i]
		if rec := hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(map[string]any{"task": task, "answer_id": id})); rec.Code != http.StatusOK {
			t.Fatalf("%s mark = %d %s", task, rec.Code, rec.Body.String())
		}
	}
	if len(mem.rows) != 2 {
		t.Fatalf("stored %d rows, want 2", len(mem.rows))
	}
	if rec := hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(map[string]any{"task": "set_transforms"})); rec.Code == http.StatusOK {
		t.Fatalf("an unknown task was taken: %s", rec.Body.String())
	}
}

func TestAMarkAsksTheHelpsGrantsAndStoresNoTextOnRefusal(t *testing.T) {
	hs, mem := feedbackHarnessWith(t)
	cases := []struct {
		name string
		who  auth.TokenPayload
		body map[string]any
		code int
		err  string
	}{
		{"no assist grant", reader, feedbackBody(nil), http.StatusForbidden, errPermission},
		{"no read grant", auth.TokenPayload{UserID: "u-a", Perms: auth.PermissionMatrix{"c1": {"ai.tool.dashboards_assist"}}}, feedbackBody(nil), http.StatusForbidden, errPermission},
		{"another cluster", assister, feedbackBody(map[string]any{"cluster": "c2"}), http.StatusForbidden, errPermission},
		{"a grant limited to no namespace", noneNS, feedbackBody(nil), http.StatusForbidden, errNamespaceLimited},
		{"a reason on a good mark", assister, feedbackBody(map[string]any{"reason": "wrong"}), http.StatusBadRequest, errInvalid},
		{"a reason off the list", assister, feedbackBody(map[string]any{"value": "down", "reason": "because I said so"}), http.StatusBadRequest, errInvalid},
		{"a surface off the list", assister, feedbackBody(map[string]any{"surface": "chat"}), http.StatusBadRequest, errInvalid},
		{"a task off the list", assister, feedbackBody(map[string]any{"task": "delete"}), http.StatusBadRequest, errInvalid},
		{"an answer id that is no UUID", assister, feedbackBody(map[string]any{"answer_id": "a-1"}), http.StatusBadRequest, errInvalid},
		{"a model that is a sentence", assister, feedbackBody(map[string]any{"model": "this answer was wrong"}), http.StatusBadRequest, errInvalid},
		{"every cluster", assister, feedbackBody(map[string]any{"cluster": "*"}), http.StatusBadRequest, errInvalid},
		{"a dashboard that is not there", assister, feedbackBody(map[string]any{"dashboard_id": "00000000-0000-4000-8000-0000000000ff"}), http.StatusNotFound, errNotFound},
	}
	for _, c := range cases {
		rec := hs.do(c.who, http.MethodPost, "/ai-feedback", c.body)
		if rec.Code != c.code {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body.String())
			continue
		}
		row := one(t, hs.rows.take())
		if row.Result != audit.ResultFailure || row.Error != c.err {
			t.Errorf("%s: row %+v", c.name, row)
		}
	}
	if len(mem.rows) != 0 {
		t.Fatalf("a refused mark was stored: %+v", mem.rows)
	}
}

func TestAMarkOnAnotherPersonsPrivateDashboardIsNotFound(t *testing.T) {
	hs, mem := feedbackHarnessWith(t)
	id := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	if rec := hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(map[string]any{"dashboard_id": id})); rec.Code != http.StatusNotFound {
		t.Fatalf("mark = %d %s", rec.Code, rec.Body.String())
	}
	if len(mem.rows) != 0 {
		t.Fatal("stored")
	}
	hs.rows.take()
}

func TestAPersonPastTheDailyMarksIsTold429(t *testing.T) {
	hs, mem := feedbackHarnessWith(t)
	mem.cap = 1
	if rec := hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(nil)); rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	hs.rows.take()
	rec := hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(map[string]any{"answer_id": "00000000-0000-4000-8000-0000000000a2"}))
	if rec.Code != http.StatusTooManyRequests || one(t, hs.rows.take()).Error != errAIFeedbackLimit {
		t.Fatalf("second = %d %s", rec.Code, rec.Body.String())
	}
}

func TestMarksAreDroppedPastTheirKeepAtMostOnceAnHour(t *testing.T) {
	hs, mem := feedbackHarnessWith(t)
	hs.api.AIFeedbackKeepDays = 7
	for i := 0; i < 3; i++ {
		hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(nil))
	}
	if len(mem.pruned) != 1 {
		t.Fatalf("pruned %d times", len(mem.pruned))
	}
	if age := time.Since(mem.pruned[0]); age < 7*24*time.Hour-time.Minute || age > 7*24*time.Hour+time.Minute {
		t.Fatalf("pruned before %v ago", age)
	}
}

func TestWithNoMarkStoreTheRouteIsNotThere(t *testing.T) {
	hs := newHarness(t)
	if rec := hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(nil)); rec.Code != http.StatusNotFound || len(hs.rows.take()) != 0 {
		t.Fatalf("= %d", rec.Code)
	}
}

func TestMarksPastTheirKeepAreDroppedOnceAtStartWhetherOrNotAMarkComes(t *testing.T) {
	hs, mem := feedbackHarnessWith(t)
	hs.api.AIFeedbackKeepDays = 30
	hs.api.PruneAIFeedbackAtStart(context.Background())
	if len(mem.pruned) != 1 {
		t.Fatalf("pruned %d times at start", len(mem.pruned))
	}
	if age := time.Since(mem.pruned[0]); age < 30*24*time.Hour-time.Minute || age > 30*24*time.Hour+time.Minute {
		t.Fatalf("pruned before %v ago", age)
	}
	// a mark right after does not prune again within the hour
	hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(nil))
	if len(mem.pruned) != 1 {
		t.Fatalf("pruned %d times", len(mem.pruned))
	}
	// no store: nothing to do and no panic
	(&API{}).PruneAIFeedbackAtStart(context.Background())
}
