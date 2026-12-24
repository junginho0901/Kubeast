package cluster

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

// DisplayMarkLabelMax is the most characters a cluster's label may have.
const DisplayMarkLabelMax = 16

// DisplayMarkColors are the colours a cluster's mark may have; the screens give each one a status colour they already use.
var DisplayMarkColors = []string{"red", "amber", "green", "gray"}

// DisplayMark is the colour and the label a cluster is shown with. A colour comes with a label: the colour alone does
// not tell a person who cannot tell the colours apart.
type DisplayMark struct {
	Color string `json:"color"`
	Label string `json:"label"`
}

// NormalizeDisplayMark checks a mark a person sent and returns it as it is stored: the label without the spaces around
// it, the keys in one order. The error is the answer to the person and does not repeat what was sent.
func NormalizeDisplayMark(raw json.RawMessage) (json.RawMessage, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var m DisplayMark
	if err := dec.Decode(&m); err != nil {
		return nil, errors.New(`display_mark: an object {"color": "red|amber|green|gray", "label": "1 to 16 characters"}`)
	}
	if _, err := dec.Token(); err == nil {
		return nil, errors.New("display_mark: one object only")
	}
	m.Label = strings.TrimSpace(m.Label)
	ok := false
	for _, c := range DisplayMarkColors {
		ok = ok || m.Color == c
	}
	if !ok {
		return nil, errors.New("display_mark.color: red, amber, green or gray")
	}
	if m.Label == "" {
		return nil, errors.New("display_mark.label: write a label too: color alone is not enough")
	}
	if n := utf8.RuneCountInString(m.Label); n > DisplayMarkLabelMax {
		return nil, errors.New("display_mark.label: at most 16 characters")
	}
	for _, r := range m.Label {
		if unicode.IsControl(r) || r == utf8.RuneError {
			return nil, errors.New("display_mark.label: no control characters")
		}
	}
	return json.Marshal(m)
}

// DisplayMarkPatch is what a PATCH says of display_mark: Set is false when the key is not in the body (the mark stays);
// a null clears it; an object replaces it.
type DisplayMarkPatch struct {
	Set   bool
	Value json.RawMessage
}

// UnmarshalJSON is called for a null too, which a pointer field would take for an absent key.
func (p *DisplayMarkPatch) UnmarshalJSON(b []byte) error {
	p.Set = true
	if bytes.Equal(bytes.TrimSpace(b), []byte("null")) {
		p.Value = nil
		return nil
	}
	p.Value = append(json.RawMessage(nil), b...)
	return nil
}
