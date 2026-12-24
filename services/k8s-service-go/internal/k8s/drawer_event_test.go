package k8s

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
)

// An event names the part of the object it is about; a drawer's diagnosis puts a probe failure on that container.
func TestDrawerEventSaysWhichContainerItIsAbout(t *testing.T) {
	e := &corev1.Event{Reason: "Unhealthy", InvolvedObject: corev1.ObjectReference{FieldPath: "spec.containers{istio-proxy}"}}
	if got := formatDrawerEvent(e)["field_path"]; got != "spec.containers{istio-proxy}" {
		t.Fatalf("field_path = %v", got)
	}
	if _, has := formatDrawerEvent(&corev1.Event{Reason: "Unhealthy"})["field_path"]; has {
		t.Fatal("an event that names no part carries no field_path")
	}
}

// The fields the drawer's diagnosis reads of an event (`diagnose.ts`) are the fields the server gives: the browser test
// fixtures and the e2e stand-ins are written by hand, so this is what holds them to the server.
func TestDrawerEventGivesTheFieldsTheDiagnosisReads(t *testing.T) {
	e := &corev1.Event{Type: "Warning", Reason: "Unhealthy", Message: "m", InvolvedObject: corev1.ObjectReference{FieldPath: "spec.containers{app}"}}
	got := formatDrawerEvent(e)
	for _, key := range []string{"type", "reason", "message", "count", "first_timestamp", "last_timestamp", "source", "field_path"} {
		if _, ok := got[key]; !ok {
			t.Errorf("event field %q is missing", key)
		}
	}
	if len(got) != 8 {
		t.Errorf("event fields = %v: a new field belongs in the diagnosis fixtures too", got)
	}
}
