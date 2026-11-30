package internalauth

import (
	"errors"
	"strconv"
	"strings"
	"testing"
)

func TestCheckSecretLengthRefusesASecretUnder32Bytes(t *testing.T) {
	for _, value := range []string{"s3cret", strings.Repeat("a", MinSecretBytes-1), " " + strings.Repeat("b", MinSecretBytes-1) + " \n"} {
		err := CheckSecretLength(Env, value)
		if !errors.Is(err, ErrSecretTooShort) {
			t.Fatalf("%d bytes: want ErrSecretTooShort, got %v", len(value), err)
		}
		msg := err.Error()
		n := len(strings.TrimSpace(value))
		for _, want := range []string{Env, " is " + strconv.Itoa(n) + " bytes", "32 bytes or more"} {
			if !strings.Contains(msg, want) {
				t.Errorf("message %q does not say %q", msg, want)
			}
		}
		if strings.Contains(msg, strings.TrimSpace(value)) {
			t.Errorf("message %q holds the value", msg)
		}
	}
}

func TestCheckSecretLengthTakesA32ByteSecretOrNone(t *testing.T) {
	for _, value := range []string{strings.Repeat("c", MinSecretBytes), strings.Repeat("d", 40), strings.Repeat("e", 64), "", "   "} {
		if err := CheckSecretLength("AI_APPROVAL_SECRET", value); err != nil {
			t.Errorf("%d bytes: %v", len(value), err)
		}
	}
}
