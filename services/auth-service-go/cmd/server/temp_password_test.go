package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

const (
	ownPassword    = "my-own-long-phrase-42"
	replacesTemp   = "temp_password_set_at = NULL, temp_password_of = NULL"
	findsTemporary = "AND temp_password_set_at IS NOT NULL"
	rehashesTemp   = "CASE WHEN temp_password_of ="
	insertsAccount = "INSERT INTO auth_users"
)

func tempSettings(c *config.Config) {
	c.TempPasswordHours, c.DefaultAdminEmail, c.PasswordLogin, c.AuthCookieName = 72, "admin", "on", "kubeast.token"
}

// onTemporary is the account at email holding testPassword, temporary since setAt. markOf, when set, is the hash the
// mark was made of in place of the stored one.
func onTemporary(t *testing.T, email string, setAt time.Time, markOf string) pgRule {
	t.Helper()
	rule := signInAccount(t, email, "password")
	of := rule.rows[0][6].(string)
	if markOf != "" {
		of = markOf
	}
	rule.temp = []any{setAt.UTC().Format(pgTimestamp), model.PasswordMark(of)}
	return rule
}

func tempAPI(t *testing.T, rules ...pgRule) *authAPI {
	t.Helper()
	return newAuthAPIWith(t, pendingRequest{owner: "requester"}, tempSettings, append(rules, replacedAt(1))...)
}

// replacedAt answers the replacement of a temporary password with the token_version it wrote.
func replacedAt(version int) pgRule {
	return pgRule{match: findsTemporary, oids: []uint32{integerOID}, rows: [][]any{{version}}}
}

// accountByID is rule as the lookup by id reads it, which takes fewer columns than the one by address.
func accountByID(rule pgRule) pgRule {
	rule.match = "FROM auth_users u JOIN roles r ON r.id = u.role_id"
	rule.oids = []uint32{textOID, textOID, textOID, textOID, integerOID, textOID, textOID, integerOID, textOID, stampOID, stampOID, stampOID, stampOID, stampOID, booleanOID, stampOID}
	row := rule.rows[0]
	rule.rows = [][]any{append(append([]any{}, row[:11]...), row[13:]...)}
	return rule
}

// endsIn71To73Hours says whether an answer's temporary password has the 72 hours left.
func endsIn71To73Hours(end *time.Time) bool {
	return end != nil && time.Until(*end) > 71*time.Hour && time.Until(*end) < 73*time.Hour
}

func signInNew(api *authAPI, email, password, newPassword string) *httptest.ResponseRecorder {
	api.t.Helper()
	body := map[string]string{"email": email, "password": password}
	if newPassword != "" {
		body["new_password"] = newPassword
	}
	return api.raw("", http.MethodPost, "/api/v1/auth/login", jsonBody(api.t, body))
}

func refusalOf(t *testing.T, w *httptest.ResponseRecorder) model.LoginRefusal {
	t.Helper()
	var r model.LoginRefusal
	if err := json.Unmarshal(w.Body.Bytes(), &r); err != nil {
		t.Fatalf("%s: %v", w.Body.String(), err)
	}
	return r
}

func auditText(t *testing.T, store *recordedAudit) string {
	t.Helper()
	store.mu.Lock()
	defer store.mu.Unlock()
	raw, err := json.Marshal(store.rows)
	if err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	b.Write(raw)
	for _, r := range store.rows {
		b.Write(r.Before)
		b.Write(r.After)
		b.WriteString(r.Error)
	}
	return b.String()
}

func TestATemporaryPasswordOpensNoSession(t *testing.T) {
	api := tempAPI(t, onTemporary(t, "new@example.com", time.Now(), ""))
	w := signInNew(api, "new@example.com", testPassword, "")
	got := refusalOf(t, w)
	if w.Code != http.StatusForbidden || got.Code != "password_change_required" || got.MinLength != 12 || got.ExpiresAt == nil {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if until := time.Until(*got.ExpiresAt); until < 71*time.Hour || until > 73*time.Hour {
		t.Errorf("expires in %v, want 72 h", until)
	}
	if len(w.Result().Cookies()) != 0 || strings.Contains(w.Body.String(), "token") || api.db.ran(replacesTemp) {
		t.Errorf("cookies %v body %s", w.Result().Cookies(), w.Body.String())
	}
	if text := auditText(t, api.store); !strings.Contains(text, "password_change_required") || strings.Contains(text, testPassword) {
		t.Errorf("audit %s", text)
	}
}

func TestTheNewPasswordReplacesTheTemporaryOneThenSignsIn(t *testing.T) {
	var logs bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(before) })

	api := tempAPI(t, onTemporary(t, "new@example.com", time.Now(), ""))
	w := signInNew(api, "new@example.com", testPassword, ownPassword)
	if w.Code != http.StatusOK || !setsASession(w) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if statement := api.db.statement(replacesTemp); !strings.Contains(statement, "token_version = token_version + 1") || !strings.Contains(statement, "AND password_hash =") {
		t.Errorf("statement %q", statement)
	}
	text := auditText(t, api.store) + logs.String()
	for _, secret := range []string{testPassword, ownPassword} {
		if strings.Contains(text, secret) {
			t.Errorf("a password is in the audit rows or the log")
		}
	}
	if !strings.Contains(text, `"method":"sign_in"`) {
		t.Errorf("no user.password.change row by sign-in: %s", text)
	}
}

func TestANewPasswordThatIsRefused(t *testing.T) {
	for _, c := range []struct {
		name, newPassword, code string
		rules                   []pgRule
		status                  int
		session                 bool
	}{
		{"the temporary one again", testPassword, "password_unchanged", nil, http.StatusBadRequest, false},
		{"against the rules", "short", security.PasswordTooShort, nil, http.StatusBadRequest, false},
		{"reset again since it was read", ownPassword, "", []pgRule{{match: findsTemporary}}, http.StatusUnauthorized, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			api := tempAPI(t, append(c.rules, onTemporary(t, "new@example.com", time.Now(), ""))...)
			w := signInNew(api, "new@example.com", testPassword, c.newPassword)
			if w.Code != c.status || setsASession(w) != c.session || !strings.Contains(w.Body.String(), c.code) {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			if c.status == http.StatusBadRequest && api.db.ran(replacesTemp) {
				t.Error("written")
			}
		})
	}
	t.Run("the write fails", func(t *testing.T) {
		api := tempAPI(t, onTemporary(t, "new@example.com", time.Now(), ""))
		api.db.failOn(replacesTemp)
		w := signInNew(api, "new@example.com", testPassword, ownPassword)
		if w.Code != http.StatusInternalServerError || refusalOf(t, w).Code != "password_not_stored" || setsASession(w) {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
	})
}

// An expired temporary password signs in no more, and only the one who holds it is told so: any other password gets a
// wrong password's answer, the same as for an address with no account.
func TestAnExpiredTemporaryPassword(t *testing.T) {
	old := time.Now().Add(-73 * time.Hour)
	for _, newPassword := range []string{"", ownPassword} {
		api := tempAPI(t, onTemporary(t, "late@example.com", old, ""))
		w := signInNew(api, "late@example.com", testPassword, newPassword)
		if w.Code != http.StatusForbidden || refusalOf(t, w).Code != "temporary_password_expired" || setsASession(w) || api.db.ran(replacesTemp) {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
	}
	api := tempAPI(t, onTemporary(t, "late@example.com", old, ""))
	wrong := signInNew(api, "late@example.com", "not-the-password-1", "")
	unknown := signInNew(tempAPI(t, noAccountYet()), "nobody@example.com", testPassword, "")
	if wrong.Code != http.StatusUnauthorized || wrong.Code != unknown.Code || wrong.Body.String() != unknown.Body.String() {
		t.Errorf("wrong %d %s, unknown %d %s", wrong.Code, wrong.Body.String(), unknown.Code, unknown.Body.String())
	}
}

func TestWhoseTemporaryPasswordHasNoEnd(t *testing.T) {
	old := time.Now().Add(-720 * time.Hour)
	t.Run("the chart's admin account", func(t *testing.T) {
		w := signInNew(tempAPI(t, onTemporary(t, "admin", old, "")), "admin", testPassword, "")
		if got := refusalOf(t, w); got.Code != "password_change_required" || got.ExpiresAt != nil {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
	})
	t.Run("tempPasswordHours 0", func(t *testing.T) {
		api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(c *config.Config) { tempSettings(c); c.TempPasswordHours = 0 },
			onTemporary(t, "late@example.com", old, ""))
		w := signInNew(api, "late@example.com", testPassword, "")
		if got := refusalOf(t, w); got.Code != "password_change_required" || got.ExpiresAt != nil {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
	})
}

// An account already there, and one whose password the release before wrote over a temporary one (the mark names
// another hash), sign in as they did, however old the mark.
func TestAPasswordThatIsNotTemporarySignsInAsBefore(t *testing.T) {
	stale := onTemporary(t, "moved@example.com", time.Now().Add(-1000*time.Hour), "the-hash-before")
	for name, account := range map[string]pgRule{
		"an account from before":                      signInAccount(t, "moved@example.com", "password"),
		"changed by the release before after a reset": stale,
	} {
		t.Run(name, func(t *testing.T) {
			w := signInNew(tempAPI(t, account), "moved@example.com", testPassword, "")
			if w.Code != http.StatusOK || !setsASession(w) || !strings.Contains(w.Body.String(), `"must_change_password":false`) {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			w = signInNew(tempAPI(t, account), "moved@example.com", testPassword, ownPassword)
			if w.Code != http.StatusBadRequest || refusalOf(t, w).Code != "new_password_not_expected" || setsASession(w) {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestAHashMadeAgainAtSignInStaysTemporary(t *testing.T) {
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(c *config.Config) { tempSettings(c); c.PasswordHashIterations = 1200 },
		onTemporary(t, "new@example.com", time.Now(), ""), replacedAt(1))
	w := signInNew(api, "new@example.com", testPassword, "")
	if w.Code != http.StatusForbidden || refusalOf(t, w).Code != "password_change_required" || setsASession(w) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if statement := api.db.statement(rehashesTemp); !strings.Contains(statement, "AND password_hash =") {
		t.Errorf("statement %q", statement)
	}
	// and the new password is written over the new hash, not the one the request found
	w = signInNew(api, "new@example.com", testPassword, ownPassword)
	if w.Code != http.StatusOK || strings.Contains(api.db.statement(replacesTemp), "$1000$") {
		t.Errorf("%d %s", w.Code, api.db.statement(replacesTemp))
	}
}

func TestKeepingTheTemporaryPasswordAsOnesOwnIsRefused(t *testing.T) {
	api := tempAPI(t, accountByID(onTemporary(t, "owner@example.com", time.Now(), "")))
	change := func(next string) *httptest.ResponseRecorder {
		return api.call(api.sessionToken(), http.MethodPost, "/change-password", jsonBody(t, map[string]string{"current_password": testPassword, "new_password": next}))
	}
	w := change(testPassword)
	if w.Code != http.StatusBadRequest || refusalOf(t, w).Code != "password_unchanged" || api.db.ran("SET password_hash") {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	w = change(ownPassword)
	if w.Code != http.StatusOK || !strings.Contains(api.db.statement("SET password_hash"), replacesTemp) {
		t.Fatalf("%d %s %q", w.Code, w.Body.String(), api.db.statement("SET password_hash"))
	}
}

func TestAResetGivesATemporaryPassword(t *testing.T) {
	var logs bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(before) })

	// the account as it is read back after the write
	stored := accountRules("plain", roleMember, "Member")[0]
	stored.temp = []any{pgNow(), model.PasswordMark("x")}
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, tempSettings, append([]pgRule{stored}, accountFixture()...)...)
	w := api.call(api.actor(globalAdmin, nil), http.MethodPost, "/admin/users/plain/reset-password", "")
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	statement := api.db.statement("SET password_hash")
	if !strings.Contains(statement, "temp_password_set_at = ") || strings.Contains(statement, "NULL") {
		t.Errorf("statement %q", statement)
	}
	var answer struct {
		TemporaryPassword string     `json:"temporary_password"`
		ExpiresAt         *time.Time `json:"temp_password_expires_at"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &answer)
	if answer.TemporaryPassword == "" || !endsIn71To73Hours(answer.ExpiresAt) {
		t.Fatalf("no password, or not 72 hours, in the answer: ends %v", answer.ExpiresAt)
	}
	text := auditText(t, api.store)
	if !strings.Contains(text, `"must_change"`) || strings.Contains(text+logs.String()+statement, answer.TemporaryPassword) {
		t.Errorf("audit %s", text)
	}
}

// While the built-in admin is off, a reset that would leave no admin on a password of their own is refused, one's own
// and another's alike.
func TestAResetKeepsAUsableAdminWhileTheAdminIsOff(t *testing.T) {
	for _, c := range []struct{ name, target, says string }{
		{"another's", "owner", "Have the remaining admin change their password first"},
		{"one's own", "actor", "Change it on the Account page"},
	} {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("admin"),
				append(accountRules("actor", roleMember, "Member"), adminsThen(1))...)
			w := api.call(api.actor(globalAdmin, nil), http.MethodPost, "/admin/users/"+c.target+"/reset-password", "")
			if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"code":"last_admin"`) || !strings.Contains(w.Body.String(), c.says) ||
				strings.Contains(w.Body.String(), "temporary_password") {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			if !api.db.ran(adminLock) || api.db.ran("COMMIT") || setsASession(w) {
				t.Error("the change was not rolled back under the lock")
			}
		})
	}
}

func TestACreationAsksForAChangeOnlyWhenItSaysSo(t *testing.T) {
	for _, c := range []struct {
		name, field string
		temporary   bool
	}{{"with the field", `,"must_change_password":true`, true}, {"without it", "", false}} {
		for _, path := range []string{"/admin/users", "/admin/users/bulk"} {
			t.Run(c.name+" "+path, func(t *testing.T) {
				api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, tempSettings, bulkCreateFixture()...)
				row := `{"name":"A","email":"a@example.com","password":"` + bulkPassword + `","role_id":` + jsonBody(t, roleMember) + c.field + `}`
				if strings.HasSuffix(path, "bulk") {
					row = bulkBody(row)
				}
				w := api.call(api.actor(globalAdmin, nil), http.MethodPost, path, row)
				if w.Code >= 300 {
					t.Fatalf("%d %s", w.Code, w.Body.String())
				}
				statement := api.db.statement(insertsAccount)
				if got := !strings.HasSuffix(strings.ReplaceAll(statement, " ", ""), "null,null)"); got != c.temporary {
					t.Errorf("temporary %v: %q", got, statement)
				}
				want := `"must_change":false`
				if c.temporary {
					want = `"must_change":true`
				}
				if !strings.Contains(auditText(t, api.store), want) || strings.Contains(w.Body.String(), `"must_change_password":true`) != c.temporary {
					t.Errorf("audit or answer: %s", w.Body.String())
				}
			})
		}
	}
}

func TestTheFirstStartsAdminPassword(t *testing.T) {
	for _, c := range []struct {
		value     string
		temporary bool
	}{{"", true}, {"true", true}, {"false", false}} {
		t.Run("changeAtFirstSignIn "+c.value, func(t *testing.T) {
			byName := roleRule(2, "Admin", true)
			byName.match = "FROM roles WHERE name ="
			db, pool := startFakePG(t, noAccountYet(), byName, permsRule(2, "*"))
			store := &recordedAudit{}
			bootstrapUsers(context.Background(), repository.New(pool), store, config.Config{DefaultAdminEmail: "admin",
				DefaultAdminPassword: "the-first-long-phrase-9", PasswordHashIterations: 1000, DefaultAdminChangeAtFirstSignIn: c.value})
			statement := strings.ReplaceAll(db.statement(insertsAccount), " ", "")
			if statement == "" || strings.HasSuffix(statement, "null,null)") == c.temporary {
				t.Errorf("%q", statement)
			}
			rows := createdRows(store, "user.account.provision")
			if len(rows) != 1 || !strings.Contains(string(rows[0].After), `"method":"bootstrap"`) ||
				strings.Contains(auditText(t, store), "the-first-long-phrase-9") {
				t.Errorf("rows %+v", rows)
			}
		})
	}
}

func TestResetAdminFollowsTheSameSetting(t *testing.T) {
	for _, c := range []struct {
		name, email, value string
		temporary, expires bool
	}{
		{"the chart's admin account", "admin", "true", true, false},
		{"another account", "bob@example.com", "true", true, true},
		{"switched off", "bob@example.com", "false", false, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			cfg := config.Config{DefaultAdminEmail: "admin", DefaultAdminPassword: "the-secret-value", PasswordHashIterations: 1000,
				TempPasswordHours: 72, DefaultAdminChangeAtFirstSignIn: c.value}
			for _, existing := range []bool{true, false} {
				store := &fakeRecovery{users: map[string]*model.User{}}
				if existing {
					store.users[c.email] = &model.User{ID: "u1", Email: c.email, RoleID: 1, RoleName: "Admin", AuthSource: model.AuthSourcePassword}
				}
				rows := &fakeAudit{}
				user, _, err := recoverAccount(context.Background(), store, rows, cfg, c.email)
				if err != nil {
					t.Fatal(err)
				}
				got := store.temporary
				if !existing {
					got = store.created.TemporaryPassword()
				}
				after := string(rows.rows[0].After)
				if got != c.temporary || strings.Contains(after, "expires_at") != c.expires {
					t.Errorf("existing %v: temporary %v, after %s", existing, got, after)
				}
				line := signInLine(cfg, user)
				if strings.Contains(line, "asks for a new one") != c.temporary || strings.Contains(line, "72 hours") != c.expires {
					t.Errorf("line %q", line)
				}
			}
		})
	}
}

// The session of a sign-in that replaced a temporary password is of the token_version that replacement wrote: a reset
// that comes between the write and the session (here: the account reads 2 by then) ends it.
func TestAResetAfterTheReplacementEndsThatSignInsSession(t *testing.T) {
	for _, c := range []struct {
		stored, status int
	}{{1, http.StatusOK}, {2, http.StatusUnauthorized}} {
		account := onTemporary(t, "new@example.com", time.Now(), "")
		reread := accountByID(onTemporary(t, "new@example.com", time.Now(), ""))
		reread.match = "u.role_id WHERE u.id"
		reread.rows[0][7] = c.stored
		api := tempAPI(t, account, reread, sessionState(c.stored),
			pgRule{match: "SELECT token_version FROM auth_users", oids: []uint32{integerOID}, rows: [][]any{{c.stored}}})
		w := signInNew(api, "new@example.com", testPassword, ownPassword)
		if w.Code != http.StatusOK || !setsASession(w) {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		me := api.call(w.Result().Cookies()[0].Value, http.MethodGet, "/me", "")
		if me.Code != c.status {
			t.Errorf("stored token_version %d: /me %d %s, want %d", c.stored, me.Code, me.Body.String(), c.status)
		}
	}
}

// A rehash that was not written (the account held another hash by then) leaves the hash that was read, so the
// replacement asks for that one and finds nothing to replace.
func TestARehashNotWrittenKeepsTheHashThatWasRead(t *testing.T) {
	account := onTemporary(t, "new@example.com", time.Now(), "")
	read := account.rows[0][6].(string)
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(c *config.Config) { tempSettings(c); c.PasswordHashIterations = 1200 },
		account, pgRule{match: rehashesTemp, tag: "UPDATE 0"}, pgRule{match: findsTemporary})
	w := signInNew(api, "new@example.com", testPassword, ownPassword)
	if w.Code != http.StatusUnauthorized || setsASession(w) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if statement := api.db.statement(findsTemporary); !strings.Contains(statement, read) {
		t.Errorf("statement %q", statement)
	}
}

// The end of a temporary password, and whether it has passed, reach the users list and one's own account.
func TestTheAnswersSayWhenATemporaryPasswordEnds(t *testing.T) {
	type answer struct {
		Must    bool       `json:"must_change_password"`
		End     *time.Time `json:"temp_password_expires_at"`
		Expired bool       `json:"temp_password_expired"`
	}
	for _, c := range []struct {
		name    string
		age     time.Duration
		expired bool
	}{{"just set", 0, false}, {"73 hours old", 73 * time.Hour, true}} {
		t.Run(c.name, func(t *testing.T) {
			account := accountByID(onTemporary(t, "owner@example.com", time.Now().Add(-c.age), ""))
			row := account.rows[0]
			list := pgRule{match: "ORDER BY u.created_at DESC", temp: account.temp,
				oids: []uint32{textOID, textOID, textOID, textOID, integerOID, textOID, textOID, textOID, stampOID, stampOID, stampOID, stampOID, stampOID},
				rows: [][]any{{row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[8], row[9], row[10], nil, nil, nil}}}
			api := tempAPI(t, list, account)
			check := func(where string, got answer) {
				t.Helper()
				if !got.Must || got.Expired != c.expired || got.End == nil || (!c.expired && !endsIn71To73Hours(got.End)) {
					t.Errorf("%s: %+v", where, got)
				}
			}
			w := api.call(api.actor(globalAdmin, nil), http.MethodGet, "/admin/users", "")
			var users []answer
			if err := json.Unmarshal(w.Body.Bytes(), &users); err != nil || len(users) != 1 {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			check("list", users[0])
			w = api.call(api.sessionToken(), http.MethodGet, "/me", "")
			var me answer
			if err := json.Unmarshal(w.Body.Bytes(), &me); err != nil || w.Code != http.StatusOK {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			check("me", me)
		})
	}
}

// Two pods of a first install: the one whose insert finds the address taken records nothing.
func TestTheFirstStartThatLosesTheRaceRecordsNothing(t *testing.T) {
	for _, c := range []struct {
		code string
		rows int
	}{{"23505", 0}, {"XX000", 1}} {
		byName := roleRule(2, "Admin", true)
		byName.match = "FROM roles WHERE name ="
		db, pool := startFakePG(t, noAccountYet(), byName, permsRule(2, "*"))
		db.refuseOn(insertsAccount, c.code, "auth_users_email_key")
		store := &recordedAudit{}
		bootstrapUsers(context.Background(), repository.New(pool), store, config.Config{DefaultAdminEmail: "admin",
			DefaultAdminPassword: "the-first-long-phrase-9", PasswordHashIterations: 1000})
		if len(store.rows) != c.rows {
			t.Errorf("%s: rows %+v", c.code, store.rows)
		}
	}
}
