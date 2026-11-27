package pathparams

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

// thingRouter answers GET /things/{id}/{part} with the parameters its handler reads, in an inline group that takes
// Unescape when unescape is set.
func thingRouter(unescape bool) http.Handler {
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		if unescape {
			r.Use(Unescape)
		}
		r.Get("/things/{id}/{part}", func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(chi.URLParam(r, "id") + "|" + chi.URLParam(r, "part")))
		})
	})
	return r
}

// A path a browser escaped otherwise than Go would — encodeURIComponent leaves "(" and ")" as they are and writes a
// space as %20 — reaches the handler as its words; a path Go would write the same way reached it so already.
func TestTheParametersReachTheHandlerAsThePathsWords(t *testing.T) {
	for path, want := range map[string]string{
		"/things/a%20b(1)/c":   "a b(1)|c",
		"/things/x/%3Cy%3E(2)": "x|<y>(2)",
		"/things/a%20b/c":      "a b|c",
		"/things/abc/def":      "abc|def",
		"/things/a%2Fb(1)/c":   "a/b(1)|c",
	} {
		rec := httptest.NewRecorder()
		thingRouter(true).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK || rec.Body.String() != want {
			t.Errorf("%s: %d %q, want %q", path, rec.Code, rec.Body, want)
		}
	}
	// without it chi keeps the first one escaped
	rec := httptest.NewRecorder()
	thingRouter(false).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/things/a%20b(1)/c", nil))
	if rec.Body.String() != "a%20b(1)|c" {
		t.Fatalf("the route without Unescape read %q: the case above shows nothing", rec.Body)
	}
}

// An escaped path that does not unescape (net/http lets none in; a proxy in front could) is a 400 naming the
// parameter, and the handler is not reached.
func TestAParameterThatDoesNotUnescapeIsA400(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/things/x/c", nil)
	req.URL.RawPath = "/things/a%zz(1)/c"
	rec := httptest.NewRecorder()
	thingRouter(true).ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `invalid id \"a%zz(1)\" in the path`) {
		t.Fatalf("%d %s, want a 400 naming the parameter", rec.Code, rec.Body)
	}
}
