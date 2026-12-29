package main

import (
	"encoding/json"
	"os"
	"testing"
)

// The cases ai-service's store_words.py is held to: UPDATE_STORE_WORDS_CASES=1 writes the answers of this side.
func TestStoreWordsCases(t *testing.T) {
	const file = "../ai-service/tests/fixtures/store_words_cases.json"
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		EitherNumber []string          `json:"either_number"`
		ValuesSaid   []json.RawMessage `json:"values_said"`
		Answers      struct {
			EitherNumber []string `json:"either_number"`
			ValuesSaid   []string `json:"values_said"`
		} `json:"answers"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	var stems, said []string
	for _, w := range cases.EitherNumber {
		stems = append(stems, eitherNumber(w))
	}
	for _, c := range cases.ValuesSaid {
		var written string
		var values []string
		var cut bool
		if err := json.Unmarshal(c, &[]any{&written, &values, &cut}); err != nil {
			t.Fatal(err)
		}
		said = append(said, valuesSaid(written, values, cut))
	}
	if os.Getenv("UPDATE_STORE_WORDS_CASES") == "1" {
		var whole map[string]any
		_ = json.Unmarshal(raw, &whole)
		whole["answers"] = map[string]any{"either_number": stems, "values_said": said}
		out, _ := json.MarshalIndent(whole, "", " ")
		if err := os.WriteFile(file, append(out, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, got := cases.Answers, [][]string{stems, said}
	for i, list := range [][]string{want.EitherNumber, want.ValuesSaid} {
		if len(list) != len(got[i]) {
			t.Fatalf("list %d: %d answers, %d in the file", i, len(got[i]), len(list))
		}
		for n := range list {
			if list[n] != got[i][n] {
				t.Errorf("list %d case %d: %q, the file says %q", i, n, got[i][n], list[n])
			}
		}
	}
}
