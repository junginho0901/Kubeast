package grafana

import (
	"bytes"
	"encoding/json"
)

// marshalPlain is json.Marshal without the HTML escapes: < > & stay one byte each, not the six bytes of a Unicode
// escape. The JSON means the same. A dashboard full of < written through json.Marshal or json.MarshalIndent held
// about six times its size, and every json.RawMessage built by mustJSON carried the same six bytes into the export.
func marshalPlain(v any) ([]byte, error) {
	return encodePlain(v, "")
}

// marshalIndentPlain is json.MarshalIndent(v, "", "  ") without the HTML escapes.
func marshalIndentPlain(v any) ([]byte, error) {
	return encodePlain(v, "  ")
}

func encodePlain(v any, indent string) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if indent != "" {
		enc.SetIndent("", indent)
	}
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(b.Bytes(), []byte("\n")), nil // Encode ends the value with a line break, Marshal does not
}
