package main

import "testing"

func TestAuthCookieNameIsRead(t *testing.T) {
	for set, want := range map[string]string{"": "kubeast.token", "sid": "sid"} {
		t.Setenv("AUTH_COOKIE_NAME", set)
		if got := loadConfig().AuthCookieName; got != want {
			t.Errorf("AUTH_COOKIE_NAME=%q: %q, want %q", set, got, want)
		}
	}
}
