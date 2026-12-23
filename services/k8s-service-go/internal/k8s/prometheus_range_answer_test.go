package k8s

import "testing"

// A range answer says the store's samples only for the caller the store was read for; an answer from the cache or from
// another caller's read says 0 (the store read nothing for it), and one with no count in it says it is unknown.
func TestARangeAnswerSaysTheStoresSamplesOnlyWhenTheStoreWasReadForTheCaller(t *testing.T) {
	raw := []map[string]interface{}{
		{"metric": map[string]interface{}{"pod": "a"}, "values": []interface{}{[]interface{}{float64(1), "2"}}},
		{promStatsRow: int64(5)},
	}
	if results, samples := rangeAnswerOf(raw, true); len(results) != 1 || samples != 5 {
		t.Fatalf("a read the store made: %d series, samples %d, want 1 series and 5", len(results), samples)
	}
	if results, samples := rangeAnswerOf(raw, false); len(results) != 1 || samples != 0 {
		t.Fatalf("an answer not read for the caller: %d series, samples %d, want 1 series and 0", len(results), samples)
	}
	if _, samples := rangeAnswerOf(raw[:1], true); samples != SamplesUnknown {
		t.Fatalf("an answer with no count: samples %d, want unknown", samples)
	}
	if _, samples := rangeAnswerOf(raw[:1], false); samples != SamplesUnknown {
		t.Fatalf("an answer with no count, not read for the caller: samples %d, want unknown", samples)
	}
}
