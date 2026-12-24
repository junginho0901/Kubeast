package k8s

import "testing"

func TestPodLogOptions(t *testing.T) {
	o := podLogOptions("app", 40, true)
	if !o.Previous || o.Container != "app" || o.TailLines == nil || *o.TailLines != 40 {
		t.Fatalf("previous read: %+v", o)
	}
	o = podLogOptions("", 0, false)
	if o.Previous || o.Container != "" || o.TailLines != nil {
		t.Fatalf("plain read: %+v", o)
	}
}
