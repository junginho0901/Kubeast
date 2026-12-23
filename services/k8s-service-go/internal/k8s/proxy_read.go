package k8s

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/proxypath"
	"github.com/junginho0901/kubeast/services/pkg/response"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
)

var errNoProxyClient = errors.New("no REST client for this cluster's Service proxy")

// proxyClient is cs's REST client for one read of a Service through the cluster's API server proxy: the same server,
// request rate and transports (the person and the record of the request's calls go with it as before), on a copy of
// its http.Client that follows a redirect only by proxypath.Follow.
func proxyClient(cs kubernetes.Interface) (*rest.RESTClient, error) {
	if cs == nil {
		return nil, errNoProxyClient
	}
	rc, ok := cs.CoreV1().RESTClient().(*rest.RESTClient)
	if !ok || rc == nil {
		return nil, errNoProxyClient
	}
	var hc http.Client
	if rc.Client != nil {
		hc = *rc.Client
	}
	hc.CheckRedirect = proxypath.Follow
	gv := corev1.SchemeGroupVersion
	// AbsPath with no segment is the server URL as the client holds it, its path included
	return rest.NewRESTClient(rc.Get().AbsPath().URL(), "", rest.ClientContentConfig{
		GroupVersion: gv,
		Negotiator:   runtime.NewClientNegotiator(rest.CodecFactoryForGeneratedClient(scheme.Scheme, scheme.Codecs).WithoutConversion(), gv),
	}, rc.GetRateLimiter(), &hc)
}

// proxyClientCtx is proxyClient of the ctx cluster's clientset.
func (s *Service) proxyClientCtx(ctx context.Context) (*rest.RESTClient, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNoProxyClient
	}
	return proxyClient(cs)
}

// proxyAnswer is a read of a Service through the API server proxy as it came back.
type proxyAnswer struct {
	body []byte
	// code is a failed answer's status, 0 for no answer
	code int
	// cluster: the failed answer is the API server's own (a Kubernetes Status, proxypath.APIServerAnswer), and err
	// the StatusError it wrote; otherwise err is client-go's for the Service's answer, or for none
	cluster bool
	err     error
}

// proxyGet sends req, made on a proxyClient. DoRaw, not Do: a redirect the client did not follow comes back as the
// error alone, where Do would read the closed body of the redirect's answer and log it.
func proxyGet(ctx context.Context, req *rest.Request) proxyAnswer {
	body, err := req.DoRaw(ctx)
	if err == nil {
		return proxyAnswer{body: body}
	}
	return failedProxyAnswer(body, err)
}

// failedProxyAnswer classifies a read that failed with err and body (the failed answer's start, nil for none).
func failedProxyAnswer(body []byte, err error) proxyAnswer {
	a := proxyAnswer{body: body, err: err}
	var st apierrors.APIStatus
	if errors.As(err, &st) {
		a.code = int(st.Status().Code)
	}
	if a.code != 0 {
		if serr, ok := proxypath.APIServerAnswer(a.code, body); ok {
			a.cluster, a.err = true, serr
		}
	}
	return a
}

// storeOwnAuth says the answer is a 401 or 403 the Service wrote itself (an authenticating proxy in front of it): the
// store not answering this read, not the person's sign-in failing or the cluster refusing them.
func (a proxyAnswer) storeOwnAuth() bool {
	return !a.cluster && (a.code == http.StatusUnauthorized || a.code == http.StatusForbidden)
}

// clusterRefusal says the API server itself answered 401 or 403: the person may not read the Service this way.
func (a proxyAnswer) clusterRefusal() bool {
	return a.cluster && (a.code == http.StatusUnauthorized || a.code == http.StatusForbidden)
}

// bodyText is the start of a failed answer's body, for a message: the store's addresses hidden before the text is cut.
func (a proxyAnswer) bodyText() string {
	return storeBody(a.body, 200)
}

// storeBody is the start of a store's failed answer for a message: response.Answer on the first 1 KiB, then cut to
// limit bytes, so an address at the cut is not left half hidden.
func storeBody(body []byte, limit int) string {
	text := response.Answer(strings.TrimSpace(string(body[:min(len(body), 1024)])))
	if len(text) > limit {
		text = strings.ToValidUTF8(text[:limit], "")
	}
	return text
}

// storeAnswerErr is an error whose text a store wrote (client-go put the store's answer into the API server's error), with
// that text's addresses hidden, and the error itself still reachable (errors.Is and errors.As see err).
type storeAnswerErr struct {
	err  error
	text string
}

func (e *storeAnswerErr) Error() string { return e.text }
func (e *storeAnswerErr) Unwrap() error { return e.err }

// storeErr is a.err as a caller reads it: when the store wrote the answer (not the API server itself), its text with
// addresses hidden; the API server's own words stay as they are. A call that got no answer (code 0: a dial, a timeout)
// stays as it is too: no store wrote anything, the status is read from its words (isClusterUnreachable), and what leaves
// the service goes through response.Public.
func (a proxyAnswer) storeErr() error {
	if a.err == nil || a.cluster || a.code == 0 {
		return a.err
	}
	return &storeAnswerErr{err: a.err, text: response.Answer(a.err.Error())}
}
