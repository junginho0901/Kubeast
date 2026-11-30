package recording

import (
	"strings"
	"testing"
)

// The region a recording store at Google Cloud Storage signs with: none set signs as us-east-1, "auto" as auto,
// another value as itself, as the audit S3 sink does. Proves which credential scope Kubeast sends for a part's upload
// and its read, offline. What no fake can show: which scope GCS takes and whether it accepts these signatures; that
// needs a real bucket and HMAC key.
func TestRecordingStoreAtGCSSignsWithTheRegionItIsGiven(t *testing.T) {
	isolateAWSConfig(t)
	for region, want := range map[string]string{"": "us-east-1", "auto": "auto", "europe-west3": "europe-west3"} {
		t.Run("region "+region, func(t *testing.T) {
			cfg := S3Config{Bucket: "rec", Prefix: "sessions/", Endpoint: "https://storage.googleapis.com", Region: region}
			wire := recordingWire(t, cfg, false)
			if len(wire) != 2 {
				t.Fatalf("want 2 requests, got %d", len(wire))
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
