package helm

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"
)

// sayVersionRefusal is cfg whose refused GET /version keeps the API server's words. Helm asks it first ("is the cluster
// reachable") and client-go reads that answer's JSON Status as "unknown", so a person Kubeast may not impersonate read
// "Kubernetes cluster unreachable: unknown". A plain-text answer is one client-go quotes.
func sayVersionRefusal(cfg *rest.Config) *rest.Config {
	cfg = rest.CopyConfig(cfg)
	cfg.Wrap(func(next http.RoundTripper) http.RoundTripper { return versionRefusal{next} })
	return cfg
}

// Refusal is err as a screen says it: Helm starts every failed reachability check with "cluster unreachable", which a
// refusal is not. What a caller put before it ("list releases: ") and the error under it stay.
func Refusal(err error) error {
	if apierrors.IsForbidden(err) {
		if before, why, ok := strings.Cut(err.Error(), "Kubernetes cluster unreachable: "); ok {
			return refused{before + why, err}
		}
	}
	return err
}

type refused struct {
	why string
	err error
}

func (r refused) Error() string { return r.why }
func (r refused) Unwrap() error { return r.err }

type versionRefusal struct{ next http.RoundTripper }

func (v versionRefusal) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := v.next.RoundTrip(req)
	if err != nil || resp.StatusCode != http.StatusForbidden || !strings.HasSuffix(req.URL.Path, "/version") {
		return resp, err
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	_ = resp.Body.Close()
	if err != nil {
		return nil, err
	}
	var status metav1.Status
	if json.Unmarshal(body, &status) == nil && status.Kind == "Status" && status.Message != "" {
		body = []byte(status.Message)
		resp.Header.Set("Content-Type", "text/plain")
		resp.Header.Del("Content-Length")
	}
	resp.Body, resp.ContentLength = io.NopCloser(bytes.NewReader(body)), int64(len(body))
	return resp, nil
}

// WrappedRoundTripper lets client-go reach the transport under this one (upgrades, cancellation).
func (v versionRefusal) WrappedRoundTripper() http.RoundTripper { return v.next }
