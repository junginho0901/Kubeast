// A loopback proxy kubectl talks to instead of the cluster, so each request
// of a kubectl tool goes out with an Audit-ID and is listed for the call
// (services/pkg/accesstrail). kubectl gets a kubeconfig naming this proxy and
// a token for that one run; the proxy drops whatever identity kubectl sends,
// then sends the request with the cluster's own credential, the user's
// impersonation and a fresh Audit-ID — the parts are those of `kubectl proxy`
// (apimachinery UpgradeAwareHandler, client-go transports), so exec, attach,
// port-forward and log streams pass through.

package main

import (
	"bufio"
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/util/httpstream"
	utilnet "k8s.io/apimachinery/pkg/util/net"
	"k8s.io/apimachinery/pkg/util/proxy"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/transport"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	kubetrail "github.com/junginho0901/kubeast/services/pkg/accesstrail/kube"
	"github.com/junginho0901/kubeast/services/pkg/protectedns"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

type kubeProxy struct {
	addr string
	// caPEM is the proxy's own certificate: client-go sends a token only over
	// TLS, so kubectl talks to it on https and trusts this certificate.
	caPEM []byte
	mu    sync.Mutex
	calls map[string]*proxyRun
}

// proxyRun is one kubectl run: the cluster it may reach and how.
type proxyRun struct {
	cluster  string
	target   *url.URL
	rt       http.RoundTripper
	upgrade  proxy.UpgradeRequestRoundTripper
	recorder *accesstrail.Recorder
	// check holds each request to the guarded namespaces (protected_namespaces.go); nil lets all through.
	check func(*http.Request) error
	// mask masks an answer before kubectl computes its output from it (masked_reads.go); nil passes answers on as
	// they come.
	mask func(body []byte) ([]byte, bool)
	// masking counts the requests that may still mask: the run's end waits for them, so nothing writes the call's
	// number table or its counts once the call reads them.
	masking sync.WaitGroup
}

// computedBodyMax is the largest answer masked for a computed output: kubectl asks a computed list computedChunk
// objects at a time, a sorted one and a describe's reads in kubectl's own sizes.
var computedBodyMax = 16 << 20

// errMaskedNeedsProxy refuses a computed output with the proxy turned off: nothing could mask what kubectl reads.
var errMaskedNeedsProxy = wrapBadRequest("a custom-columns, jsonpath or go-template output is off while tool-server's kubectl proxy is turned off " +
	"(TOOL_SERVER_KUBECTL_PROXY=false), since the values could not be masked first. Use k8s_jq_query instead")

// kubectlProxyOff: the operator turned the proxy off (TOOL_SERVER_KUBECTL_PROXY=false).
var kubectlProxyOff bool

// kubectlProxy is started once at boot; nil keeps kubectl talking to the
// cluster directly (with --as), without a request list.
var kubectlProxy *kubeProxy

// errKubectlProxyNotStarted refuses the kubectl tools when the proxy was to run and did not start: nothing would read their requests.
var errKubectlProxyNotStarted = errors.New("the kubectl tools are off: tool-server's kubectl proxy, which holds each request kubectl sends, did not start (its log says why). Restart tool-server; the other tools work")

// kubectlProxyRefusal is errKubectlProxyNotStarted after a failed start; nil with the proxy running or turned off (TOOL_SERVER_KUBECTL_PROXY=false).
var kubectlProxyRefusal error

func startKubeProxy() (*kubeProxy, error) {
	cert, caPEM, err := loopbackCertificate()
	if err != nil {
		return nil, err
	}
	l, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
	if err != nil {
		return nil, err
	}
	p := &kubeProxy{addr: l.Addr().String(), caPEM: caPEM, calls: map[string]*proxyRun{}}
	srv := &http.Server{Handler: p, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = srv.Serve(l) }()
	return p, nil
}

// loopbackCertificate is a self-signed certificate for 127.0.0.1, made at boot.
func loopbackCertificate() (tls.Certificate, []byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "kubeast tool-server kubectl proxy"},
		NotBefore:    time.Now().Add(-time.Minute),
		NotAfter:     time.Now().AddDate(10, 0, 0),
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IsCA:         true, BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	caPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, caPEM, nil
}

// prepare writes a kubeconfig for one kubectl run against cluster, through the
// proxy, as the user in cfg (its Impersonate set or not), recording into rec.
// The returned cleanup removes the file and the token.
func (p *kubeProxy) prepare(cluster, realKubeconfig string, impersonate rest.ImpersonationConfig, rec *accesstrail.Recorder, check func(*http.Request) error, opts ...func(*proxyRun)) (string, func(), error) {
	var cfg *rest.Config
	var err error
	if realKubeconfig == "" {
		cfg, err = rest.InClusterConfig() // TOOL_SERVER_USE_INCLUSTER
	} else {
		cfg, err = clientcmd.BuildConfigFromFlags("", realKubeconfig)
	}
	if err != nil {
		return "", nil, fmt.Errorf("kubeconfig: %w", err)
	}
	cfg.Impersonate = impersonate
	run, err := newProxyRun(cluster, cfg, rec)
	if err != nil {
		return "", nil, err
	}
	run.check = check
	for _, opt := range opts {
		opt(run)
	}
	var b [32]byte
	if _, err := io.ReadFull(rand.Reader, b[:]); err != nil {
		return "", nil, err
	}
	token := hex.EncodeToString(b[:])
	f, err := os.CreateTemp("", "kubectl-run-*.yaml")
	if err != nil {
		return "", nil, err
	}
	defer f.Close()
	if err := f.Chmod(0o600); err != nil {
		return "", nil, err
	}
	server := "https://" + p.addr + "/c/" + url.PathEscape(cluster)
	if _, err := fmt.Fprintf(f, proxyKubeconfig, server, base64.StdEncoding.EncodeToString(p.caPEM), token); err != nil {
		return "", nil, err
	}
	p.mu.Lock()
	p.calls[token] = run
	p.mu.Unlock()
	return f.Name(), func() {
		p.mu.Lock()
		delete(p.calls, token)
		p.mu.Unlock()
		run.masking.Wait()
		_ = os.Remove(f.Name())
	}, nil
}

// The context names default: without it kubectl in this pod takes POD_NAMESPACE, Kubeast's own, for a call naming none.
const proxyKubeconfig = `apiVersion: v1
kind: Config
clusters:
- name: kubeast
  cluster:
    server: %s
    certificate-authority-data: %s
contexts:
- name: kubeast
  context: {cluster: kubeast, user: kubeast, namespace: default}
current-context: kubeast
users:
- name: kubeast
  user:
    token: %s
`

// newProxyRun builds the two transports kubectl proxy uses: one for ordinary
// requests and one that bypasses HTTP/2 for those that upgrade.
func newProxyRun(cluster string, cfg *rest.Config, rec *accesstrail.Recorder) (*proxyRun, error) {
	host := cfg.Host
	if !strings.HasSuffix(host, "/") {
		host += "/"
	}
	target, err := url.Parse(host)
	if err != nil {
		return nil, err
	}
	rt, err := rest.TransportFor(cfg)
	if err != nil {
		return nil, err
	}
	tc, err := cfg.TransportConfig()
	if err != nil {
		return nil, err
	}
	tlsConfig, err := transport.TLSConfigFor(tc)
	if err != nil {
		return nil, err
	}
	base := utilnet.SetOldTransportDefaults(&http.Transport{
		TLSClientConfig: tlsConfig,
		DialContext:     (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
	})
	upgrader, err := transport.HTTPWrappersForConfig(tc, proxy.MirrorRequest)
	if err != nil {
		return nil, err
	}
	return &proxyRun{cluster: cluster, target: target, rt: rt, upgrade: proxy.NewUpgradeRequestRoundTripper(base, upgrader), recorder: rec}, nil
}

// identityHeaders are what kubectl may not set: the proxy adds the identity.
var identityHeaders = []string{"Authorization", "Impersonate-User", "Impersonate-Group", "Impersonate-Uid", accesstrail.HeaderAuditID}

func (p *kubeProxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	under, ok := strings.CutPrefix(r.URL.Path, "/c/")
	cluster, apiPath, _ := strings.Cut(under, "/")
	token, hasToken := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	p.mu.Lock()
	run := p.calls[token]
	if run != nil && run.mask != nil {
		run.masking.Add(1) // under the lock: the run's end has not begun to wait
		defer run.masking.Done()
	}
	p.mu.Unlock()
	if !ok || !hasToken || run == nil || url.PathEscape(run.cluster) != cluster {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	for _, h := range identityHeaders {
		r.Header.Del(h)
	}
	for k := range r.Header {
		if strings.HasPrefix(strings.ToLower(k), "impersonate-extra-") {
			r.Header.Del(k)
		}
	}
	r.URL.Path = "/" + apiPath
	r.URL.RawPath = ""
	id := accesstrail.NewAuditID()
	r.Header.Set(accesstrail.HeaderAuditID, id)
	entry := kubetrail.Describe(r)
	entry.AuditID = id
	if run.check != nil {
		if err := run.check(r); err != nil {
			protectedns.WriteForbidden(w, err)
			entry.Status = http.StatusForbidden
			run.recorder.Add(entry)
			return
		}
	}

	h := proxy.NewUpgradeAwareHandler(run.target, run.rt, false, false, proxyResponder{})
	h.UpgradeTransport = run.upgrade
	h.UseRequestLocation = true
	h.UseLocationHost = true
	sw := &statusWriter{ResponseWriter: w}
	start := time.Now()
	root, _, _ := strings.Cut(apiPath, "/")
	if run.mask != nil && entry.Resource != "" && !httpstream.IsUpgradeRequest(r) {
		serveMasked(sw, r, h, run.mask)
	} else if entry.Resource == "" && (root == "api" || root == "apis") && !httpstream.IsUpgradeRequest(r) {
		serveDiscovery(sw, r, h)
	} else {
		h.ServeHTTP(sw, r)
	}
	entry.Ms = time.Since(start).Milliseconds()
	switch {
	case sw.status != 0:
		entry.Status = sw.status
		entry.Echoed = sw.Header().Get(accesstrail.HeaderAuditID) == id
	case httpstream.IsUpgradeRequest(r):
		entry.Status = http.StatusSwitchingProtocols // the backend answered on the hijacked connection
	}
	// kubectl's discovery reads (/api, /apis, /openapi) are not the tool's requests.
	if entry.Resource != "" {
		run.recorder.Add(entry)
	}
}

// refusalWordsMax bounds the words of a refused resource-list read that are passed on.
const refusalWordsMax = 2048

// serveDiscovery passes a read of the resource list on, a refusal as the words of its Status in plain text: client-go
// drops a refusal's body there unless it is text, and kubectl then said "Forbidden: unknown".
func serveDiscovery(w http.ResponseWriter, r *http.Request, h http.Handler) {
	a := &refusedAnswer{ResponseWriter: w}
	h.ServeHTTP(a, r)
	if !a.refused {
		return
	}
	body := a.body.Bytes()
	var status struct{ Kind, Message string }
	if w.Header().Get("Content-Encoding") == "" && json.Unmarshal(body, &status) == nil && status.Kind == "Status" && status.Message != "" {
		said := response.Public(errors.New(status.Message))
		body = []byte(said[:min(len(said), refusalWordsMax)])
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusForbidden)
	_, _ = w.Write(body)
}

// refusedAnswer holds a 403 back, at most 64 KiB of it; every other answer goes straight through.
type refusedAnswer struct {
	http.ResponseWriter
	refused bool
	body    bytes.Buffer
}

func (a *refusedAnswer) WriteHeader(code int) {
	if a.refused = code == http.StatusForbidden; !a.refused {
		a.ResponseWriter.WriteHeader(code)
	}
}

func (a *refusedAnswer) Write(b []byte) (int, error) {
	if !a.refused {
		return a.ResponseWriter.Write(b)
	}
	a.body.Write(b[:min(len(b), 64<<10-a.body.Len())])
	return len(b), nil
}

// Flush sends nothing of a held refusal: its headers are not written yet.
func (a *refusedAnswer) Flush() {
	if f, ok := a.ResponseWriter.(http.Flusher); ok && !a.refused {
		f.Flush()
	}
}

// maskOne: one answer is masked at a time. Each run holds the answer it has received while it waits.
var maskOne sync.Mutex

// serveMasked asks the API server for JSON, holds the whole answer and passes it on masked. An answer past
// computedBodyMax, or one that is not JSON and no failure, is not passed on.
func serveMasked(w http.ResponseWriter, r *http.Request, h http.Handler, mask func([]byte) ([]byte, bool)) {
	r.Header.Set("Accept", "application/json")
	r.Header.Del("Accept-Encoding") // the transport asks for and undoes its own
	held := &heldAnswer{header: http.Header{}}
	h.ServeHTTP(held, r)
	if held.status == 0 {
		held.status = http.StatusOK
	}
	maskOne.Lock()
	defer maskOne.Unlock()
	if held.past {
		http.Error(w, "kubeast proxy: the answer is too large to mask; narrow it with a namespace or a selector (for a sorted table, also leave out sort_by)", http.StatusBadGateway)
		return
	}
	body, ok := mask(held.body.Bytes())
	if !ok {
		if held.status < http.StatusBadRequest {
			http.Error(w, "kubeast proxy: the answer could not be masked, since it is not JSON", http.StatusBadGateway)
			return
		}
		body = []byte(http.StatusText(held.status))
	}
	body = encodeBinaryMasks(body)
	for k, v := range held.header {
		w.Header()[k] = v
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(held.status)
	_, _ = w.Write(body)
}

// encodeBinaryMasks writes the mask of a binaryData value in base64, as the field is read: kubectl decodes it.
func encodeBinaryMasks(body []byte) []byte {
	if !bytes.Contains(body, []byte(`"binaryData"`)) || !bytes.Contains(body, []byte("<REDACTED")) {
		return body
	}
	var doc any
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	if dec.Decode(&doc) != nil {
		return body
	}
	var walk func(any)
	walk = func(v any) {
		switch t := v.(type) {
		case []any:
			for _, e := range t {
				walk(e)
			}
		case map[string]any:
			if data, ok := t["binaryData"].(map[string]any); ok {
				for k, value := range data {
					if s, ok := value.(string); ok && strings.HasPrefix(s, "<REDACTED") {
						data[k] = base64.StdEncoding.EncodeToString([]byte(s))
					}
				}
			}
			for _, e := range t {
				walk(e)
			}
		}
	}
	walk(doc)
	out, err := json.Marshal(doc)
	if err != nil {
		return body
	}
	return out
}

// heldAnswer keeps an answer up to computedBodyMax; past it the rest is dropped and past is set.
type heldAnswer struct {
	header http.Header
	body   bytes.Buffer
	status int
	past   bool
}

func (a *heldAnswer) Header() http.Header { return a.header }

func (a *heldAnswer) WriteHeader(code int) {
	if a.status == 0 {
		a.status = code
	}
}

func (a *heldAnswer) Write(b []byte) (int, error) {
	if a.body.Len()+len(b) > computedBodyMax {
		a.past = true
		a.body.Reset()
	}
	if !a.past {
		a.body.Write(b)
	}
	return len(b), nil
}

type proxyResponder struct{}

func (proxyResponder) Error(w http.ResponseWriter, _ *http.Request, err error) {
	http.Error(w, "kubeast proxy: "+response.Public(err), http.StatusBadGateway)
}

// statusWriter keeps the status the backend answered with; an upgraded
// connection is hijacked and leaves it 0.
type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusWriter) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	return s.ResponseWriter.Write(b)
}

func (s *statusWriter) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (s *statusWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hj, ok := s.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, fmt.Errorf("response writer cannot hijack")
	}
	return hj.Hijack()
}

func (s *statusWriter) Unwrap() http.ResponseWriter { return s.ResponseWriter }
