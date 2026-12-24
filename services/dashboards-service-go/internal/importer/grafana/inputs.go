package grafana

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

const (
	// MaxInputs is how many constant inputs of a file are read; the rest stay as they are.
	MaxInputs = 50
	// MaxInputValueRunes is the longest value one input is given.
	MaxInputValueRunes = 1000
)

// Input is a constant a file shared for another Grafana asks for (an __inputs entry of type constant) and what the
// import put in its place.
type Input struct {
	Name        string `json:"name"`
	Label       string `json:"label"`
	Description string `json:"description"`
	// Value is what ${Name} was replaced with: the value sent, else the file's own default; empty when neither.
	Value string `json:"value"`
	// Empty says there was no value to put in, so ${Name} stays in the document as it is.
	Empty bool `json:"empty"`
	// Used says ${Name} appears in the dashboard.
	Used bool `json:"used"`
}

// UnknownInputError is a value sent for a name the file does not ask for.
type UnknownInputError struct{ Name string }

func (e *UnknownInputError) Error() string {
	return fmt.Sprintf("the file asks for no constant named %q", e.Name)
}

// InputTooLongError is a value past MaxInputValueRunes.
type InputTooLongError struct{ Name string }

func (e *InputTooLongError) Error() string {
	return fmt.Sprintf("the value of %q is longer than %d characters", e.Name, MaxInputValueRunes)
}

// inputHolders are the objects of a file that may hold __inputs: the dashboard itself, the "dashboard" of an API
// envelope and the "spec" of a resource.
var inputHolders = []string{"", "dashboard", "spec"}

// fillInputs puts a value in place of each ${NAME} of the file's constant inputs (type constant, at most MaxInputs):
// the value sent, else the file's default. It works on the decoded JSON and replaces inside strings only, so a value
// with a quote or a backslash cannot break the document, and a name that is not an input is left alone. The inputs it
// used are taken out of __inputs, so an export of the result does not bring the words back. A file with nothing to
// fill comes back as it was (same bytes).
func fillInputs(raw []byte, values map[string]string) ([]byte, []Input, error) {
	var root any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&root); err != nil {
		return raw, nil, nil
	}
	top, ok := root.(map[string]any)
	if !ok {
		return raw, nil, nil
	}
	var holders []map[string]any
	for _, k := range inputHolders {
		if k == "" {
			holders = append(holders, top)
		} else if m, ok := top[k].(map[string]any); ok {
			holders = append(holders, m)
		}
	}
	type found struct {
		holder map[string]any
		index  int
	}
	var infos []Input
	at := map[string]found{}
	for _, h := range holders {
		for i, it := range anyList(h["__inputs"]) {
			m, ok := it.(map[string]any)
			if !ok || m["type"] != "constant" {
				continue
			}
			name, _ := m["name"].(string)
			if _, dup := at[name]; name == "" || dup || len(infos) >= MaxInputs {
				continue
			}
			in := Input{Name: name}
			in.Label, _ = m["label"].(string)
			in.Description, _ = m["description"].(string)
			if def, ok := m["value"].(string); ok {
				in.Value = def
			}
			at[name] = found{h, i}
			infos = append(infos, in)
		}
	}
	names := make([]string, 0, len(values))
	for n := range values {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		if _, ok := at[n]; !ok {
			return nil, nil, &UnknownInputError{Name: n}
		}
		if len([]rune(values[n])) > MaxInputValueRunes {
			return nil, nil, &InputTooLongError{Name: n}
		}
	}
	if len(infos) == 0 {
		return raw, nil, nil
	}
	var pairs, all []string
	for i := range infos {
		in := &infos[i]
		if v, sent := values[in.Name]; sent {
			in.Value = v
		} else if len([]rune(in.Value)) > MaxInputValueRunes {
			in.Value = ""
		}
		_, sent := values[in.Name]
		in.Empty = in.Value == "" && !sent
		all = append(all, in.Name)
		if !in.Empty {
			pairs = append(pairs, "${"+in.Name+"}", in.Value)
		}
	}
	used := map[string]bool{}
	f := &filler{r: strings.NewReplacer(pairs...), names: all, used: used, holders: holders, sizes: map[string]int{}}
	for i := 0; i < len(pairs); i += 2 {
		f.sizes[pairs[i]] = jsonLen(pairs[i+1])
	}
	root = f.walk(root)
	if f.written > model.MaxStoredBytes {
		return nil, nil, &TooLargeError{Bytes: f.written, Max: model.MaxStoredBytes, Inputs: true}
	}
	for i := range infos {
		infos[i].Used = used[infos[i].Name]
	}
	// the inputs that were filled in leave __inputs
	for _, h := range holders {
		list := anyList(h["__inputs"])
		if list == nil {
			continue
		}
		keep := []any{}
		for _, it := range list {
			m, _ := it.(map[string]any)
			name, _ := m["name"].(string)
			if f, ok := at[name]; ok && m["type"] == "constant" && used[name] && !infoOf(infos, name).Empty && f.holder != nil {
				continue
			}
			keep = append(keep, it)
		}
		h["__inputs"] = keep
	}
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(root); err != nil {
		return raw, infos, nil
	}
	return bytes.TrimRight(out.Bytes(), "\n"), infos, nil
}

// filler replaces, in every string value (never in a map key, nor in the __inputs of a holder), each ${NAME} of r's
// pairs in one pass, so a value that holds another ${NAME} is not replaced again; used gets those of names found.
type filler struct {
	r       *strings.Replacer
	names   []string
	used    map[string]bool
	holders []map[string]any
	sizes   map[string]int // ${NAME} → its value's length as JSON
	// written is what the strings that hold a ${NAME} come to once filled, counted before each is filled: past
	// model.MaxStoredBytes no more are.
	written int
}

func (f *filler) walk(v any) any {
	switch x := v.(type) {
	case string:
		if !strings.Contains(x, "${") {
			return x
		}
		size, found := len(x), false
		for _, n := range f.names {
			ref := "${" + n + "}"
			c := strings.Count(x, ref)
			if c == 0 {
				continue
			}
			f.used[n] = true
			if s, filled := f.sizes[ref]; filled {
				size, found = size+c*(s-len(ref)), true
			}
		}
		if !found {
			return x
		}
		if f.written += size; f.written > model.MaxStoredBytes {
			return x
		}
		return f.r.Replace(x)
	case []any:
		for i := range x {
			x[i] = f.walk(x[i])
		}
		return x
	case map[string]any:
		held := false
		for _, h := range f.holders {
			if sameMap(h, x) {
				held = true
			}
		}
		for k, e := range x {
			if held && k == "__inputs" {
				continue
			}
			x[k] = f.walk(e)
		}
		return x
	}
	return v
}

// jsonLen is the length of s inside its quotes as JSON writes it here.
func jsonLen(s string) int {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return b.Len() - 3 // the quotes and the newline
}

// sameMap says a and b are the one map.
func sameMap(a, b map[string]any) bool { return fmt.Sprintf("%p", a) == fmt.Sprintf("%p", b) }

func infoOf(infos []Input, name string) Input {
	for _, in := range infos {
		if in.Name == name {
			return in
		}
	}
	return Input{}
}
