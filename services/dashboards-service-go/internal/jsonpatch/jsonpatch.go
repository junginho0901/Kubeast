// Package jsonpatch applies a JSON Patch (RFC 6902) to a JSON document: add, remove, replace, move, copy and test, each
// naming its place with a JSON Pointer (RFC 6901). Numbers keep the text they were written with, and the operations
// apply in order to a copy of the document: when one fails, the answer is an error and the document is not changed.
package jsonpatch

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"strings"
	"unicode/utf8"
)

// MaxOperations is the most operations one patch may hold. A change names a few panels, variables or layout items at
// a time, and one operation may walk or copy a value as large as the document, so this bounds a patch's work to that
// many walks of a document.
const MaxOperations = 100

// Operation is one operation of a patch, as RFC 6902 §4 writes it.
type Operation struct {
	Op   string `json:"op"`
	Path string `json:"path"`
	From string `json:"from,omitempty"`
	// Value is the JSON of the value; nil when the operation has none (null is the four bytes "null").
	Value json.RawMessage `json:"value,omitempty"`
}

// Error is a patch that cannot be applied: the operation's index and why.
type Error struct {
	Index  int
	Reason string
}

func (e *Error) Error() string {
	return fmt.Sprintf("operation %d: %s", e.Index, e.Reason)
}

// Apply gives doc with ops applied in order, with no bound on the document's size. doc is not changed.
func Apply(doc []byte, ops []Operation) ([]byte, error) {
	return ApplyWithin(doc, ops, 0)
}

// ApplyWithin is Apply with the document kept to maxBytes as JSON (as Apply writes it) after each operation, when
// maxBytes is above 0: an operation that would make it larger is refused before it changes anything, a copy before it
// copies, so a patch never holds more than maxBytes of document whatever its operations double.
func ApplyWithin(doc []byte, ops []Operation, maxBytes int) ([]byte, error) {
	return ApplyBounded(doc, ops, maxBytes, 0)
}

// ValuesError is a patch whose operation would leave the document with more than Max values.
type ValuesError struct {
	Index int
	Max   int
}

func (e *ValuesError) Error() string {
	return fmt.Sprintf("operation %d: it would make the document hold more than %d JSON values", e.Index, e.Max)
}

// ApplyBounded is ApplyWithin with the document's values kept to maxValues too, when maxValues is above 0: a small
// value costs much more decoded than its bytes say. A value counts for its openings and commas as JSON; a copy is
// refused before it copies.
func ApplyBounded(doc []byte, ops []Operation, maxBytes, maxValues int) ([]byte, error) {
	if len(ops) > MaxOperations {
		return nil, &Error{Index: MaxOperations, Reason: fmt.Sprintf("a patch holds at most %d operations", MaxOperations)}
	}
	root, err := decode(doc)
	if err != nil {
		return nil, fmt.Errorf("the document is not JSON: %w", err)
	}
	p := &patcher{root: root, max: maxBytes, maxValues: maxValues}
	if maxBytes > 0 {
		p.size = size(root)
	}
	if maxValues > 0 {
		p.values = values(root)
	}
	for i, op := range ops {
		err := p.apply(op)
		// an operation walks the document at most once more for this, as a copy of it does
		if err == nil && maxValues > 0 && op.Op != "test" {
			if p.values = values(p.root); p.values > maxValues {
				err = &ValuesError{Max: maxValues}
			}
		}
		var many *ValuesError
		if errors.As(err, &many) {
			many.Index = i
			return nil, many
		}
		if err != nil {
			return nil, &Error{Index: i, Reason: err.Error()}
		}
	}
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(p.root); err != nil {
		return nil, err
	}
	return bytes.TrimRight(out.Bytes(), "\n"), nil
}

func decode(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	if dec.More() {
		return nil, errors.New("more than one JSON value")
	}
	return v, nil
}

// patcher applies operations to root in turn. With max above 0 it keeps size, root's length as JSON, and refuses a
// change that would take it past max before making it.
type patcher struct {
	root      any
	size      int
	max       int
	values    int
	maxValues int
}

// values is how many values v holds, counted as its JSON's openings and commas.
func values(v any) int {
	switch n := v.(type) {
	case map[string]any:
		c := max(len(n), 1)
		for _, e := range n {
			c += values(e)
		}
		return c
	case []any:
		c := max(len(n), 1)
		for _, e := range n {
			c += values(e)
		}
		return c
	}
	return 0
}

// grow books a change of delta bytes, or refuses one that would take the document past max.
func (p *patcher) grow(delta int) error {
	if p.max <= 0 {
		return nil
	}
	if delta > 0 && p.size+delta > p.max {
		return fmt.Errorf("it would make the document %d bytes as JSON, past the %d it may take", p.size+delta, p.max)
	}
	p.size += delta
	return nil
}

// set takes root and err of a change: root when err is nil.
func (p *patcher) set(root any, err error) error {
	if err != nil {
		return err
	}
	p.root = root
	return nil
}

func (p *patcher) apply(op Operation) error {
	path, err := pointer(op.Path, "path")
	if err != nil {
		return err
	}
	bounded := p.max > 0
	switch op.Op {
	case "add", "replace", "test":
		if op.Value == nil {
			return fmt.Errorf("%s needs a value", op.Op)
		}
		value, err := decode(op.Value)
		if err != nil {
			return fmt.Errorf("its value is not JSON: %v", err)
		}
		switch op.Op {
		case "add", "replace":
			if bounded {
				if err := p.grow(growth(p.root, path, size(value), op.Op == "replace")); err != nil {
					return err
				}
			}
			if op.Op == "add" {
				return p.set(add(p.root, path, value))
			}
			return p.set(replace(p.root, path, value))
		default:
			got, err := get(p.root, path)
			if err != nil {
				return err
			}
			if !equal(got, value) {
				return fmt.Errorf("test failed: the value at %q is not the one given", op.Path)
			}
			return nil
		}
	case "remove":
		if bounded {
			p.size -= removal(p.root, path, true)
		}
		return p.set(remove(p.root, path))
	case "move", "copy":
		from, err := pointer(op.From, "from")
		if err != nil {
			return err
		}
		value, err := get(p.root, from)
		if err != nil {
			return err
		}
		if op.Op == "copy" {
			// Sized before it is copied: a copy whose path is inside its value doubles it.
			if p.maxValues > 0 && p.values+values(value)+1-values(replaced(p.root, path)) > p.maxValues {
				return &ValuesError{Max: p.maxValues}
			}
			if bounded {
				if err := p.grow(growth(p.root, path, size(value), false)); err != nil {
					return err
				}
			}
			return p.set(add(p.root, path, clone(value)))
		}
		if len(path) > len(from) && isPrefix(from, path) {
			return fmt.Errorf("move cannot put %q inside itself", op.From)
		}
		// The value moves whole, so only its place's framing and what it takes the place of change the size.
		if bounded {
			p.size -= removal(p.root, from, false)
		}
		if err := p.set(remove(p.root, from)); err != nil {
			return err
		}
		if bounded {
			if err := p.grow(growth(p.root, path, 0, false)); err != nil {
				return err
			}
		}
		return p.set(add(p.root, path, value))
	case "":
		return errors.New("op is required: add, remove, replace, move, copy or test")
	default:
		return fmt.Errorf("op %q is none of add, remove, replace, move, copy and test", op.Op)
	}
}

// replaced is the value a value put at tokens takes the place of: the document, or an object's member there is; nil
// when it goes beside the others.
func replaced(root any, tokens []string) any {
	if len(tokens) == 0 {
		return root
	}
	parent, err := get(root, tokens[:len(tokens)-1])
	if err != nil {
		return nil
	}
	n, _ := parent.(map[string]any)
	return n[tokens[len(tokens)-1]]
}

// growth is how many bytes the document's JSON gains when a value of vsize bytes goes to tokens: in place of what is
// there for a replace, or for an add of an object member that exists, else beside the others. 0 when tokens name no
// such place, which the operation then refuses.
func growth(root any, tokens []string, vsize int, replacing bool) int {
	if len(tokens) == 0 {
		return vsize - size(root)
	}
	parent, err := get(root, tokens[:len(tokens)-1])
	if err != nil {
		return 0
	}
	last := tokens[len(tokens)-1]
	switch n := parent.(type) {
	case map[string]any:
		if old, ok := n[last]; ok {
			return vsize - size(old)
		}
		if replacing {
			return 0
		}
		return quotedLen(last) + 1 + vsize + comma(len(n))
	case []any:
		if !replacing {
			return vsize + comma(len(n))
		}
		i, err := index(last, len(n)-1)
		if err != nil {
			return 0
		}
		return vsize - size(n[i])
	}
	return 0
}

// removal is how many bytes the document's JSON loses when the member at tokens goes: its place's framing, and its
// value's when withValue.
func removal(root any, tokens []string, withValue bool) int {
	if len(tokens) == 0 {
		return 0
	}
	parent, err := get(root, tokens[:len(tokens)-1])
	if err != nil {
		return 0
	}
	last := tokens[len(tokens)-1]
	var old any
	framing := 0
	switch n := parent.(type) {
	case map[string]any:
		v, ok := n[last]
		if !ok {
			return 0
		}
		old, framing = v, quotedLen(last)+1+comma(len(n)-1)
	case []any:
		i, err := index(last, len(n)-1)
		if err != nil {
			return 0
		}
		old, framing = n[i], comma(len(n)-1)
	default:
		return 0
	}
	if withValue {
		return framing + size(old)
	}
	return framing
}

// comma is the comma a member or an element takes beside others.
func comma(others int) int {
	if others > 0 {
		return 1
	}
	return 0
}

// size is v's length as JSON as Apply writes it (encoding/json, HTML characters as they are).
func size(v any) int {
	switch n := v.(type) {
	case nil:
		return 4
	case bool:
		if n {
			return 4
		}
		return 5
	case json.Number:
		return len(n)
	case string:
		return quotedLen(n)
	case map[string]any:
		s := 2
		for k, e := range n {
			s += quotedLen(k) + 1 + size(e)
		}
		if len(n) > 1 {
			s += len(n) - 1
		}
		return s
	case []any:
		s := 2
		for _, e := range n {
			s += size(e)
		}
		if len(n) > 1 {
			s += len(n) - 1
		}
		return s
	default:
		return 0
	}
}

// quotedLen is s's length as a JSON string: its quotes and its escapes.
func quotedLen(s string) int {
	n := 2
	for _, r := range s {
		switch {
		case r == '"' || r == '\\' || r == '\n' || r == '\r' || r == '\t' || r == '\b' || r == '\f':
			n += 2
		case r < 0x20 || r == ' ' || r == ' ' || r == utf8.RuneError:
			n += 6
		default:
			n += utf8.RuneLen(r)
		}
	}
	return n
}

// pointer reads a JSON Pointer into its reference tokens: "" is the whole document.
func pointer(p, field string) ([]string, error) {
	if p == "" {
		return nil, nil
	}
	if !strings.HasPrefix(p, "/") {
		return nil, fmt.Errorf("%s %q is not a JSON Pointer: it starts with /", field, p)
	}
	tokens := strings.Split(p[1:], "/")
	for i, t := range tokens {
		if strings.Contains(strings.ReplaceAll(strings.ReplaceAll(t, "~0", ""), "~1", ""), "~") {
			return nil, fmt.Errorf("%s %q has a ~ that is not ~0 or ~1", field, p)
		}
		tokens[i] = strings.ReplaceAll(strings.ReplaceAll(t, "~1", "/"), "~0", "~")
	}
	return tokens, nil
}

func isPrefix(prefix, tokens []string) bool {
	for i := range prefix {
		if tokens[i] != prefix[i] {
			return false
		}
	}
	return true
}

// index reads an array index: digits without a leading zero, at most max.
func index(token string, max int) (int, error) {
	if token == "" || (len(token) > 1 && token[0] == '0') || strings.TrimLeft(token, "0123456789") != "" {
		return 0, fmt.Errorf("%q is not an array index", token)
	}
	i, err := strconv.Atoi(token)
	if err != nil || i > max {
		return 0, fmt.Errorf("index %s is past the array's end", token)
	}
	return i, nil
}

func describe(tokens []string) string {
	if len(tokens) == 0 {
		return `""`
	}
	escaped := make([]string, len(tokens))
	for i, t := range tokens {
		escaped[i] = strings.ReplaceAll(strings.ReplaceAll(t, "~", "~0"), "/", "~1")
	}
	return strconv.Quote("/" + strings.Join(escaped, "/"))
}

func get(node any, tokens []string) (any, error) {
	for depth, t := range tokens {
		switch n := node.(type) {
		case map[string]any:
			v, ok := n[t]
			if !ok {
				return nil, fmt.Errorf("nothing is at %s", describe(tokens[:depth+1]))
			}
			node = v
		case []any:
			i, err := index(t, len(n)-1)
			if err != nil {
				return nil, fmt.Errorf("%s: %v", describe(tokens[:depth+1]), err)
			}
			node = n[i]
		default:
			return nil, fmt.Errorf("%s is not inside an object or an array", describe(tokens[:depth+1]))
		}
	}
	return node, nil
}

// within changes the container that holds the member tokens names (f gets it and the last token, and gives it back
// changed), and gives node with that container in its place.
func within(node any, tokens []string, depth int, f func(container any, last string) (any, error)) (any, error) {
	if depth == len(tokens)-1 {
		return f(node, tokens[depth])
	}
	t := tokens[depth]
	switch n := node.(type) {
	case map[string]any:
		child, ok := n[t]
		if !ok {
			return nil, fmt.Errorf("nothing is at %s", describe(tokens[:depth+1]))
		}
		v, err := within(child, tokens, depth+1, f)
		if err != nil {
			return nil, err
		}
		n[t] = v
		return n, nil
	case []any:
		i, err := index(t, len(n)-1)
		if err != nil {
			return nil, fmt.Errorf("%s: %v", describe(tokens[:depth+1]), err)
		}
		v, err := within(n[i], tokens, depth+1, f)
		if err != nil {
			return nil, err
		}
		n[i] = v
		return n, nil
	default:
		return nil, fmt.Errorf("%s is not inside an object or an array", describe(tokens[:depth+1]))
	}
}

func add(root any, tokens []string, value any) (any, error) {
	if len(tokens) == 0 {
		return value, nil
	}
	return within(root, tokens, 0, func(c any, last string) (any, error) {
		switch n := c.(type) {
		case map[string]any:
			n[last] = value
			return n, nil
		case []any:
			if last == "-" {
				return append(n, value), nil
			}
			i, err := index(last, len(n))
			if err != nil {
				return nil, fmt.Errorf("%s: %v", describe(tokens), err)
			}
			out := make([]any, 0, len(n)+1)
			out = append(append(append(out, n[:i]...), value), n[i:]...)
			return out, nil
		default:
			return nil, fmt.Errorf("%s is not inside an object or an array", describe(tokens))
		}
	})
}

func remove(root any, tokens []string) (any, error) {
	if len(tokens) == 0 {
		return nil, errors.New("the whole document cannot be removed")
	}
	return within(root, tokens, 0, func(c any, last string) (any, error) {
		switch n := c.(type) {
		case map[string]any:
			if _, ok := n[last]; !ok {
				return nil, fmt.Errorf("nothing is at %s", describe(tokens))
			}
			delete(n, last)
			return n, nil
		case []any:
			i, err := index(last, len(n)-1)
			if err != nil {
				return nil, fmt.Errorf("%s: %v", describe(tokens), err)
			}
			out := make([]any, 0, len(n)-1)
			return append(append(out, n[:i]...), n[i+1:]...), nil
		default:
			return nil, fmt.Errorf("%s is not inside an object or an array", describe(tokens))
		}
	})
}

func replace(root any, tokens []string, value any) (any, error) {
	if len(tokens) == 0 {
		return value, nil
	}
	return within(root, tokens, 0, func(c any, last string) (any, error) {
		switch n := c.(type) {
		case map[string]any:
			if _, ok := n[last]; !ok {
				return nil, fmt.Errorf("nothing is at %s", describe(tokens))
			}
			n[last] = value
			return n, nil
		case []any:
			i, err := index(last, len(n)-1)
			if err != nil {
				return nil, fmt.Errorf("%s: %v", describe(tokens), err)
			}
			n[i] = value
			return n, nil
		default:
			return nil, fmt.Errorf("%s is not inside an object or an array", describe(tokens))
		}
	})
}

func clone(v any) any {
	switch n := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(n))
		for k, e := range n {
			out[k] = clone(e)
		}
		return out
	case []any:
		out := make([]any, len(n))
		for i, e := range n {
			out[i] = clone(e)
		}
		return out
	default:
		return v
	}
}

// equal is RFC 6902 §4.6: numbers by value, strings by their characters, objects by their members in any order.
func equal(a, b any) bool {
	switch x := a.(type) {
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for k, v := range x {
			w, ok := y[k]
			if !ok || !equal(v, w) {
				return false
			}
		}
		return true
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for i := range x {
			if !equal(x[i], y[i]) {
				return false
			}
		}
		return true
	case json.Number:
		y, ok := b.(json.Number)
		if !ok {
			return false
		}
		p, okp := new(big.Float).SetString(string(x))
		q, okq := new(big.Float).SetString(string(y))
		return okp && okq && p.Cmp(q) == 0
	default:
		return a == b
	}
}
