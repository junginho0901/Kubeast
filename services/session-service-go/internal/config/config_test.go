package config

import (
	"os"
	"testing"
)

func TestLoadDebugIsOffUnlessSet(t *testing.T) {
	cases := []struct {
		name  string
		value string
		unset bool
		want  bool
	}{
		{name: "unset", unset: true},
		{name: "empty", value: ""},
		{name: "false", value: "false"},
		{name: "not a bool", value: "yes"},
		{name: "true", value: "true", want: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("DEBUG", c.value)
			if c.unset {
				os.Unsetenv("DEBUG")
			}
			if got := Load().Debug; got != c.want {
				t.Fatalf("Debug = %v, want %v", got, c.want)
			}
		})
	}
}
