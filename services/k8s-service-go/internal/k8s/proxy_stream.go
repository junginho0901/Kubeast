package k8s

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/proxypath"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/rest"
)

// maxFailedAnswerText is how much of a failed answer's text goes into its error (client-go's own limit).
const maxFailedAnswerText = 2048

// proxyStream is proxyGet that does not read a good answer: it gives the body to be read as it arrives. The request
// goes out on rc's http.Client (its redirect rule, the cluster's credential and the person's headers are that client's)
// after rc's rate limiter. A failed answer is read up to proxypath.MaxStatusBytes and classified as proxyGet does it.
// client-go's Request.Stream is not used: it drops a failed answer's body, and the body is what tells the API server's
// own Status from the Service's answer.
func proxyStream(ctx context.Context, rc *rest.RESTClient, req *rest.Request) (io.ReadCloser, proxyAnswer) {
	if rl := rc.GetRateLimiter(); rl != nil {
		if err := rl.Wait(ctx); err != nil {
			return nil, proxyAnswer{err: err}
		}
	}
	hr, err := http.NewRequestWithContext(ctx, http.MethodGet, req.URL().String(), nil)
	if err != nil {
		return nil, proxyAnswer{err: err}
	}
	hr.Header.Set("Accept", "application/json, */*")
	client := rc.Client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(hr)
	if err != nil {
		return nil, failedProxyAnswer(nil, err)
	}
	if resp.StatusCode >= http.StatusOK && resp.StatusCode <= http.StatusPartialContent {
		return resp.Body, proxyAnswer{code: resp.StatusCode}
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, proxypath.MaxStatusBytes+1))
	message := "unknown"
	if failedAnswerIsText(resp) {
		text := body
		if len(text) > maxFailedAnswerText {
			text = text[:maxFailedAnswerText]
		}
		message = strings.TrimSpace(string(text))
	}
	return nil, failedProxyAnswer(body, apierrors.NewGenericServerResponse(resp.StatusCode, http.MethodGet, schema.GroupResource{}, "", message, 0, true))
}

// maxPromAnswerBytes is the most of a metrics store's answer a read that takes it whole holds, after any decompression.
const maxPromAnswerBytes = 32 << 20

// maxExemplarAnswerBytes is the cap of an exemplar answer, a byte of which takes 12 of the heap: at 32 MiB one answer
// would be past the whole of the query pool's budget on a default pod.
const maxExemplarAnswerBytes = 16 << 20

var errPromAnswerTooLarge = errors.New("the metrics store's answer is too large to read")

// promAnswerCap is the most bytes read of the answer to promPath.
func promAnswerCap(promPath string) int64 {
	if strings.HasPrefix(promPath, "/api/v1/query_exemplars?") {
		return maxExemplarAnswerBytes
	}
	return maxPromAnswerBytes
}

// readPromBody reads r, the answer to promPath, to its end, and fails with errPromAnswerTooLarge once it is past the
// cap, where a cut answer would read as a broken one. Only a read of a query says what to do about it: the lists have
// no query, range or step to narrow.
func readPromBody(r io.Reader, promPath string) ([]byte, error) {
	limit := promAnswerCap(promPath)
	body, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err == nil && int64(len(body)) > limit {
		advice := ""
		if strings.HasPrefix(promPath, "/api/v1/query") {
			advice = ": narrow the query, or take a shorter range or a longer step"
		}
		return nil, fmt.Errorf("%w (over %d MiB)%s", errPromAnswerTooLarge, limit>>20, advice)
	}
	return body, err
}

// proxyGetBounded is proxyGet holding at most promPath's cap of a good answer; wrap, where given, sees what is read.
// A good answer past it fails with ErrPrometheusUpstream.
func proxyGetBounded(ctx context.Context, rc *rest.RESTClient, req *rest.Request, promPath string, wrap func(io.Reader) io.Reader) (proxyAnswer, error) {
	stream, a := proxyStream(ctx, rc, req)
	if a.err != nil {
		return a, nil
	}
	defer stream.Close()
	r := io.Reader(stream)
	if wrap != nil {
		r = wrap(r)
	}
	a.body, a.err = readPromBody(r, promPath)
	if errors.Is(a.err, errPromAnswerTooLarge) {
		return a, fmt.Errorf("%w: %w", ErrPrometheusUpstream, a.err)
	}
	return a, nil
}

// failedAnswerIsText is client-go's isTextResponse.
func failedAnswerIsText(resp *http.Response) bool {
	ct := resp.Header.Get("Content-Type")
	if ct == "" {
		return true
	}
	media, _, err := mime.ParseMediaType(ct)
	if err != nil {
		return false
	}
	return strings.HasPrefix(media, "text/")
}
