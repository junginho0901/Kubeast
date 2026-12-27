package ws

import "testing"

// A custom resource watch path's words are segments of the API server's path: "." and ".." are not words of one.
func TestCustomResourceWatchPathRefusesDotSegments(t *testing.T) {
	for _, path := range []string{"/apis/../v1/widgets", "/apis/a.example.com/../widgets", "/apis/a.example.com/v1/..", "/apis/a.example.com/v1/namespaces/shop/."} {
		if gvr, ok := customResourceGVR(path); ok {
			t.Errorf("%s: %v", path, gvr)
		}
	}
}
