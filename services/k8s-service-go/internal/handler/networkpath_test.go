package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNetworkPathRouteIs404WhileTheSwitchIsOff(t *testing.T) {
	t.Setenv("NETWORK_PATH_ENABLED", "")
	rec := httptest.NewRecorder()
	(&Handler{}).NetworkPath(rec, httptest.NewRequest(http.MethodGet, "/api/v1/networkpath?start=service/a/b", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("got %d", rec.Code)
	}
}

func TestNetworkPathOnFollowsTheSwitch(t *testing.T) {
	t.Setenv("NETWORK_PATH_ENABLED", "true")
	if !NetworkPathOn() {
		t.Fatal("true turns it on")
	}
	t.Setenv("NETWORK_PATH_ENABLED", "no")
	if NetworkPathOn() {
		t.Fatal("no leaves it off")
	}
}
