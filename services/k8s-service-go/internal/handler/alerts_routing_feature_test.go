package handler

import "testing"

// The features entry names routing only with AI_ALERT_ROUTING, and then says whether the store serves its status.
func TestAlertStoreFeature_RoutingOnlyWithItsSwitch(t *testing.T) {
	h, _ := newAlertFixture(t)
	t.Setenv("AI_ALERT_ROUTING", "false")
	if _, has := h.alertStoreFeature()["routing"]; has {
		t.Fatal("with the switch off the entry is as it was")
	}
	t.Setenv("AI_ALERT_ROUTING", "true")
	// the fixture's store answers 404 for its status
	if got := h.alertStoreFeature()["routing"]; got != false {
		t.Fatalf("a store that does not serve its status: routing = %v", got)
	}
	if got := (&Handler{}).alertStoreFeature(); got["enabled"] != false {
		t.Fatalf("no store: %v", got)
	}
}
