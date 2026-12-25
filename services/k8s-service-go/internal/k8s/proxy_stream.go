package k8s

import (
	"context"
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
