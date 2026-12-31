package model

import (
	"encoding/json"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// MaxStoredBytes is the most a dashboard may hold as JSON when it is stored, its metadata, spec and source together:
// 4 MiB. A body is at most 1 MiB, but an import writes its source beside what it made of it, and a library panel or a
// schema v2 element once for each panel that places it, so what a body stores is not bounded by the body. The API
// writes its answers without HTML escapes, as this measures (internal/api writeJSON), so the read of a dashboard at 4
// MiB, or of a version of it, answers about 4 MiB and holds a few times that in memory, about 13 MiB of the service
// pod's 256 MiB. An export holds more, about 30 MiB, whether the text is plain or holds < > or &, which the Grafana
// writer also writes as one byte each. A dashboard of 30 000 panels would store about 3.9 MB.
const MaxStoredBytes = 4 << 20

// MaxSpecBytes is the most a dashboard's document may take as JSON where a person or the AI writes it, a create, an
// update and the document a JSON Patch makes: what a save may send (a body of limits.DefaultMaxBody) less room for the
// save's other members, its visibility and a message of 255 characters, so the editor can send back whatever one of
// them made. An import stores at most this too, and a restore stores again what a version holds, up to MaxStoredBytes.
const MaxSpecBytes = limits.DefaultMaxBody - 2<<10

// SpecSize is the length of d as JSON as a save sends it, its id and version included, measured as StoredSize is.
func SpecSize(d *Dashboard) (int, error) {
	// a version past the first counts as one digit, so a dashboard at the cap can still be saved at its tenth version
	c := *d
	c.Metadata.Version = min(c.Metadata.Version, 1)
	return jsonSize(&c)
}

// StoredSize is the length of d as JSON as a version of it is stored: without its id and version, which the store
// keeps apart, and without the HTML escapes (six bytes for a <) that the database does not keep.
func StoredSize(d *Dashboard) (int, error) {
	c := *d
	c.Metadata.ID, c.Metadata.Version = "", 0
	return jsonSize(&c)
}

// jsonSize is v's length as JSON without HTML escapes, as a browser's JSON.stringify writes it, a number with an
// exponent counted as it is written out (the database keeps it so): the one measure of both caps.
func jsonSize(v any) (int, error) {
	n := 0
	err := Encoded(v, func(data []byte) { n += len(data) + writtenOut(data) })
	if err != nil {
		return 0, err
	}
	return n - 1, nil // Encode ends the value with a line break
}

type readOnce func(data []byte)

func (f readOnce) Write(data []byte) (int, error) {
	f(data)
	return len(data), nil
}

// Encoded hands fn v as JSON without HTML escapes, to be read and not kept: no copy of it is made. An Encoder writes a
// value in one call.
func Encoded(v any, fn func(data []byte)) error {
	enc := json.NewEncoder(readOnce(fn))
	enc.SetEscapeHTML(false)
	return enc.Encode(v)
}

// ExpandedSize is v's length as JSON, measured as StoredSize measures a dashboard.
func ExpandedSize(v any) (int, error) {
	return jsonSize(v)
}
