// Package jsonbody reads the JSON body of a write request the one way the Go services read it: one JSON value whose
// objects hold only the fields of the struct it is read into. A body naming a field the handler does not read is
// refused before anything runs, so a body meant for another route, or a field a script misspelled, never runs as if
// that field were not there.
package jsonbody

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// UnknownFieldError is a body naming a field the route does not read.
type UnknownFieldError struct{ Field string }

func (e *UnknownFieldError) Error() string { return fmt.Sprintf("unknown field %q", shown(e.Field)) }

// ErrMoreThanOneValue is a body that goes on after its JSON value.
var ErrMoreThanOneValue = errors.New("the body holds more than one JSON value")

// shownMax is the longest field name an answer repeats, in bytes; a longer one is cut.
const shownMax = 100

func shown(name string) string {
	if len(name) <= shownMax {
		return name
	}
	cut := shownMax
	for cut > 0 && !utf8.RuneStart(name[cut]) {
		cut--
	}
	return name[:cut] + "…"
}

// Decode reads into from body: one JSON value, each object of which holds only the fields of the struct it fills (a
// map or an interface in into takes any field). An empty body is io.EOF, as json.Decoder gives it, and a read past an
// http.MaxBytesReader's cap is its *http.MaxBytesError.
func Decode(body io.Reader, into any) error {
	return decode(json.NewDecoder(body), into)
}

// DecodeNumbers is Decode keeping the numbers of a map or an interface as json.Number (json.Decoder.UseNumber).
func DecodeNumbers(body io.Reader, into any) error {
	dec := json.NewDecoder(body)
	dec.UseNumber()
	return decode(dec, into)
}

func decode(dec *json.Decoder, into any) error {
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		if name, ok := unknownName(err); ok {
			return &UnknownFieldError{Field: name}
		}
		return err
	}
	switch _, err := dec.Token(); {
	case errors.Is(err, io.EOF):
		return nil
	case err != nil:
		return err
	}
	return ErrMoreThanOneValue
}

// unknownField is encoding/json's error for a field DisallowUnknownFields refuses, in Go's quoting.
var unknownField = regexp.MustCompile(`^json: unknown field ("(?:[^"\\]|\\.)*")$`)

func unknownName(err error) (string, bool) {
	m := unknownField.FindStringSubmatch(err.Error())
	if m == nil {
		return "", false
	}
	name, err := strconv.Unquote(m[1])
	return name, err == nil
}

// Refused says whether Decode refused a body for what it holds beyond the route's fields: a field it does not read,
// or more than one value.
func Refused(err error) bool {
	var unknown *UnknownFieldError
	return errors.As(err, &unknown) || errors.Is(err, ErrMoreThanOneValue)
}

// Detail is the detail of a route's 400 for a body it could not read: its own words, with what Decode refused after
// them.
func Detail(words string, err error) string {
	if Refused(err) {
		return words + ": " + err.Error()
	}
	return words
}

// NoFields is the middleware of a write route whose handler reads no body: a body that is a JSON object naming a field
// is a 400 naming it, where the handler ran as if the field were not there. An empty body, {} and a body that is not
// a JSON object go on to the handler as before.
func NoFields(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if refuseFields(w, r) {
			return
		}
		next.ServeHTTP(w, r)
	})
}

// NoFieldsOutside is NoFields for every POST, PUT, PATCH and DELETE route of a router but those bodies names as
// "METHOD pattern", whose handlers read their body with Decode. It runs in an inline group (chi Group or With), where
// the route is matched.
func NoFieldsOutside(bodies map[string]bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if Writes(r.Method) && !bodies[r.Method+" "+chi.RouteContext(r.Context()).RoutePattern()] && refuseFields(w, r) {
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// Writes says whether a request of this method is one of a write route's.
func Writes(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	}
	return false
}

// refuseFields answers a body naming a field with the 400 and says so; any other body is put back for the handler.
func refuseFields(w http.ResponseWriter, r *http.Request) bool {
	if r.Body == nil || r.Body == http.NoBody {
		return false
	}
	raw, err := io.ReadAll(r.Body)
	r.Body = struct {
		io.Reader
		io.Closer
	}{bytes.NewReader(raw), r.Body}
	if err != nil {
		// past the service's cap: limits.MaxBody turns this into its 413
		response.Error(w, http.StatusBadRequest, "invalid request body")
		return true
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return false
	}
	tok, err := dec.Token()
	name, ok := tok.(string)
	if err != nil || !ok {
		return false
	}
	response.Error(w, http.StatusBadRequest, (&UnknownFieldError{Field: name}).Error()+": this address takes no body")
	return true
}
