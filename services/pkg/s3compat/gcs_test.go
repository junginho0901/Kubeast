package s3compat

import (
	"context"
	"net/http"
	"net/url"
	"testing"

	"github.com/aws/smithy-go/middleware"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

func TestIsGCSEndpoint(t *testing.T) {
	for endpoint, want := range map[string]bool{
		"https://storage.googleapis.com":             true,
		"https://storage.googleapis.com/":            true,
		"HTTPS://Storage.GoogleAPIs.com:443":         true,
		"https://audit.storage.googleapis.com":       true,
		"":                                           false,
		"https://s3.us-west-2.amazonaws.com":         false,
		"https://0123abcd.r2.cloudflarestorage.com":  false,
		"http://minio.kubeast.svc:9000":              false,
		"https://storage.googleapis.com.example.com": false,
		"https://mystorage.googleapis.com":           false,
		"https://example.com/storage.googleapis.com": false,
	} {
		if got := IsGCSEndpoint(endpoint); got != want {
			t.Errorf("IsGCSEndpoint(%q) = %v, want %v", endpoint, got, want)
		}
	}
}

func TestWithoutQueryParam(t *testing.T) {
	for raw, want := range map[string]string{
		"":                           "",
		"x-id=PutObject":             "",
		"tagging&x-id=GetObject":     "tagging",
		"a=1%202&x-id=Get&b=c+d":     "a=1%202&b=c+d",
		"x-idx=1&x-id=Put&prefix=x-": "x-idx=1&prefix=x-",
	} {
		if got := withoutQueryParam(raw, "x-id"); got != want {
			t.Errorf("withoutQueryParam(%q) = %q, want %q", raw, got, want)
		}
	}
}

// Around the signing step the steps take Accept-Encoding out and put it back as it was, and drop x-id.
func TestGCSRequestStepsAroundSigning(t *testing.T) {
	stack := middleware.NewStack("test", func() any {
		r := smithyhttp.NewStackRequest().(*smithyhttp.Request)
		r.URL = &url.URL{Scheme: "https", Host: "storage.googleapis.com", Path: "/b/k", RawQuery: "x-id=PutObject&tagging"}
		r.Header.Set("Accept-Encoding", "identity")
		return r
	})
	var atSigning http.Header
	var atSigningQuery string
	if err := stack.Finalize.Add(middleware.FinalizeMiddlewareFunc("Signing", func(ctx context.Context, in middleware.FinalizeInput, next middleware.FinalizeHandler) (middleware.FinalizeOutput, middleware.Metadata, error) {
		req := in.Request.(*smithyhttp.Request)
		atSigning, atSigningQuery = req.Header.Clone(), req.URL.RawQuery
		return next.HandleFinalize(ctx, in)
	}), middleware.After); err != nil {
		t.Fatal(err)
	}
	if err := GCSRequestSteps(stack); err != nil {
		t.Fatal(err)
	}
	var sent *smithyhttp.Request
	handler := middleware.DecorateHandler(middleware.HandlerFunc(func(_ context.Context, in any) (any, middleware.Metadata, error) {
		sent = in.(*smithyhttp.Request)
		return nil, middleware.Metadata{}, nil
	}), stack)
	if _, _, err := handler.Handle(context.Background(), struct{}{}); err != nil {
		t.Fatal(err)
	}
	if atSigning.Get("Accept-Encoding") != "" || atSigningQuery != "tagging" {
		t.Errorf("at signing: Accept-Encoding %q, query %q; want none and tagging", atSigning.Get("Accept-Encoding"), atSigningQuery)
	}
	if sent.Header.Get("Accept-Encoding") != "identity" || sent.URL.RawQuery != "tagging" {
		t.Errorf("sent: Accept-Encoding %q, query %q; want identity and tagging", sent.Header.Get("Accept-Encoding"), sent.URL.RawQuery)
	}
}
