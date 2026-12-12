package handler

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A live list on a hub that asks for its first rows (features.sharedWatch.firstRows, internal/ws) gets the list as the
// list route answers it, read once as kubeast:cache for everyone asking it at that moment: the same handler the screens'
// read runs (the route's own, before SharedList wraps it), in the same one read (sharedLists, under the same key), so
// the rows are the bytes the person's own read gives. The table is filled as the routes of sharedListRoutes are
// registered, before the server serves.

// firstRowsKey is a list route of the table: the kind it reads, and its scope — a namespace's list, or every
// namespace's and a kind of no namespace's.
type firstRowsKey struct {
	kind       string
	namespaced bool
}

// firstRowsRoute is a list route as the first rows read it: its pattern, the kind's API group, and its handler.
type firstRowsRoute struct {
	pattern string
	group   string
	fn      http.HandlerFunc
}

// AddFirstRowsRoute puts a route of the shared list reads in the first rows' table with its handler before SharedList
// wraps it (internal/routes, as it registers the route).
func (h *Handler) AddFirstRowsRoute(share ListShare, pattern string, fn http.HandlerFunc) {
	if h.firstRowsTable == nil {
		h.firstRowsTable = map[firstRowsKey]firstRowsRoute{}
	}
	h.firstRowsTable[firstRowsKey{kind: share.Kind, namespaced: strings.Contains(pattern, "{namespace}")}] = firstRowsRoute{pattern: pattern, group: share.Group, fn: fn}
}

// SetFirstRows turns on the live lists' first rows (features.sharedWatch.firstRows, with listReads): the screens' list
// reads and the first rows of a list wait for one read whatever the screens' query (sharedListKey).
func (h *Handler) SetFirstRows() { h.firstRowsOn = true }

// FirstRows is what internal/ws reads the first rows through.
func (h *Handler) FirstRows() ws.FirstRows { return firstRowsReader{h: h} }

type firstRowsReader struct{ h *Handler }

// route is the table's route of kind (of API group group) in namespace ("" = every namespace, or a kind of no
// namespace); a namespace that is no namespace's name has none.
func (r firstRowsReader) route(group, kind, namespace string) (firstRowsRoute, bool) {
	if namespace != "" && len(validation.IsDNS1123Label(namespace)) > 0 {
		return firstRowsRoute{}, false
	}
	route, ok := r.h.firstRowsTable[firstRowsKey{kind: kind, namespaced: namespace != ""}]
	if !ok || route.group != group {
		return firstRowsRoute{}, false
	}
	return route, true
}

// request is a GET of route for namespace as the router would give its handler: the path, and the route's context with
// the namespace its pattern names.
func (route firstRowsRoute) request(namespace string) (*http.Request, string, error) {
	path := route.pattern
	rc := chi.NewRouteContext()
	if namespace != "" {
		path = strings.Replace(path, "{namespace}", namespace, 1)
		rc.URLParams.Add("namespace", namespace)
	}
	rc.RoutePatterns = []string{route.pattern}
	rc.RoutePath, rc.RouteMethod = path, http.MethodGet
	req, err := http.NewRequestWithContext(context.WithValue(context.Background(), chi.RouteCtxKey, rc), http.MethodGet, path, nil)
	return req, path, err
}

func (r firstRowsReader) HasRoute(group, kind, namespace string) bool {
	_, ok := r.route(group, kind, namespace)
	return ok
}

func (r firstRowsReader) Access(ctx context.Context, group, kind, namespace string) string {
	return r.h.svc.SharedListAccess(ctx, group, kind, namespace)
}

func (r firstRowsReader) Read(ctx context.Context, group, kind, namespace string) (ws.FirstRowsBody, string) {
	route, ok := r.route(group, kind, namespace)
	if !ok {
		return ws.FirstRowsBody{}, ws.FirstRowsNoRoute
	}
	req, path, err := route.request(namespace)
	if err != nil {
		return ws.FirstRowsBody{}, ws.FirstRowsFailed
	}
	id, _ := cluster.FromContext(ctx)
	answer, _, err := r.h.sharedLists.Do(ctx, r.h.sharedListKey(id, path, nil), r.h.readShared(req, route.fn))
	if err != nil || answer == nil {
		return ws.FirstRowsBody{}, ws.FirstRowsFailed
	}
	return answer.firstRows(), ""
}

func (r firstRowsReader) ReadAsPerson(ctx context.Context, group, kind, namespace string) (ws.FirstRowsBody, string) {
	route, ok := r.route(group, kind, namespace)
	if !ok {
		return ws.FirstRowsBody{}, ws.FirstRowsNoRoute
	}
	req, _, err := route.request(namespace)
	if err != nil {
		return ws.FirstRowsBody{}, ws.FirstRowsFailed
	}
	a := &sharedAnswer{header: http.Header{}, started: time.Now()}
	route.fn(a, req.WithContext(context.WithValue(ctx, chi.RouteCtxKey, chi.RouteContext(req.Context()))))
	a.WriteHeader(http.StatusOK)
	return a.firstRows(), ""
}

// firstRows is the answer as the first rows send it: its body, read only from here on, and the items of the JSON array
// it is, counted once however many sockets it goes to.
func (a *sharedAnswer) firstRows() ws.FirstRowsBody {
	a.rowsOnce.Do(func() { a.rowsCount, a.rowsArray = jsonArrayItems(a.body.Bytes()) })
	return ws.FirstRowsBody{Bytes: a.body.Bytes(), Status: a.status, Array: a.rowsArray, Count: a.rowsCount, Started: a.started}
}

// jsonArrayItems is how many items the JSON array b is holds at its top level, and whether b is one (whitespace around
// it, nothing else), read without decoding the items: the brackets and braces outside strings set the depth, and a
// comma at depth one parts two items. b is a handler's json.Marshal output; anything else that is not an array reads
// as none.
func jsonArrayItems(b []byte) (int, bool) {
	i := skipJSONSpace(b, 0)
	if i == len(b) || b[i] != '[' {
		return 0, false
	}
	depth, items, value, inString, escaped := 0, 0, false, false, false
	for ; i < len(b); i++ {
		c := b[i]
		if inString {
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}
		switch c {
		case ' ', '\t', '\n', '\r':
		case '"':
			inString, value = true, value || depth == 1
		case '[', '{':
			value = value || depth == 1
			depth++
		case ']', '}':
			depth--
			if depth < 0 {
				return 0, false
			}
			if depth == 0 {
				if c != ']' || (!value && items > 0) {
					return 0, false
				}
				if value {
					items++
				}
				return items, skipJSONSpace(b, i+1) == len(b)
			}
		case ',':
			if depth == 1 {
				if !value {
					return 0, false
				}
				items, value = items+1, false
			}
		default:
			value = value || depth == 1
		}
	}
	return 0, false
}

func skipJSONSpace(b []byte, i int) int {
	for i < len(b) && (b[i] == ' ' || b[i] == '\t' || b[i] == '\n' || b[i] == '\r') {
		i++
	}
	return i
}
