package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// writeJSON answers v as JSON without HTML escapes: < > & stay one byte each, as model.StoredSize measures a stored
// dashboard, so an answer holding one is about its stored size and not up to six times it (json.Marshal, which
// response.JSON writes with, gives each as <, > or &). The answer is application/json; the gateway
// adds nosniff. A value JSON cannot hold is logged and answered 500, as response.JSON does.
func writeJSON(w http.ResponseWriter, status int, v any) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		slog.Error("response not encodable", "type", fmt.Sprintf("%T", v), "status", status, "err", err)
		response.Error(w, http.StatusInternalServerError, "internal server error")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(b.Bytes()) // Encode ends the value with a line break, as response.JSON's answers end
}

// writeError answers detail as response.Error does, {"detail": …}, through writeJSON.
func writeError(w http.ResponseWriter, status int, detail string) {
	writeJSON(w, status, map[string]string{"detail": detail})
}

// unescapedHTML gives b, a JSON text, with the escapes <, > and & inside its strings written as the
// characters < > &, in place (b is changed; the text only shrinks). An exporter's Grafana JSON is written by
// json.MarshalIndent, which escapes them, and an answer copies a json.RawMessage as it is. Every other escape and byte
// stays: a backslash always opens an escape inside a JSON string, so an escaped backslash before u003c is kept whole.
func unescapedHTML(b []byte) []byte {
	w, inString := 0, false
	for r := 0; r < len(b); {
		c := b[r]
		switch {
		case !inString:
			inString = c == '"'
		case c == '"':
			inString = false
		case c == '\\' && r+1 < len(b):
			if r+5 < len(b) && b[r+1] == 'u' && b[r+2] == '0' && b[r+3] == '0' {
				if ch, ok := htmlCharacter(b[r+4], b[r+5]); ok {
					b[w] = ch
					w, r = w+1, r+6
					continue
				}
			}
			b[w], b[w+1] = b[r], b[r+1]
			w, r = w+2, r+2
			continue
		}
		b[w] = c
		w, r = w+1, r+1
	}
	return b[:w]
}

// htmlCharacter is the character of the escape \u00XY that encoding/json writes for < > &.
func htmlCharacter(x, y byte) (byte, bool) {
	switch {
	case x == '3' && (y == 'c' || y == 'C'):
		return '<', true
	case x == '3' && (y == 'e' || y == 'E'):
		return '>', true
	case x == '2' && y == '6':
		return '&', true
	}
	return 0, false
}
