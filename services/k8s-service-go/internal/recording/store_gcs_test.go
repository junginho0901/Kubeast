package recording

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go/middleware"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

// The recording store's requests to any endpoint other than Google Cloud
// Storage are the bytes the client made before GCS endpoints got their own steps.
func TestRecordingRequestsOutsideGCSAreUnchanged(t *testing.T) {
	isolateAWSConfig(t)
	for _, tc := range []struct {
		name string
		cfg  S3Config
	}{
		{"aws s3", S3Config{Bucket: "rec", Prefix: "sessions/", Region: "us-west-2"}},
		{"aws s3 with sse-kms", S3Config{Bucket: "rec", Region: "us-west-2", SSE: "aws:kms", KMSKeyID: "alias/rec"}},
		{"aws s3 endpoint", S3Config{Bucket: "rec", Region: "eu-central-1", Endpoint: "https://s3.eu-central-1.amazonaws.com"}},
		{"cloudflare r2", S3Config{Bucket: "rec", Region: "auto", Endpoint: "https://0123abcd.r2.cloudflarestorage.com"}},
		{"minio", S3Config{Bucket: "rec", Endpoint: "http://minio.kubeast.svc:9000", ForcePathStyle: true}},
		{"other store", S3Config{Bucket: "rec", Prefix: "/k/", Endpoint: "https://objects.example.internal", ForcePathStyle: true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := recordingWire(t, tc.cfg, false)
			before := recordingWire(t, tc.cfg, true)
			if len(now) != 2 || len(before) != 2 {
				t.Fatalf("want 2 requests each, got %d and %d", len(now), len(before))
			}
			for i := range now {
				if !bytes.Equal(now[i], before[i]) {
					t.Errorf("request %d differs\nnow:    %q\nbefore: %q", i, now[i], before[i])
				}
				req := parseWire(t, now[i], tc.cfg.Endpoint)
				if !req.URL.Query().Has("x-id") || !strings.Contains(signedHeaders(req), "accept-encoding") {
					t.Errorf("request %d lost x-id or the signed Accept-Encoding: %q", i, now[i])
				}
			}
		})
	}
}

// For Google Cloud Storage, a part's upload and its read for a replay send
// Accept-Encoding unsigned and no x-id, so the signature covers the request as
// GCS reads it (aws/aws-sdk-go-v2#1816), as the audit S3 sink does.
func TestRecordingRequestsToGCSLeaveAcceptEncodingUnsignedAndDropXID(t *testing.T) {
	isolateAWSConfig(t)
	for _, pathStyle := range []bool{false, true} {
		t.Run(fmt.Sprintf("path style %v", pathStyle), func(t *testing.T) {
			cfg := S3Config{Bucket: "rec", Prefix: "sessions/", Endpoint: "https://storage.googleapis.com", ForcePathStyle: pathStyle}
			now := recordingWire(t, cfg, false)
			before := recordingWire(t, cfg, true)
			if len(now) != 2 || len(before) != 2 {
				t.Fatalf("want 2 requests each, got %d and %d", len(now), len(before))
			}
			for i := range now {
				old := parseWire(t, before[i], cfg.Endpoint)
				if !old.URL.Query().Has("x-id") || !strings.Contains(signedHeaders(old), "accept-encoding") {
					t.Fatalf("request %d: the client without the GCS steps no longer shows what GCS refuses: %q", i, before[i])
				}
				req := parseWire(t, now[i], cfg.Endpoint)
				if req.URL.Query().Has("x-id") {
					t.Errorf("request %d still has x-id: %s", i, req.URL)
				}
				if got := req.Header.Get("Accept-Encoding"); got != "identity" {
					t.Errorf("request %d Accept-Encoding = %q, want it still sent as identity", i, got)
				}
				if strings.Contains(signedHeaders(req), "accept-encoding") {
					t.Errorf("request %d signs Accept-Encoding: %s", i, req.Header.Get("Authorization"))
				}
				if want := resign(t, req, "GOOG1EXAMPLE", "SK"); req.Header.Get("Authorization") != want {
					t.Errorf("request %d signature does not cover the request as sent without Accept-Encoding\ngot:  %s\nwant: %s", i, req.Header.Get("Authorization"), want)
				}
			}
		})
	}
}

// isolateAWSConfig keeps the laptop's or runner's AWS settings out of the client.
func isolateAWSConfig(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("AWS_CONFIG_FILE", filepath.Join(dir, "config"))
	t.Setenv("AWS_SHARED_CREDENTIALS_FILE", filepath.Join(dir, "credentials"))
	for _, k := range []string{"AWS_PROFILE", "AWS_DEFAULT_PROFILE", "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_ENDPOINT_URL", "AWS_ENDPOINT_URL_S3",
		"AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_REQUEST_CHECKSUM_CALCULATION", "AWS_RESPONSE_CHECKSUM_VALIDATION"} {
		t.Setenv(k, "")
	}
}

// keyDir is a recording Secret mount holding an HMAC key pair.
func keyDir(t *testing.T, id, key string) string {
	t.Helper()
	dir := t.TempDir()
	for name, v := range map[string]string{"accessKeyId": id, "secretAccessKey": key} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(v), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// legacyRecordingClient is the client newS3Store made before GCS endpoints got their own steps.
func legacyRecordingClient(t *testing.T, c S3Config, id, key string) *s3.Client {
	t.Helper()
	opts := []func(*awsconfig.LoadOptions) error{
		awsconfig.WithRequestChecksumCalculation(aws.RequestChecksumCalculationWhenRequired),
		awsconfig.WithResponseChecksumValidation(aws.ResponseChecksumValidationWhenRequired),
	}
	if c.Region != "" {
		opts = append(opts, awsconfig.WithRegion(c.Region))
	} else if c.Endpoint != "" {
		opts = append(opts, awsconfig.WithRegion("us-east-1"))
	}
	opts = append(opts, awsconfig.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(id, key, "")))
	awsCfg, err := awsconfig.LoadDefaultConfig(context.Background(), opts...)
	if err != nil {
		t.Fatal(err)
	}
	return s3.NewFromConfig(awsCfg, func(o *s3.Options) {
		if c.Endpoint != "" {
			o.BaseEndpoint = aws.String(c.Endpoint)
		}
		o.UsePathStyle = c.ForcePathStyle
	})
}

var fixedSigningTime = time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC)

type fixedTimeSigner struct{ next s3.HTTPSignerV4 }

func (f fixedTimeSigner) SignHTTP(ctx context.Context, creds aws.Credentials, r *http.Request, payloadHash, service, region string, _ time.Time, optFns ...func(*v4.SignerOptions)) error {
	return f.next.SignHTTP(ctx, creds, r, payloadHash, service, region, fixedSigningTime, optFns...)
}

// wireCapture answers every request with 200 and keeps the bytes the client
// would have written to the connection.
type wireCapture struct {
	reqs [][]byte
	body []byte
}

func (c *wireCapture) Do(r *http.Request) (*http.Response, error) {
	dump, err := httputil.DumpRequestOut(r, true)
	if err != nil {
		return nil, err
	}
	c.reqs = append(c.reqs, dump)
	return &http.Response{StatusCode: 200, Status: "200 OK", Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: http.Header{"Content-Length": {fmt.Sprint(len(c.body))}}, ContentLength: int64(len(c.body)),
		Body: io.NopCloser(bytes.NewReader(c.body)), Request: r}, nil
}

// recordingWire uploads a part and reads it back through the store newS3Store
// builds for c (legacy: through the client it made before) and returns the
// requests as written. Only the clock, the invocation id and the connection
// are fixed, the same for both clients.
func recordingWire(t *testing.T, c S3Config, legacy bool) [][]byte {
	t.Helper()
	const id, key = "GOOG1EXAMPLE", "SK"
	store, err := newS3Store(c, keyDir(t, id, key))
	if err != nil {
		t.Fatal(err)
	}
	client := store.client
	if legacy {
		client = legacyRecordingClient(t, c, id, key)
	}
	part := []byte("{\"version\":2,\"width\":80,\"height\":24}\n[0.1,\"o\",\"$ \"]\n")
	capture := &wireCapture{body: part}
	store.client = s3.New(client.Options(), func(o *s3.Options) {
		o.HTTPClient = capture
		o.HTTPSignerV4 = fixedTimeSigner{o.HTTPSignerV4}
		o.AuthSchemes = nil // made again around the signer above
		o.APIOptions = append(o.APIOptions, func(stack *middleware.Stack) error {
			return stack.Build.Insert(middleware.BuildMiddlewareFunc("FixedInvocationID", func(ctx context.Context, in middleware.BuildInput, next middleware.BuildHandler) (middleware.BuildOutput, middleware.Metadata, error) {
				if req, ok := in.Request.(*smithyhttp.Request); ok {
					req.Header.Set("Amz-Sdk-Invocation-Id", "00000000-0000-4000-8000-000000000000")
				}
				return next.HandleBuild(ctx, in)
			}), "ClientRequestID", middleware.After)
		})
	})
	ctx := context.Background()
	location := store.Location(Meta{ID: "rec-1", Cluster: "prod", StartedAt: fixedSigningTime})
	if err := store.PutPart(ctx, location, 0, part); err != nil {
		t.Fatal(err)
	}
	got, err := store.GetPart(ctx, location, 0)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, part) {
		t.Fatalf("read back %q, want %q", got, part)
	}
	return capture.reqs
}

func parseWire(t *testing.T, wire []byte, endpoint string) *http.Request {
	t.Helper()
	req, err := http.ReadRequest(bufio.NewReader(bytes.NewReader(wire)))
	if err != nil {
		t.Fatal(err)
	}
	scheme := "https"
	if strings.HasPrefix(endpoint, "http://") {
		scheme = "http"
	}
	if req.URL, err = url.Parse(scheme + "://" + req.Host + req.RequestURI); err != nil {
		t.Fatal(err)
	}
	return req
}

func signedHeaders(req *http.Request) string {
	_, after, _ := strings.Cut(req.Header.Get("Authorization"), "SignedHeaders=")
	list, _, _ := strings.Cut(after, ",")
	return list
}

// resign signs req again, without Accept-Encoding, at the fixed time.
func resign(t *testing.T, sent *http.Request, id, key string) string {
	t.Helper()
	body, err := io.ReadAll(sent.Body)
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(sent.Method, sent.URL.String(), bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header = sent.Header.Clone()
	req.Header.Del("Authorization")
	req.Header.Del("Accept-Encoding")
	req.ContentLength = sent.ContentLength
	signer := v4.NewSigner(func(o *v4.SignerOptions) { o.DisableURIPathEscaping = true })
	creds := aws.Credentials{AccessKeyID: id, SecretAccessKey: key}
	if err := signer.SignHTTP(context.Background(), creds, req, sent.Header.Get("X-Amz-Content-Sha256"), "s3", "us-east-1", fixedSigningTime); err != nil {
		t.Fatal(err)
	}
	return req.Header.Get("Authorization")
}
