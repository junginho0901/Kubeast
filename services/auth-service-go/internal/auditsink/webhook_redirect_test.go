package auditsink

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// A redirect is a failed send: Go follows a 301, 302 or 303 as a GET without
// the body, whose 200 would count rows nobody received as sent, and a 307 or
// 308 would carry the signed rows to an address nobody configured.
func TestWebhookDoesNotFollowARedirect(t *testing.T) {
	const secret = "SECRETPART"
	for _, code := range []int{301, 302, 303, 307, 308} {
		t.Run(http.StatusText(code), func(t *testing.T) {
			var followed atomic.Int32
			target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { followed.Add(1) }))
			defer target.Close()
			front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, target.URL+"/hook/"+secret, code)
			}))
			defer front.Close()

			err := webhook(t, "json", front.URL+"/hook/"+secret, nil, nil).Send(context.Background(), sampleEvents())
			if err == nil {
				t.Fatal("a redirected send counted as sent")
			}
			if n := followed.Load(); n != 0 {
				t.Errorf("the redirect was followed %d times", n)
			}
			if !strings.Contains(err.Error(), "redirect") {
				t.Errorf("the error does not name the redirect: %v", err)
			}
			if strings.Contains(err.Error(), secret) {
				t.Errorf("error text holds the address: %v", err)
			}
		})
	}
}
