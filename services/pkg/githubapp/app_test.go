package githubapp

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	appID        = "Iv23liTestClientID"
	installation = 42
)

var testKey = sync.OnceValue(func() *rsa.PrivateKey {
	k, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		panic(err)
	}
	return k
})

var write = map[string]string{"contents": "write", "pull_requests": "write"}

// fake is the token endpoint of an installation on the account "acme": the
// request names repositories without an owner, and the answer says acme/<name>.
type fake struct {
	app *App
	now time.Time

	mu     sync.Mutex
	bodies []string
	agents []string
	// omit leaves the repositories out of the answer; extra adds one more.
	omit, extra bool
	// hold, when set, keeps the answer to a body containing holdOn until closed.
	holdOn  string
	hold    chan struct{}
	holding chan struct{}
}

func newFake(t *testing.T) *fake {
	t.Helper()
	f := &fake{now: time.Date(2026, 11, 1, 7, 0, 0, 0, time.UTC)}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	f.app = &App{ID: appID, Key: testKey(), BaseURL: srv.URL, HTTP: srv.Client(), Now: func() time.Time { return f.now }}
	return f
}

func (f *fake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	body := string(raw)
	f.mu.Lock()
	f.bodies = append(f.bodies, body)
	f.agents = append(f.agents, r.Header.Get("User-Agent"))
	n, omit, extra, hold := len(f.bodies), f.omit, f.extra, f.hold
	if hold != nil && strings.Contains(body, f.holdOn) {
		f.holding <- struct{}{}
	} else {
		hold = nil
	}
	f.mu.Unlock()
	if hold != nil {
		<-hold
	}
	var asked struct{ Repositories []string }
	_ = json.Unmarshal(raw, &asked)
	answer := map[string]any{"token": fmt.Sprintf("ghs_test_%d", n), "expires_at": f.now.Add(time.Hour).Format(time.RFC3339)}
	if len(asked.Repositories) > 0 && !omit {
		var list []any
		for _, name := range asked.Repositories {
			list = append(list, map[string]any{"full_name": "acme/" + name})
		}
		if extra {
			list = append(list, map[string]any{"full_name": "acme/extra"})
		}
		answer["repositories"] = list
	}
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(answer)
}

func (f *fake) calls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.bodies)
}

func (f *fake) repoToken(t *testing.T, inst int64, repo string, permissions map[string]string) Token {
	t.Helper()
	tok, err := f.app.RepoToken(context.Background(), inst, repo, permissions)
	if err != nil {
		t.Fatalf("%d %s: %v", inst, repo, err)
	}
	return tok
}

func TestRepoTokenIsKeptPerInstallationRepositoryAndPermissions(t *testing.T) {
	f := newFake(t)
	// The app's own narrowing is for InstallationToken, not RepoToken.
	f.app.Permissions = map[string]string{"checks": "write"}
	web := f.repoToken(t, installation, "acme/web", write)
	if got := f.bodies[0]; got != `{"permissions":{"contents":"write","pull_requests":"write"},"repositories":["web"]}` {
		t.Errorf("token request body %s", got)
	}
	others := map[string]Token{
		"another repository":   f.repoToken(t, installation, "acme/api", write),
		"other permissions":    f.repoToken(t, installation, "acme/web", map[string]string{"contents": "read"}),
		"another installation": f.repoToken(t, 43, "acme/web", write),
	}
	for name, tok := range others {
		if tok == web {
			t.Errorf("%s got the same token", name)
		}
	}
	if again := f.repoToken(t, installation, "Acme/Web", write); again != web || f.calls() != 4 {
		t.Fatalf("the same repository asked again: %d calls", f.calls())
	}
	// GitHub answers with its own spelling of a name.
	f.repoToken(t, installation, "Acme/docs", write)
	f.now = f.now.Add(50*time.Minute + time.Second)
	if fresh := f.repoToken(t, installation, "acme/web", write); fresh == web || f.calls() != 6 {
		t.Fatalf("10 minutes before expiry: %d calls", f.calls())
	}
}

func TestForgetRepoDropsARefusedRepoToken(t *testing.T) {
	f := newFake(t)
	web, api := f.repoToken(t, installation, "acme/web", write), f.repoToken(t, installation, "acme/api", write)
	f.app.Forget(installation)
	if f.repoToken(t, installation, "acme/web", write) != web {
		t.Fatal("Forget reached the repository tokens")
	}
	f.app.ForgetRepo(installation, "Acme/Web", write)
	if f.repoToken(t, installation, "acme/web", write) == web {
		t.Fatal("after ForgetRepo: the refused token again")
	}
	if f.repoToken(t, installation, "acme/api", write) != api || f.calls() != 3 {
		t.Fatalf("ForgetRepo dropped another repository's token (%d calls)", f.calls())
	}
}

func TestRepoTokenRefusesAnAnswerForAnotherRepository(t *testing.T) {
	f := newFake(t)
	// The kept token of acme/web is not other/web's.
	f.repoToken(t, installation, "acme/web", write)
	for i := 2; i <= 3; i++ {
		tok, err := f.app.RepoToken(context.Background(), installation, "other/web", write)
		if !errors.Is(err, ErrRepoNotGranted) || tok.Value != "" {
			t.Fatalf("another owner's repository of the same name: %v, %v", tok, err)
		}
		if f.calls() != i {
			t.Fatalf("a refused token was kept (%d calls)", f.calls())
		}
	}
	f.extra = true
	if _, err := f.app.RepoToken(context.Background(), installation, "acme/api", write); !errors.Is(err, ErrRepoNotGranted) {
		t.Fatalf("an answer with one more repository: %v", err)
	}
	f.omit = true
	if _, err := f.app.RepoToken(context.Background(), installation, "acme/api", write); !errors.Is(err, ErrRepoNotGranted) {
		t.Fatalf("an answer without repositories: %v", err)
	}
}

func TestRepoTokensAskedAtTheSameTime(t *testing.T) {
	f := newFake(t)
	var wg sync.WaitGroup
	for i := range 64 {
		wg.Go(func() {
			repo := []string{"acme/web", "acme/api"}[i%2]
			if _, err := f.app.RepoToken(context.Background(), installation, repo, write); err != nil {
				t.Error(err)
			}
			f.app.ForgetRepo(installation, repo, write)
		})
	}
	wg.Wait()
}

func TestATokenIsNotPrintedWithItsValue(t *testing.T) {
	tok := Token{Value: "ghs_secret", ExpiresAt: time.Date(2026, 11, 1, 8, 0, 0, 0, time.UTC)}
	var out strings.Builder
	slog.New(slog.NewJSONHandler(&out, nil)).Info("token", "token", tok)
	if !strings.Contains(out.String(), `"token":"installation token (expires `) {
		t.Errorf("logged as %s", out.String())
	}
	slog.New(slog.NewTextHandler(&out, nil)).Info("token", "token", tok)
	marshalled, err := json.Marshal(tok)
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(&out, "%s %v %+v", marshalled, tok, tok)
	if strings.Contains(out.String(), tok.Value) {
		t.Errorf("the value shows: %s", out.String())
	}
}

func TestRepoTokenRefusedLocally(t *testing.T) {
	f := newFake(t)
	for _, bad := range []struct {
		inst int64
		repo string
	}{{0, "acme/web"}, {installation, "web"}, {installation, "acme/.."}, {installation, "acme/web/x"}} {
		if _, err := f.app.RepoToken(context.Background(), bad.inst, bad.repo, write); err == nil {
			t.Errorf("%d %q accepted", bad.inst, bad.repo)
		}
	}
	for _, none := range []map[string]string{nil, {}} {
		if _, err := f.app.RepoToken(context.Background(), installation, "acme/web", none); err == nil {
			t.Errorf("no permissions (%#v) accepted", none)
		}
	}
	if f.calls() != 0 {
		t.Errorf("refused requests reached GitHub (%d calls)", f.calls())
	}
}

func TestASlowTokenDoesNotHoldOtherRepositoryTokens(t *testing.T) {
	for name, slow := range map[string]func(*App) error{
		"a repository token": func(a *App) error {
			_, err := a.RepoToken(context.Background(), installation, "acme/slow", write)
			return err
		},
		"an installation token": func(a *App) error {
			a.Permissions = map[string]string{"checks": "write"}
			_, err := a.InstallationToken(context.Background(), installation)
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFake(t)
			f.repoToken(t, installation, "acme/kept", write)
			f.mu.Lock()
			f.holdOn, f.hold, f.holding = "slow", make(chan struct{}), make(chan struct{}, 1)
			if name == "an installation token" {
				f.holdOn = "checks"
			}
			f.mu.Unlock()
			release := sync.OnceFunc(func() { close(f.hold) })
			t.Cleanup(release)
			first := make(chan error, 1)
			go func() { first <- slow(f.app) }()
			<-f.holding
			others := make(chan error, 1)
			go func() {
				_, err1 := f.app.RepoToken(context.Background(), installation, "acme/kept", write)
				_, err2 := f.app.RepoToken(context.Background(), installation, "acme/web", write)
				others <- errors.Join(err1, err2)
			}()
			select {
			case err := <-others:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("other repositories waited for the slow token")
			}
			release()
			if err := <-first; err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestUserAgent(t *testing.T) {
	f := newFake(t)
	f.repoToken(t, installation, "acme/web", write)
	f.app.Agent = "kubeast-k8s-service"
	f.repoToken(t, installation, "acme/api", write)
	if got := strings.Join(f.agents, " "); got != "kubeast-ci-controller kubeast-k8s-service" {
		t.Errorf("User-Agent %q", got)
	}
}
