// Package events is the place of the core's channel of events between modules (docs/core-and-modules.md, rule 3): a
// part says what happened in it as an event and a module that cares reads it, so no module calls another's server.
//
// Nothing sends or reads an event yet. How events travel is chosen with the first one, the ci module's "image built"
// that the deploy module reads; until then this package holds what an event is and which part sends and reads which.
package events

import (
	"encoding/json"
	"regexp"
	"time"
)

// Event is one event, JSON {"type":"<part>.<object>.<verb>","from":"<part>","cluster":"<id>","at":"<RFC 3339>","data":{…}}.
type Event struct {
	// Type names what happened; its first word is the part that sends it.
	Type string `json:"type"`
	// From is the part that sent it: core, or a module's name.
	From string `json:"from"`
	// Cluster is the registered cluster it is about, if any.
	Cluster string    `json:"cluster,omitempty"`
	At      time.Time `json:"at"`
	// Data is the event's own fields, which its type's declaration describes; never a credential.
	Data json.RawMessage `json:"data,omitempty"`
}

// Declaration is the events one part sends and the events it reads.
type Declaration struct {
	Part       string
	Publishes  []string
	Subscribes []string
}

// declarations are the functions that declare the parts' events: the core's and each module's. None sends or reads one
// yet; a module adds its own.
var declarations []func() Declaration

// Declarations is what every part declares, in the order of declarations.
func Declarations() []Declaration {
	out := make([]Declaration, 0, len(declarations))
	for _, declared := range declarations {
		out = append(out, declared())
	}
	return out
}

var typeName = regexp.MustCompile(`^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){2,}$`)

// ValidType says whether t is an event type's name: lowercase words joined by dots, at least <part>.<object>.<verb>,
// as the audit actions are named.
func ValidType(t string) bool { return typeName.MatchString(t) }
