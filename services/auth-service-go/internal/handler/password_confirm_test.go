package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// counts stands in for password_confirm_failures: one call counts both rows or neither, as the transaction does (the
// statements themselves are held by the repository's Postgres test).
type counts struct {
	mu      sync.Mutex
	signIn  map[int64]int
	account int
	ended   []int64
}

func (c *counts) CountPasswordConfirm(_ context.Context, _ string, authTime int64) (repository.PasswordConfirmCount, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.signIn[authTime] >= repository.PasswordConfirmSignInMax {
		return repository.PasswordConfirmCount{SignInEnded: true}, nil
	}
	if c.account >= repository.PasswordConfirmAccountMax {
		return repository.PasswordConfirmCount{Closed: true, RetryAt: time.Now().Add(time.Hour)}, nil
	}
	c.signIn[authTime]++
	c.account++
	return repository.PasswordConfirmCount{SignIn: c.signIn[authTime], Account: c.account}, nil
}

func (c *counts) ClearPasswordConfirm(_ context.Context, _ string, authTime int64) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.signIn, authTime)
	c.account = 0
	return nil
}

func (c *counts) EndSignIn(_ context.Context, _ string, authTime int64) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ended = append(c.ended, authTime)
	return nil
}

type lockedAudit struct {
	audit.Store
	mu sync.Mutex
}

func (s *lockedAudit) Write(context.Context, audit.Record) (int64, error) { return 1, nil }

// guessTogether sends n wrong passwords of one sign-in at the same moment and answers how many hashes were compared and
// the reasons answered.
func guessTogether(store *counts, n int) (int, map[string]int) {
	var mu sync.Mutex
	compared := 0
	reasons := map[string]int{}
	h := &AuthHandler{auditStore: &lockedAudit{}, confirms: store, verify: func(string, string) bool {
		mu.Lock()
		defer mu.Unlock()
		compared++
		return false
	}}
	var wg sync.WaitGroup
	start := make(chan struct{})
	for range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			w := httptest.NewRecorder()
			r := httptest.NewRequest(http.MethodPost, "/", nil)
			h.confirmPassword(w, r, auth.TokenPayload{UserID: "u", AuthTime: 100}, &model.User{ID: "u"}, "guess", "user.password.change")
			var body struct{ Reason string }
			_ = json.Unmarshal(w.Body.Bytes(), &body)
			mu.Lock()
			defer mu.Unlock()
			reasons[body.Reason]++
		}()
	}
	close(start)
	wg.Wait()
	return compared, reasons
}

func TestWrongPasswordsSentTogetherAreComparedNoMoreThanTheSignInsTries(t *testing.T) {
	store := &counts{signIn: map[int64]int{}}
	compared, reasons := guessTogether(store, 100)
	if compared != 5 || store.account != 5 {
		t.Fatalf("compared %d, the account counted %d; want 5 and 5 (%v)", compared, store.account, reasons)
	}
	if reasons["password_mismatch"] != 4 || reasons["sign_in_ended"] != 96 || len(store.ended) == 0 {
		t.Errorf("reasons %v, ended %v", reasons, store.ended)
	}
}

func TestWrongPasswordsSentTogetherTakeOnlyTheAccountsLastTry(t *testing.T) {
	store := &counts{signIn: map[int64]int{}, account: 19}
	compared, reasons := guessTogether(store, 50)
	if compared != 1 || reasons["password_confirm_closed"] != 49 {
		t.Fatalf("compared %d, reasons %v; want one comparison and the rest closed", compared, reasons)
	}
}

func TestTheRightPasswordAfterWrongOnesEmptiesBothCounts(t *testing.T) {
	store := &counts{signIn: map[int64]int{}}
	h := &AuthHandler{auditStore: &lockedAudit{}, confirms: store, verify: func(password, _ string) bool { return password == "right" }}
	confirm := func(password string) bool {
		return h.confirmPassword(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/", nil),
			auth.TokenPayload{UserID: "u", AuthTime: 100}, &model.User{ID: "u"}, password, "user.password.change")
	}
	for range 4 {
		if confirm("wrong") {
			t.Fatal("a wrong password was taken")
		}
	}
	if !confirm("right") || len(store.signIn) != 0 || store.account != 0 || len(store.ended) != 0 {
		t.Fatalf("sign-ins %v, account %d, ended %v; want the right one taken and nothing left", store.signIn, store.account, store.ended)
	}
}

func TestAConfirmationOfATokenOfNoSignInIsRefused(t *testing.T) {
	for name, payload := range map[string]auth.TokenPayload{
		"no sign-in time":         {UserID: "u"},
		"an API key or a grant's": {UserID: "u", AuthTime: 100, APIKeyID: "k"},
		"a system token":          {UserID: "u", AuthTime: 100, System: "investigator"},
	} {
		t.Run(name, func(t *testing.T) {
			store := &counts{signIn: map[int64]int{}}
			h := &AuthHandler{confirms: store, verify: func(string, string) bool { t.Error("compared"); return true }}
			w := httptest.NewRecorder()
			if h.confirmPassword(w, httptest.NewRequest(http.MethodPost, "/", nil), payload, &model.User{ID: "u"}, "p", "a") || w.Code != http.StatusForbidden || store.account != 0 {
				t.Fatalf("%d %s, account %d", w.Code, w.Body.String(), store.account)
			}
		})
	}
}
