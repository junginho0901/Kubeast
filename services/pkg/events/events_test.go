package events

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

// declarationFaults lists what is wrong with a set of declarations: a part declared twice, a type that is not a name, a
// type sent by a part other than its first word or by two parts, and a type read that no part sends or that its own
// part sends.
func declarationFaults(all []Declaration) []string {
	var faults []string
	parts := map[string]bool{}
	sender := map[string]string{}
	for _, d := range all {
		if parts[d.Part] {
			faults = append(faults, fmt.Sprintf("%s is declared twice", d.Part))
		}
		parts[d.Part] = true
		for _, t := range d.Publishes {
			switch {
			case !ValidType(t):
				faults = append(faults, fmt.Sprintf("%s sends %q, which is not <part>.<object>.<verb>", d.Part, t))
			case !strings.HasPrefix(t, d.Part+"."):
				faults = append(faults, fmt.Sprintf("%s sends %s, whose first word is another part", d.Part, t))
			case sender[t] != "":
				faults = append(faults, fmt.Sprintf("%s is sent by %s and %s", t, sender[t], d.Part))
			default:
				sender[t] = d.Part
			}
		}
	}
	for _, d := range all {
		for _, t := range d.Subscribes {
			switch sender[t] {
			case "":
				faults = append(faults, fmt.Sprintf("%s reads %s, which no part sends", d.Part, t))
			case d.Part:
				faults = append(faults, fmt.Sprintf("%s reads %s, which it sends itself", d.Part, t))
			}
		}
	}
	return faults
}

func TestTheDeclaredEventsHoldTogether(t *testing.T) {
	if faults := declarationFaults(Declarations()); len(faults) > 0 {
		t.Error(strings.Join(faults, "\n"))
	}
}

func TestDeclarationFaultsAreFound(t *testing.T) {
	good := []Declaration{
		{Part: "ci", Publishes: []string{"ci.image.built"}},
		{Part: "deploy", Subscribes: []string{"ci.image.built"}},
	}
	if faults := declarationFaults(good); len(faults) != 0 {
		t.Fatalf("a deploy module reading ci's image built: %v", faults)
	}
	for name, bad := range map[string][]Declaration{
		"part twice":       {{Part: "ci"}, {Part: "ci"}},
		"not a name":       {{Part: "ci", Publishes: []string{"ci.Image built"}}},
		"another's word":   {{Part: "deploy", Publishes: []string{"ci.image.built"}}},
		"two senders":      {{Part: "ci", Publishes: []string{"ci.image.built"}}, {Part: "deploy", Publishes: []string{"ci.image.built"}}},
		"no sender":        {{Part: "deploy", Subscribes: []string{"ci.image.built"}}},
		"reads its own":    {{Part: "ci", Publishes: []string{"ci.image.built"}, Subscribes: []string{"ci.image.built"}}},
		"two words only":   {{Part: "ci", Publishes: []string{"ci.built"}}},
		"capital in parts": {{Part: "ci", Publishes: []string{"ci.Image.built"}}},
	} {
		if faults := declarationFaults(bad); len(faults) == 0 {
			t.Errorf("%s: no fault found", name)
		}
	}
}

func TestAnEventIsTheJSONItSaysAndBack(t *testing.T) {
	at := time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)
	e := Event{Type: "ci.image.built", From: "ci", Cluster: "self", At: at, Data: json.RawMessage(`{"image":"registry.example/app@sha256:00"}`)}
	raw, err := json.Marshal(e)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"type":"ci.image.built","from":"ci","cluster":"self","at":"2026-11-28T12:00:00Z","data":{"image":"registry.example/app@sha256:00"}}`
	if string(raw) != want {
		t.Fatalf("got %s\nwant %s", raw, want)
	}
	var back Event
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if back.Type != e.Type || back.From != e.From || back.Cluster != e.Cluster || !back.At.Equal(at) || string(back.Data) != string(e.Data) {
		t.Fatalf("read back %+v", back)
	}
	bare, _ := json.Marshal(Event{Type: "core.cluster.changed", From: "core", At: at})
	if string(bare) != `{"type":"core.cluster.changed","from":"core","at":"2026-11-28T12:00:00Z"}` {
		t.Fatalf("an event about no cluster with no data: %s", bare)
	}
}
