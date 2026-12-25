package githubapp

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"strconv"
	"strings"
	"testing"
)

func pemOf(t *testing.T, k *rsa.PrivateKey, pkcs8 bool) []byte {
	t.Helper()
	if !pkcs8 {
		return pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(k)})
	}
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
}

func rsaKey(t *testing.T, bits int) *rsa.PrivateKey {
	t.Helper()
	k, err := rsa.GenerateKey(rand.Reader, bits)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func TestAnAppKeyUnder2048BitsIsRefused(t *testing.T) {
	for _, c := range []struct {
		bits  int
		pkcs8 bool
	}{{1024, false}, {1024, true}, {2047, false}} {
		k := rsaKey(t, c.bits)
		_, err := ParsePrivateKey(pemOf(t, k, c.pkcs8))
		if !errors.Is(err, ErrKeyTooSmall) {
			t.Fatalf("%d bits (PKCS #8 %v): want ErrKeyTooSmall, got %v", c.bits, c.pkcs8, err)
		}
		for _, want := range []string{"a " + strconv.Itoa(c.bits) + "-bit RSA key", "2048 bits or more"} {
			if !strings.Contains(err.Error(), want) {
				t.Errorf("message %q does not say %q", err, want)
			}
		}
		if _, err := (&App{ID: appID, Key: k}).JWT(); !errors.Is(err, ErrKeyTooSmall) {
			t.Errorf("JWT with a %d-bit key: want ErrKeyTooSmall, got %v", c.bits, err)
		}
	}
}

func TestAnAppKeyOf2048BitsOrMoreIsTaken(t *testing.T) {
	for _, c := range []struct {
		bits  int
		pkcs8 bool
	}{{2048, false}, {2048, true}, {3072, false}} {
		k := rsaKey(t, c.bits)
		got, err := ParsePrivateKey(pemOf(t, k, c.pkcs8))
		if err != nil || !got.Equal(k) {
			t.Fatalf("%d bits (PKCS #8 %v): %v", c.bits, c.pkcs8, err)
		}
		if _, err := (&App{ID: appID, Key: got}).JWT(); err != nil {
			t.Errorf("JWT with a %d-bit key: %v", c.bits, err)
		}
	}
}
