package grafana

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

// A file shared for another Grafana carries its constants as ${VAR_…} with the value in __inputs; importing it must
// leave none of those words in the dashboard.
func TestSharedFileImportLeavesNoVarPlaceholder(t *testing.T) {
	d, _, err := Import([]byte(shareCase))
	if err != nil {
		t.Fatal(err)
	}
	out, _, err := ExportShared(d)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "${VAR_ENV}") {
		t.Fatalf("the shared file should carry the placeholder: %s", out)
	}
	back, rep, err := Import(out)
	if err != nil {
		t.Fatal(err)
	}
	doc, _ := json.Marshal(back.Spec)
	if strings.Contains(string(doc), "VAR_ENV") {
		t.Fatalf("the document still holds a placeholder: %s", doc)
	}
	if raw := string(back.Source.Raw); strings.Contains(raw, "${VAR_ENV}") {
		t.Fatalf("source raw still holds the placeholder: %s", raw)
	}
	if rep == nil {
		t.Fatal("no report")
	}
}

const inputsFile = `{"title":"T","schemaVersion":39,
 "__inputs":[{"name":"VAR_ENV","type":"constant","label":"Environment","description":"which one","value":"prod"},
             {"name":"VAR_NONE","type":"constant","label":"No default","value":""},
             {"name":"DS_X","type":"datasource","label":"X","pluginId":"prometheus"}],
 "templating":{"list":[{"name":"env","type":"constant","query":"${VAR_ENV}"},{"name":"n","type":"constant","query":"${VAR_NONE}"}]},
 "panels":[{"id":1,"type":"stat","title":"${VAR_ENV} and ${NOT_AN_INPUT}","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up{env=\"${VAR_ENV}\"}"}]}]}`

func importedText(t *testing.T, raw string, values map[string]string) (string, *Report) {
	t.Helper()
	d, rep, err := ImportWith(t.Context(), []byte(raw), values)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(d)
	return string(b), rep
}

func TestInputsDefaultAndSentValue(t *testing.T) {
	doc, rep := importedText(t, inputsFile, nil)
	if !strings.Contains(doc, `"query":"prod"`) || !strings.Contains(doc, `up{env=\"prod\"}`) || strings.Contains(doc, "${VAR_ENV}") {
		t.Fatalf("the default did not fill in: %s", doc)
	}
	if !strings.Contains(doc, "${NOT_AN_INPUT}") {
		t.Fatalf("a name that is not an input was changed: %s", doc)
	}
	if len(rep.Inputs) != 2 || rep.Inputs[0].Value != "prod" || !rep.Inputs[0].Used || rep.Inputs[0].Empty || !rep.Inputs[1].Empty {
		t.Fatalf("inputs: %+v", rep.Inputs)
	}
	// the one with no value stays as text and is reported; the used one left __inputs
	if !strings.Contains(doc, "${VAR_NONE}") || strings.Contains(doc, `"name":"VAR_ENV"`) || !strings.Contains(doc, `"name":"VAR_NONE"`) {
		t.Fatalf("unexpected rest: %s", doc)
	}
	var reasons []string
	for _, f := range rep.Adjusted {
		reasons = append(reasons, f.Path)
	}
	if !strings.Contains(strings.Join(reasons, " "), "__inputs.VAR_NONE") || !strings.Contains(strings.Join(reasons, " "), "__inputs ") && !strings.Contains(strings.Join(reasons, " "), "__inputs") {
		t.Fatalf("adjusted: %v", reasons)
	}

	// a value with a quote and a backslash cannot break the document
	val := `a"b\c ${VAR_NONE}`
	doc, rep = importedText(t, inputsFile, map[string]string{"VAR_ENV": val})
	d, _, err := ImportWith(t.Context(), []byte(inputsFile), map[string]string{"VAR_ENV": val})
	if err != nil || rep.Inputs[0].Value != val {
		t.Fatalf("%v %+v", err, rep.Inputs)
	}
	if !strings.Contains(string(d.Source.Raw), `a\"b\\c ${VAR_NONE}`) || !strings.Contains(doc, `"query":"a\"b\\c ${VAR_NONE}"`) {
		t.Fatalf("value not kept whole: %s", doc)
	}

	// a value sent empty is a value
	_, rep = importedText(t, inputsFile, map[string]string{"VAR_NONE": ""})
	if rep.Inputs[1].Empty {
		t.Fatalf("a value sent empty counts as sent: %+v", rep.Inputs[1])
	}
}

func TestInputsRefusals(t *testing.T) {
	var unknown *UnknownInputError
	if _, _, err := ImportWith(t.Context(), []byte(inputsFile), map[string]string{"VAR_OTHER": "x"}); !errors.As(err, &unknown) {
		t.Fatalf("an unknown name: %v", err)
	}
	if _, _, err := ImportWith(t.Context(), []byte(inputsFile), map[string]string{"DS_X": "x"}); !errors.As(err, &unknown) {
		t.Fatalf("only constants are asked for: %v", err)
	}
	var long *InputTooLongError
	if _, _, err := ImportWith(t.Context(), []byte(inputsFile), map[string]string{"VAR_ENV": strings.Repeat("x", MaxInputValueRunes+1)}); !errors.As(err, &long) {
		t.Fatalf("a long value: %v", err)
	}
}

func TestInputsInEnvelopeAndResource(t *testing.T) {
	for name, wrap := range map[string]string{
		"api envelope": `{"dashboard":%s,"meta":{}}`,
		"v1 resource":  `{"apiVersion":"dashboard.grafana.app/v1","kind":"Dashboard","metadata":{"name":"x"},"spec":%s}`,
	} {
		doc, rep := importedText(t, strings.Replace(wrap, "%s", inputsFile, 1), map[string]string{"VAR_ENV": "stage"})
		if strings.Contains(doc, "${VAR_ENV}") || !strings.Contains(doc, `"query":"stage"`) || rep.Inputs[0].Value != "stage" {
			t.Errorf("%s: %s", name, doc)
		}
	}
}

// What a shared export wrote is filled again and, exported shared once more, asks again for the constant.
func TestInputsSharedRoundTrip(t *testing.T) {
	d, _, _ := Import([]byte(shareCase))
	out, _, err := ExportShared(d)
	if err != nil {
		t.Fatal(err)
	}
	back, _, err := ImportWith(t.Context(), out, map[string]string{"VAR_ENV": "stage"})
	if err != nil {
		t.Fatal(err)
	}
	doc, _ := json.Marshal(back.Spec)
	if strings.Contains(string(doc), "VAR_ENV") || !strings.Contains(string(doc), `"stage"`) {
		t.Fatalf("not filled: %s", doc)
	}
	again, _, err := ExportShared(back)
	if err != nil {
		t.Fatal(err)
	}
	flat := strings.Join(strings.Fields(string(again)), "")
	if !strings.Contains(flat, `"name":"VAR_ENV"`) || !strings.Contains(flat, `"value":"stage"`) {
		t.Fatalf("the constant is not asked for again with its value: %s", again)
	}
}

func TestInputsNothingToFillLeavesBytes(t *testing.T) {
	raw := []byte(`{ "title" : "T", "panels": [] }`)
	out, in, err := fillInputs(raw, nil)
	if err != nil || in != nil || string(out) != string(raw) {
		t.Fatalf("%s %v %v", out, in, err)
	}
}
