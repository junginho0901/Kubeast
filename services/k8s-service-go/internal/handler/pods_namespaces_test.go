package handler

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestPodNamespaceList(t *testing.T) {
	got, msg := podNamespaceList(" b, a ,b,,c")
	if msg != "" || !reflect.DeepEqual(got, []string{"a", "b", "c"}) {
		t.Fatalf("sorted, trimmed, no repeat: %v %q", got, msg)
	}
	if _, msg := podNamespaceList("a,Bad_Name"); !strings.Contains(msg, "not a namespace name") {
		t.Fatalf("a name that is not a namespace: %q", msg)
	}
	var many []string
	for i := 0; i < 21; i++ {
		many = append(many, fmt.Sprintf("ns-%d", i))
	}
	if _, msg := podNamespaceList(strings.Join(many, ",")); !strings.Contains(msg, "at most 20") {
		t.Fatalf("21 namespaces: %q", msg)
	}
	if got, msg := podNamespaceList(strings.Join(many[:20], ",")); msg != "" || len(got) != 20 {
		t.Fatalf("20 namespaces: %v %q", got, msg)
	}
	if _, msg := podNamespaceList(" , "); msg == "" {
		t.Fatal("no name at all is refused")
	}
}
