package logsearch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// ServiceRef is a log store that is a Service in the cluster, read through the
// cluster's API server: GET /api/v1/namespaces/<namespace>/services/<proxy
// name>/proxy<path>/loki/api/v1/….
type ServiceRef struct {
	Namespace string
	Name      string
	Port      int32
	// HTTPS has the API server reach the Service over TLS ("https:" before its name).
	HTTPS bool
	// Path is where the Loki API sits in the Service ("" = at its root).
	Path string
}

// ParseService reads a store Service as a registration and the chart write
// it, "namespace/[https:]service:port[/path]" (String gives it back).
func ParseService(ref string) (ServiceRef, error) {
	s, err := cluster.ParseLogSearchService(ref)
	if err != nil {
		return ServiceRef{}, err
	}
	return ServiceRef{Namespace: s.Namespace, Name: s.Name, Port: s.Port, HTTPS: s.HTTPS, Path: s.Path}, nil
}

// ProxyName is the Service as services/proxy names it, in the path and in an
// RBAC rule's resourceNames: "[https:]<name>:<port>".
func (r ServiceRef) ProxyName() string {
	name := fmt.Sprintf("%s:%d", r.Name, r.Port)
	if r.HTTPS {
		return "https:" + name
	}
	return name
}

// String is the Service as a registration writes it.
func (r ServiceRef) String() string { return r.Namespace + "/" + r.ProxyName() + r.Path }

// proxyPath is the path on the API server the Service's own paths go under.
func (r ServiceRef) proxyPath() string {
	return "/api/v1/namespaces/" + r.Namespace + "/services/" + r.ProxyName() + "/proxy" + r.Path
}

// ErrBusy is a read of a store Service that found every place of its cluster
// taken for the whole wait (BusyError).
var ErrBusy = errors.New("log store busy")

// ErrServiceRefused is a read of a store Service the cluster does not let the
// person make (ServiceError with 403).
var ErrServiceRefused = errors.New("log store Service refused")

// BusyError says how many reads of the cluster's store go through its API
// server at once from this process (of the store's URL, with URL), and when
// to ask again.
type BusyError struct {
	Places     int
	RetryAfter time.Duration
	URL        bool
	// Check says the access check on the Service did not end in the time (no place was waited for)
	Check bool
}

func (e *BusyError) Error() string {
	if e.Check {
		return fmt.Sprintf("this cluster's log store is busy: the access check on its Service did not end within %s; try again in a moment", e.RetryAfter)
	}
	if e.URL {
		return fmt.Sprintf("the log store is busy: %d reads of it are running from this server; try again in a moment or narrow the search", e.Places)
	}
	return fmt.Sprintf("this cluster's log store is busy: %d reads are running through its API server; try again in a moment or narrow the search", e.Places)
}

func (e *BusyError) Is(target error) bool { return target == ErrBusy }

// ServiceError is the cluster's own answer to a read of the store Service, not
// the store's: the person may not read the Service (403, ErrServiceRefused),
// or the Service is not there or none of its endpoints answered.
type ServiceError struct {
	Service ServiceRef
	Status  int
	Message string
}

func (e *ServiceError) Error() string {
	if e.Status == http.StatusForbidden {
		msg := fmt.Sprintf("forbidden: the cluster does not let you read the log store's Service (get on services/proxy %s in %s)", e.Service.ProxyName(), e.Service.Namespace)
		if e.Message != "" {
			msg += ": " + e.Message
		}
		return msg
	}
	return fmt.Sprintf("the cluster's API server answered %d for the log store's Service %s: %s", e.Status, e.Service, e.Message)
}

func (e *ServiceError) Is(target error) bool {
	return target == ErrServiceRefused && e.Status == http.StatusForbidden
}

var (
	errServiceReadsOff = errors.New("log store Service reads are not set up in this k8s-service")
	errLeftProxy       = errors.New("the log store's Service redirected outside its own path on the cluster's API server; register the path it answers on")
)

// serviceReads is how one cluster's store Service is read: the Searcher's
// hooks, that cluster's places, the wait for one and the time of a read.
type serviceReads struct {
	client  func(ctx context.Context) (string, *http.Client, error)
	allowed func(ctx context.Context, namespace, name string) (bool, error)
	places  *limits.Slots
	queue   time.Duration
	timeout time.Duration
}

// get asks svc for path through the API server as the person in ctx, once the
// cluster lets them read it and one of the cluster's places is theirs: the
// access check and the wait for a place take up to queue together (busy past
// it), or no wait at all without wait. The read has timeout from
// the place taken, and closing the answer's body ends it and gives the place
// back. An answer of the API server itself comes back as a ServiceError.
func (r *serviceReads) getWith(ctx context.Context, svc ServiceRef, headers map[string]string, path string, params url.Values, wait bool) (*http.Response, error) {
	if r == nil || r.client == nil || r.allowed == nil {
		return nil, errServiceReadsOff
	}
	// the access check and the wait for a place share one bound, the queue: the read's own time starts at its place
	wctx, stopWaiting := context.WithTimeout(ctx, r.queue)
	allowed, err := r.allowed(wctx, svc.Namespace, svc.ProxyName())
	if err != nil {
		stopWaiting()
		if ctx.Err() == nil && errors.Is(wctx.Err(), context.DeadlineExceeded) {
			return nil, &BusyError{Places: r.places.Cap(), RetryAfter: r.queue, Check: true}
		}
		return nil, fmt.Errorf("access check on the log store's Service: %w", err)
	}
	if !allowed {
		stopWaiting()
		return nil, &ServiceError{Service: svc, Status: http.StatusForbidden}
	}
	release, err := r.take(wctx, wait)
	stopWaiting()
	if err != nil {
		if ctx.Err() == nil && errors.Is(wctx.Err(), context.DeadlineExceeded) {
			return nil, &BusyError{Places: r.places.Cap(), RetryAfter: r.queue}
		}
		return nil, err
	}
	rctx, cancel := context.WithTimeout(ctx, r.timeout)
	done := func() { cancel(); release() }
	resp, err := r.send(rctx, svc, headers, path, params)
	if err != nil {
		done()
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		head, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		if serr := clusterAnswer(svc, resp.StatusCode, head); serr != nil {
			_ = resp.Body.Close()
			done()
			return nil, serr
		}
		resp.Body = struct {
			io.Reader
			io.Closer
		}{io.MultiReader(bytes.NewReader(head), resp.Body), resp.Body}
	}
	resp.Body = &placeBody{ReadCloser: resp.Body, done: done}
	return resp, nil
}

// send is get's request on a client of the person in ctx, following a redirect
// only within svc's path on the same API server.
func (r *serviceReads) send(ctx context.Context, svc ServiceRef, headers map[string]string, path string, params url.Values) (*http.Response, error) {
	host, client, err := r.client(ctx)
	if err != nil {
		return nil, err
	}
	base, err := apiServer(host)
	if err != nil {
		return nil, err
	}
	hreq, err := http.NewRequestWithContext(ctx, http.MethodGet, base.String()+svc.proxyPath()+path+"?"+params.Encode(), nil)
	if err != nil {
		return nil, err
	}
	hreq.Header.Set("Accept", "application/json")
	for k, v := range headers {
		hreq.Header.Set(k, v)
	}
	// a copy: rest.HTTPClientFor can give http.DefaultClient
	c := *client
	c.CheckRedirect = staysInProxy(base, base.Path+svc.proxyPath())
	resp, err := c.Do(hreq)
	if errors.Is(err, errLeftProxy) {
		return nil, errLeftProxy
	}
	return resp, err
}

// take is one of the cluster's places, waited for up to queue (with wait).
func (r *serviceReads) take(ctx context.Context, wait bool) (func(), error) {
	return takeTurn(ctx, r.places, r.queue, wait, &BusyError{Places: r.places.Cap(), RetryAfter: r.queue})
}

// takeTurn is one of places, waited for up to queue (with wait), else busy.
func takeTurn(ctx context.Context, places *limits.Slots, queue time.Duration, wait bool, busy *BusyError) (func(), error) {
	if release, ok := places.TryTake(); ok {
		return release, nil
	}
	if !wait {
		return nil, busy
	}
	qctx, cancel := context.WithTimeout(ctx, queue)
	defer cancel()
	release, err := places.Take(qctx)
	switch {
	case err == nil:
		return release, nil
	case ctx.Err() != nil:
		return nil, ctx.Err()
	}
	return nil, busy
}

// apiServer is the API server's base URL from a REST config's host, which may
// leave out the scheme and may end with a path (a proxy in front of it).
func apiServer(host string) (*url.URL, error) {
	host = strings.TrimRight(host, "/")
	if !strings.Contains(host, "://") {
		host = "https://" + host
	}
	return url.Parse(host)
}

// staysInProxy follows a redirect only to the same API server and under
// prefix: the client sends the cluster's credentials with every request, and
// the API server passes on a Location naming another host as the store wrote it.
func staysInProxy(base *url.URL, prefix string) func(*http.Request, []*http.Request) error {
	return func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("stopped after 10 redirects")
		}
		p := req.URL.Path
		inside := p == prefix || strings.HasPrefix(p, prefix+"/")
		for _, seg := range strings.Split(p, "/") {
			if seg == "." || seg == ".." {
				inside = false
			}
		}
		if !inside || req.URL.Scheme != base.Scheme || !strings.EqualFold(req.URL.Host, base.Host) {
			return errLeftProxy
		}
		return nil
	}
}

// clusterAnswer reads a failed answer's start: a Kubernetes Status, which only
// the API server writes (a refusal, no Service, no endpoint, one that did not
// answer), is a ServiceError; nil leaves the answer to be read as the store's.
func clusterAnswer(svc ServiceRef, status int, head []byte) error {
	var st struct {
		Kind       string `json:"kind"`
		APIVersion string `json:"apiVersion"`
		Message    string `json:"message"`
	}
	if json.Unmarshal(head, &st) != nil || st.Kind != "Status" || st.APIVersion != "v1" {
		return nil
	}
	msg := st.Message
	if r := []rune(msg); len(r) > 300 {
		msg = string(r[:300])
	}
	return &ServiceError{Service: svc, Status: status, Message: msg}
}

// placeBody ends its read and gives the read's place back once it is closed.
type placeBody struct {
	io.ReadCloser
	once sync.Once
	done func()
}

func (b *placeBody) Close() error {
	err := b.ReadCloser.Close()
	b.once.Do(b.done)
	return err
}
