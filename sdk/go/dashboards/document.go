package dashboards

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
)

// Metadata is the part of a document the client reads.
type Metadata struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Version int    `json:"version"`
}

// MetadataOf reads metadata.id, metadata.name and metadata.version of a document.
func MetadataOf(doc []byte) (Metadata, error) {
	var d struct {
		Metadata Metadata `json:"metadata"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return Metadata{}, fmt.Errorf("is not a dashboard document: %w", err)
	}
	return d.Metadata, nil
}

// compactDocument checks the document's size and nesting and returns it on one line, with every key, its order and
// every number as written.
func compactDocument(doc []byte) ([]byte, error) {
	var buf bytes.Buffer
	if err := json.Compact(&buf, doc); err != nil {
		return nil, fmt.Errorf("is not JSON: %w", err)
	}
	if buf.Len() > MaxDocumentBytes {
		return nil, errors.New("is larger than 1 MiB")
	}
	if d := JSONDepth(buf.Bytes()); d > MaxJSONDepth {
		return nil, fmt.Errorf("nests JSON %d levels deep, the service takes %d", d, MaxJSONDepth)
	}
	if b := bytes.TrimSpace(buf.Bytes()); len(b) == 0 || b[0] != '{' {
		return nil, errors.New("is not a dashboard document: the text is not a JSON object")
	}
	return buf.Bytes(), nil
}

// JSONDepth is how many objects and arrays of the JSON text b are open inside one another at the most; b is valid JSON.
func JSONDepth(b []byte) int {
	depth, deepest := 0, 0
	inString, escaped := false, false
	for _, c := range b {
		switch {
		case inString:
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
		case c == '"':
			inString = true
		case c == '{' || c == '[':
			depth++
			if depth > deepest {
				deepest = depth
			}
		case c == '}' || c == ']':
			depth--
		}
	}
	return deepest
}

// FileForm is a document as it is kept in a file (and in Git): indented by two spaces and ended by a newline. Keys,
// their order and numbers are those of doc, so FileForm and the compaction a save sends are the same document.
func FileForm(doc []byte) ([]byte, error) {
	var buf bytes.Buffer
	if err := json.Indent(&buf, doc, "", "  "); err != nil {
		return nil, fmt.Errorf("is not JSON: %w", err)
	}
	buf.WriteByte('\n')
	return buf.Bytes(), nil
}

var slug = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// FileName is the name a pulled document is kept under: its name, then ".dashboard.json" (the pattern the editor
// settings in schema/README.md match). A document with no usable name is kept under its id.
func FileName(m Metadata) string {
	switch {
	case slug.MatchString(m.Name):
		return m.Name + ".dashboard.json"
	case slug.MatchString(m.ID):
		return m.ID + ".dashboard.json"
	}
	return "dashboard.dashboard.json"
}
