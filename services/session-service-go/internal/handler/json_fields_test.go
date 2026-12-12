package handler

import (
	"context"
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/session-service-go/internal/model"
)

const strayField = "kubeast_unknown_field"

// madeSessions keeps the conversations a test makes.
type madeSessions struct{ *fakeSessions }

func (m madeSessions) CreateSession(_ context.Context, id, userID, _, title string) (*model.Session, error) {
	s := &model.Session{ID: id, UserID: userID, Title: title}
	m.sessions[id] = s
	return s, nil
}

// mainWriteRoutes are main.go's POST, PUT, PATCH and DELETE routes, "METHOD path" as written there, each with whether
// its With names jsonbody.NoFields.
func mainWriteRoutes(t *testing.T) map[string]bool {
	t.Helper()
	file, err := parser.ParseFile(token.NewFileSet(), "../../cmd/server/main.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	routes := map[string]bool{}
	ast.Inspect(file, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok || len(call.Args) < 2 {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		method := map[string]string{"Post": http.MethodPost, "Put": http.MethodPut, "Patch": http.MethodPatch, "Delete": http.MethodDelete}[sel.Sel.Name]
		lit, ok := call.Args[0].(*ast.BasicLit)
		if method == "" || !ok || lit.Kind != token.STRING {
			return true
		}
		path, err := strconv.Unquote(lit.Value)
		if err != nil {
			t.Fatal(err)
		}
		noFields := false
		if with, ok := sel.X.(*ast.CallExpr); ok {
			for _, arg := range with.Args {
				if s, ok := arg.(*ast.SelectorExpr); ok && s.Sel.Name == "NoFields" {
					noFields = true
				}
			}
		}
		routes[method+" "+path] = noFields
		return true
	})
	return routes
}

// The routes of main.go that read a body, each with its handler and a body of fields it reads.
var sessionBodies = map[string]struct {
	handle func(*SessionHandler, http.ResponseWriter, *http.Request)
	known  string
}{
	"POST /sessions":                       {(*SessionHandler).CreateSession, `{"title":"t"}`},
	"PATCH /sessions/{session_id}":         {(*SessionHandler).UpdateSession, `{"title":"t"}`},
	"POST /sessions/{session_id}/messages": {(*SessionHandler).SaveMessages, `{"messages":[{"role":"user","content":"q","tool_calls":[{"function":"f","x":1}],"stopped":false,"failed":false}]}`},
}

// The routes without a body, each with its handler.
var sessionNoBodies = map[string]func(*SessionHandler, http.ResponseWriter, *http.Request){
	"DELETE /sessions/{session_id}": (*SessionHandler).DeleteSession,
}

func withStrayField(t *testing.T, body string) string {
	t.Helper()
	fields := map[string]json.RawMessage{}
	if err := json.Unmarshal([]byte(body), &fields); err != nil {
		t.Fatal(err)
	}
	fields[strayField] = json.RawMessage(`1`)
	b, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func refusedForTheField(w *httptest.ResponseRecorder, field string) bool {
	var answer struct {
		Detail string `json:"detail"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &answer)
	return w.Code == http.StatusBadRequest && strings.Contains(answer.Detail, `unknown field "`+field+`"`)
}

// Every write route of main.go, whichever a new one turns out to be, is held here: a body naming a field its handler does
// not read is a 400 naming that field and nothing is stored or deleted, and a body of its own fields is taken; a route
// without a body names jsonbody.NoFields in main.go.
func TestEveryWriteRouteRefusesAFieldItDoesNotRead(t *testing.T) {
	owner := auth.TokenPayload{UserID: "u1", Email: "dev@example.com"}
	routes := mainWriteRoutes(t)
	if len(routes) < 4 {
		t.Fatalf("only %d write routes found in main.go", len(routes))
	}
	for key, noFields := range routes {
		t.Run(key, func(t *testing.T) {
			fresh := func() (*SessionHandler, madeSessions) {
				store := madeSessions{&fakeSessions{sessions: map[string]*model.Session{"s1": {ID: "s1", UserID: "u1", Title: "old"}}}}
				return &SessionHandler{repo: store, auditStore: &memAudit{}}, store
			}
			if c, ok := sessionBodies[key]; ok {
				if noFields {
					t.Fatal("reads a body and names jsonbody.NoFields")
				}
				h, store := fresh()
				w := httptest.NewRecorder()
				c.handle(h, w, sessionRequest(strings.Fields(key)[0], "s1", withStrayField(t, c.known), owner))
				if !refusedForTheField(w, strayField) || len(store.sessions) != 1 || store.sessions["s1"].Title != "old" || len(store.messages) != 0 {
					t.Errorf("a field more: %d %s, %d conversations, %d messages", w.Code, w.Body.String(), len(store.sessions), len(store.messages))
				}
				h, _ = fresh()
				w = httptest.NewRecorder()
				c.handle(h, w, sessionRequest(strings.Fields(key)[0], "s1", c.known, owner))
				if w.Code >= 300 {
					t.Errorf("its own fields: %d %s", w.Code, w.Body.String())
				}
				return
			}
			handle, ok := sessionNoBodies[key]
			if !ok {
				t.Fatal("a write route of main.go with no row here: add it to sessionBodies or sessionNoBodies")
			}
			if !noFields {
				t.Fatal("reads no body and does not name jsonbody.NoFields in main.go")
			}
			h, store := fresh()
			route := jsonbody.NoFields(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { handle(h, w, r) }))
			w := httptest.NewRecorder()
			route.ServeHTTP(w, sessionRequest(strings.Fields(key)[0], "s1", `{"`+strayField+`":1}`, owner))
			if !refusedForTheField(w, strayField) || len(store.sessions) != 1 {
				t.Errorf("a field: %d %s, %d conversations", w.Code, w.Body.String(), len(store.sessions))
			}
			w = httptest.NewRecorder()
			route.ServeHTTP(w, sessionRequest(strings.Fields(key)[0], "s1", "", owner))
			if w.Code >= 300 {
				t.Errorf("no body: %d %s", w.Code, w.Body.String())
			}
		})
	}
	for key := range sessionBodies {
		if _, ok := routes[key]; !ok {
			t.Errorf("%s is not a route of main.go", key)
		}
	}
}

// A field in a message the save does not read is refused like one at the top, and nothing of the save is stored.
func TestAMessageWithAFieldTheSaveDoesNotReadIsRefusedWhole(t *testing.T) {
	owner := auth.TokenPayload{UserID: "u1", Email: "dev@example.com"}
	store := &fakeSessions{sessions: map[string]*model.Session{"s1": {ID: "s1", UserID: "u1", Title: "old"}}}
	h := &SessionHandler{repo: store, auditStore: &memAudit{}}
	w := httptest.NewRecorder()
	h.SaveMessages(w, sessionRequest(http.MethodPost, "s1", `{"messages":[{"role":"user","content":"a"},{"role":"assistant","content":"b","usage":{"input_tokens":1}}]}`, owner))
	if !refusedForTheField(w, "usage") || len(store.messages) != 0 {
		t.Fatalf("%d %s, %d stored", w.Code, w.Body.String(), len(store.messages))
	}
}
