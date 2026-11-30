package auditsink

import (
	"strings"
	"testing"
)

// The region an audit sink at Google Cloud Storage signs with: none set signs as us-east-1, "auto" as auto, another
// value as itself (docs/security-audit.md: the region can stay empty or be auto). Proves which credential scope
// Kubeast sends in each case, offline. What no fake can show: which scope GCS takes — its interoperability page's AWS
// SDK example uses "auto" and names no rule — and whether GCS accepts these signatures at all; that needs a real
// bucket and HMAC key.
func TestGCSSinkSignsWithTheRegionItIsGiven(t *testing.T) {
	isolateAWSConfig(t)
	for region, want := range map[string]string{"": "us-east-1", "auto": "auto", "europe-west3": "europe-west3"} {
		t.Run("region "+region, func(t *testing.T) {
			cfg := S3Config{Bucket: "audit", Prefix: "kubeast", Endpoint: "https://storage.googleapis.com", Region: region}
			sc := SinkConfig{Name: "gcs", Type: "s3", S3: cfg, secrets: map[string]string{"accessKeyId": "GOOG1EXAMPLE", "secretAccessKey": "SK"}}
			wire := wireRequests(t, sc, false)
			if len(wire) != 3 {
				t.Fatalf("want 3 requests, got %d", len(wire))
			}
			scope := "Credential=GOOG1EXAMPLE/" + fixedSigningTime.Format("20060102") + "/" + want + "/s3/aws4_request"
			for i := range wire {
				if auth := parseWire(t, wire[i], cfg.Endpoint).Header.Get("Authorization"); !strings.Contains(auth, scope) {
					t.Errorf("request %d signs %q, want the scope %q", i, auth, scope)
				}
			}
		})
	}
}
