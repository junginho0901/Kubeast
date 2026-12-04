package jsonbody

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

type inner struct {
	Name string `json:"name"`
}

type body struct {
	Title string          `json:"title"`
	Inner *inner          `json:"inner"`
	Items []inner         `json:"items"`
	Free  map[string]any  `json:"free"`
	Any   any             `json:"any"`
	Raw   json.RawMessage `json:"raw"`
}

func TestDecodeReadsTheStructsFieldsAndRefusesAnyOther(t *testing.T) {
	for _, c := range []struct {
		name, in, unknown string
	}{
		{"known fields", `{"title":"t","inner":{"name":"n"},"items":[{"name":"a"}],"free":{"x":1,"y":{"z":2}},"any":{"q":1},"raw":{"r":1}}`, ""},
		{"an empty object", `{}`, ""},
		{"null", `null`, ""},
		{"a field at the top", `{"title":"t","extra":1}`, "extra"},
		{"a field in a struct inside", `{"inner":{"name":"n","nmae":"m"}}`, "nmae"},
		{"a field in a list's struct", `{"items":[{"name":"a"},{"label":"b"}]}`, "label"},
		{"a name holding a quote", `{"a\"b":1}`, `a"b`},
	} {
		t.Run(c.name, func(t *testing.T) {
			var b body
			err := Decode(strings.NewReader(c.in), &b)
			var unknown *UnknownFieldError
			switch {
			case c.unknown == "" && err != nil:
				t.Fatalf("refused: %v", err)
			case c.unknown != "" && !errors.As(err, &unknown):
				t.Fatalf("got %v, want the field %q refused", err, c.unknown)
			case c.unknown != "" && (unknown.Field != c.unknown || !Refused(err)):
				t.Fatalf("refused %q (Refused %v), want %q", unknown.Field, Refused(err), c.unknown)
			}
		})
	}
}

func TestTheRefusalNamesTheFieldAsGoQuotesIt(t *testing.T) {
	err := Decode(strings.NewReader(`{"title":"t","replicas":3}`), &body{})
	if err == nil || err.Error() != `unknown field "replicas"` {
		t.Fatalf("got %v", err)
	}
	if got := Detail("invalid request body", err); got != `invalid request body: unknown field "replicas"` {
		t.Fatalf("detail %q", got)
	}
	if got := Detail("invalid request body", errors.New("unexpected EOF")); got != "invalid request body" {
		t.Fatalf("detail of a body that is not JSON %q", got)
	}
}

func TestALongFieldNameIsCutInTheAnswer(t *testing.T) {
	name := strings.Repeat("a", 99) + "€" + strings.Repeat("b", 500) // a sign of three bytes across the cut
	err := Decode(strings.NewReader(`{"`+name+`":1}`), &body{})
	var unknown *UnknownFieldError
	if !errors.As(err, &unknown) || unknown.Field != name {
		t.Fatalf("got %v", err)
	}
	text := err.Error()
	if len(text) > len(`unknown field ""`)+shownMax+len("…") || !utf8.ValidString(text) || !strings.HasSuffix(text, `a…"`) {
		t.Fatalf("answer %q", text)
	}
}

func TestOneValueAndNothingAfterIt(t *testing.T) {
	for _, c := range []struct {
		name, in string
		want     func(error) bool
	}{
		{"spaces after it", "{\"title\":\"t\"}\n  \t", func(err error) bool { return err == nil }},
		{"a second object", `{"title":"t"}{}`, func(err error) bool { return errors.Is(err, ErrMoreThanOneValue) && Refused(err) }},
		{"a second value", `{"title":"t"} 1`, func(err error) bool { return errors.Is(err, ErrMoreThanOneValue) }},
		{"words after it", `{"title":"t"} x`, func(err error) bool { return err != nil && !Refused(err) }},
		{"an empty body", ``, func(err error) bool { return errors.Is(err, io.EOF) && !Refused(err) }},
		{"not JSON", `{"title":`, func(err error) bool { return err != nil && !Refused(err) }},
	} {
		t.Run(c.name, func(t *testing.T) {
			if err := Decode(strings.NewReader(c.in), &body{}); !c.want(err) {
				t.Fatalf("got %v", err)
			}
		})
	}
}

func TestABodyPastItsCapIsStillTooLarge(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"title":"`+strings.Repeat("a", 100)+`"}`))
	err := Decode(http.MaxBytesReader(w, r.Body, 16), &body{})
	if !limits.TooLarge(err) || Refused(err) {
		t.Fatalf("got %v", err)
	}
}

func TestDecodeNumbersKeepsTheNumbersAsWritten(t *testing.T) {
	var b body
	if err := DecodeNumbers(strings.NewReader(`{"free":{"n":12345678901234567890}}`), &b); err != nil {
		t.Fatal(err)
	}
	if n, ok := b.Free["n"].(json.Number); !ok || n.String() != "12345678901234567890" {
		t.Fatalf("got %#v", b.Free["n"])
	}
	if err := DecodeNumbers(strings.NewReader(`{"free":{},"x":1}`), &b); !Refused(err) {
		t.Fatalf("got %v", err)
	}
}

// what the handler behind NoFields read, or "not reached"
func reader(got *string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		*got = string(raw)
		w.WriteHeader(http.StatusNoContent)
	})
}

func TestNoFieldsRefusesAnObjectNamingAFieldAndPassesEveryOtherBody(t *testing.T) {
	for _, in := range []string{"", "{}", " { } ", "null", "[1]", `"text"`, "not json", `[{"x":1}]`} {
		got := "not reached"
		w := httptest.NewRecorder()
		NoFields(reader(&got)).ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(in)))
		if w.Code != http.StatusNoContent || got != in {
			t.Errorf("%q: %d %s, the handler read %q", in, w.Code, w.Body, got)
		}
	}
	got := "not reached"
	w := httptest.NewRecorder()
	NoFields(reader(&got)).ServeHTTP(w, httptest.NewRequest(http.MethodDelete, "/", strings.NewReader(`{"grace":0,"force":true}`)))
	if w.Code != http.StatusBadRequest || got != "not reached" || w.Body.String() != `{"detail":"unknown field \"grace\": this address takes no body"}`+"\n" {
		t.Fatalf("%d %s, the handler read %q", w.Code, w.Body, got)
	}
}

func TestNoFieldsPastTheServiceCapIsItsAnswer(t *testing.T) {
	got := "not reached"
	w := httptest.NewRecorder()
	limits.MaxBody(16)(NoFields(reader(&got))).ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(strings.Repeat(" ", 64)+"{}")))
	if w.Code != http.StatusRequestEntityTooLarge || got != "not reached" {
		t.Fatalf("%d %s, the handler read %q", w.Code, w.Body, got)
	}
}

func TestNoFieldsOutsideLeavesTheBodyRoutesToTheirHandlers(t *testing.T) {
	got := ""
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(NoFieldsOutside(map[string]bool{"POST /things": true, "PATCH /things/{id}": true}))
		r.Post("/things", reader(&got).ServeHTTP)
		r.Patch("/things/{id}", reader(&got).ServeHTTP)
		r.Put("/things/{id}", reader(&got).ServeHTTP)
		r.Delete("/things/{id}", reader(&got).ServeHTTP)
		r.Post("/things/{id}/start", reader(&got).ServeHTTP)
		r.Get("/things/{id}", reader(&got).ServeHTTP)
	})
	field := `{"x":1}`
	for _, c := range []struct {
		method, path string
		refused      bool
	}{
		{http.MethodPost, "/things", false},
		{http.MethodPatch, "/things/7", false},
		{http.MethodPut, "/things/7", true},
		{http.MethodDelete, "/things/7", true},
		{http.MethodPost, "/things/7/start", true},
		{http.MethodGet, "/things/7", false},
	} {
		got = "not reached"
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(c.method, c.path, strings.NewReader(field)))
		refused := w.Code == http.StatusBadRequest && strings.Contains(w.Body.String(), `unknown field \"x\"`) && got == "not reached"
		if refused != c.refused || (!c.refused && got != field) {
			t.Errorf("%s %s: %d %s, the handler read %q", c.method, c.path, w.Code, w.Body, got)
		}
	}
}
