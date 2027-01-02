package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"sync"
	"testing"

	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/serializer"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// refusingAPIServer refuses every path, naming the account it was asked as.
func refusingAPIServer(t *testing.T, contentType string, body func(user string) string) *httptest.Server {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", contentType)
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, body(r.Header.Get("Impersonate-User")))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func refusalStatus(user string) string {
	b, _ := json.Marshal(map[string]any{"kind": "Status", "apiVersion": "v1", "status": "Failure", "reason": "Forbidden", "code": 403,
		"message": fmt.Sprintf("nodes is forbidden: User %q cannot list resource", user), "details": map[string]string{"name": "not-told"}})
	return string(b)
}

// discoveryRefusal is what client-go (the read its discovery makes first) makes of a refused first read of the resource list, through the proxy.
func discoveryRefusal(t *testing.T, p *kubeProxy, api, user string) string {
	path, done, err := p.prepare("prod", clusterKubeconfig(t, api), rest.ImpersonationConfig{UserName: user}, &accesstrail.Recorder{}, nil)
	if err != nil {
		t.Error(err)
		return ""
	}
	defer done()
	cfg, err := clientcmd.BuildConfigFromFlags("", path)
	if err != nil {
		t.Error(err)
		return ""
	}
	cfg.NegotiatedSerializer = serializer.NewCodecFactory(runtime.NewScheme()).WithoutConversion()
	client, err := rest.UnversionedRESTClientFor(cfg)
	if err != nil {
		t.Error(err)
		return ""
	}
	_, err = client.Get().AbsPath("/api").Do(context.Background()).Raw()
	if err == nil {
		t.Error("the refused read answered")
		return ""
	}
	return err.Error()
}

func TestKubeProxyKeepsTheWordsOfARefusedResourceList(t *testing.T) {
	p, err := startKubeProxy()
	if err != nil {
		t.Fatal(err)
	}
	api := refusingAPIServer(t, "application/json", refusalStatus)
	var wg sync.WaitGroup
	for i := range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			user := fmt.Sprintf("user-%d@example.com", i)
			want := fmt.Sprintf("nodes is forbidden: User %q cannot list resource", user)
			if got := discoveryRefusal(t, p, api.URL, user); got != want {
				t.Errorf("got %q, want %q", got, want)
			}
		}()
	}
	wg.Wait()

	long := refusingAPIServer(t, "application/json", func(string) string {
		return `{"kind":"Status","apiVersion":"v1","code":403,"message":"` + strings.Repeat("a", 10000) + `"}`
	})
	if got := discoveryRefusal(t, p, long.URL, "a@example.com"); len(got) != refusalWordsMax {
		t.Errorf("long message: %d bytes", len(got))
	}
	// what is no Status is not passed on as words
	other := refusingAPIServer(t, "application/json", func(string) string { return `{"token":"secret"}` })
	if got := discoveryRefusal(t, p, other.URL, "a@example.com"); strings.Contains(got, "secret") || !strings.Contains(got, "unknown") {
		t.Errorf("no Status: %q", got)
	}
}

func TestKubectlWithAnEmptyCacheSaysWhyItWasRefused(t *testing.T) {
	if _, err := exec.LookPath("kubectl"); err != nil {
		t.Skip("kubectl is not installed")
	}
	p, err := startKubeProxy()
	if err != nil {
		t.Fatal(err)
	}
	prevProxy, prevExec, prevImp := kubectlProxy, kubectlExec, impersonationEnabled
	kubectlProxy, impersonationEnabled = p, true
	defer func() { kubectlProxy, kubectlExec, impersonationEnabled = prevProxy, prevExec, prevImp }()
	kubectlExec = realKubectlExec // the words are kubectl's own
	api := refusingAPIServer(t, "application/json", refusalStatus)
	t.Setenv("KUBECACHEDIR", t.TempDir())
	ctx := withClusterID(withKubeconfigPath(context.Background(), clusterKubeconfig(t, api.URL)), "prod")
	ctx = auth.WithPayload(ctx, auth.TokenPayload{Email: "a@example.com", Roles: map[string]string{"prod": "Read"}})
	_, err = runKubectl(ctx, http.Header{}, "get", "nodes")
	f, ok := classifyKubectlFailure(err)
	if !ok || f.Status != "forbidden" || !strings.HasPrefix(f.Name, `nodes is forbidden: User "`) {
		t.Fatalf("classified %+v from %v", f, err)
	}
}
