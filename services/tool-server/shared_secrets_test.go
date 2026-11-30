package main

import (
	"errors"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

func TestSharedSecretsUnder32BytesStopTheStart(t *testing.T) {
	long := strings.Repeat("k", 40)
	for _, c := range []struct{ approval, internal, names string }{
		{"test-secret", long, "AI_APPROVAL_SECRET is 11 bytes"},
		{long, strings.Repeat("i", 31), "INTERNAL_API_TOKEN is 31 bytes"},
	} {
		err := sharedSecretsError(c.approval, c.internal)
		if !errors.Is(err, internalauth.ErrSecretTooShort) || !strings.Contains(err.Error(), c.names) {
			t.Errorf("want %q, got %v", c.names, err)
		}
	}
}

func TestSharedSecretsOf32BytesOrUnsetStart(t *testing.T) {
	for _, c := range [][2]string{
		{strings.Repeat("a", 32), strings.Repeat("b", 32)},
		{strings.Repeat("a", 64), strings.Repeat("b", 40)},
		{"", ""},
	} {
		if err := sharedSecretsError(c[0], c[1]); err != nil {
			t.Errorf("%d and %d bytes: %v", len(c[0]), len(c[1]), err)
		}
	}
}
