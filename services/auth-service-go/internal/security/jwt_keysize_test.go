package security

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeKeyFile writes key to <dir>/jwt_private.pem as PKCS#8 or PKCS#1 PEM and returns the bytes written.
func writeKeyFile(t *testing.T, dir string, key *rsa.PrivateKey, pkcs8 bool) []byte {
	t.Helper()
	block := &pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)}
	if pkcs8 {
		der, err := x509.MarshalPKCS8PrivateKey(key)
		if err != nil {
			t.Fatal(err)
		}
		block = &pem.Block{Type: "PRIVATE KEY", Bytes: der}
	}
	data := pem.EncodeToMemory(block)
	if err := os.WriteFile(filepath.Join(dir, privateKeyFile), data, 0600); err != nil {
		t.Fatal(err)
	}
	return data
}

// A key file under 2048 bits stops auth-service at start with its size in the message, and stays as it was:
// no key is made in its place.
func TestNewJWTManager_RefusesAKeyFileUnder2048Bits(t *testing.T) {
	for _, c := range []struct {
		bits  int
		pkcs8 bool
	}{{1024, true}, {1024, false}, {2047, true}} {
		t.Run(fmt.Sprintf("%d bits pkcs8=%v", c.bits, c.pkcs8), func(t *testing.T) {
			key, err := rsa.GenerateKey(rand.Reader, c.bits)
			if err != nil {
				t.Fatal(err)
			}
			if key.N.BitLen() != c.bits {
				t.Fatalf("made a %d-bit key, want %d", key.N.BitLen(), c.bits)
			}
			dir := t.TempDir()
			written := writeKeyFile(t, dir, key, c.pkcs8)

			m, err := NewJWTManager(dir, "iss", "aud", 5, false)
			if !errors.Is(err, ErrSigningKeyTooSmall) {
				t.Fatalf("want ErrSigningKeyTooSmall, got manager %v, error %v", m != nil, err)
			}
			for _, want := range []string{fmt.Sprintf("is a %d-bit RSA key", c.bits), "2048 bits or more", privateKeyFile} {
				if !strings.Contains(err.Error(), want) {
					t.Fatalf("error %q does not say %q", err, want)
				}
			}
			after, err := os.ReadFile(filepath.Join(dir, privateKeyFile))
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(after, written) {
				t.Fatal("the refused key file was changed")
			}
		})
	}
}

// A key file of 2048 bits or more is read and signs tokens that it verifies.
func TestNewJWTManager_TakesAKeyFileOf2048BitsOrMore(t *testing.T) {
	for _, c := range []struct {
		bits  int
		pkcs8 bool
	}{{2048, true}, {3072, false}} {
		t.Run(fmt.Sprintf("%d bits pkcs8=%v", c.bits, c.pkcs8), func(t *testing.T) {
			key, err := rsa.GenerateKey(rand.Reader, c.bits)
			if err != nil {
				t.Fatal(err)
			}
			dir := t.TempDir()
			writeKeyFile(t, dir, key, c.pkcs8)

			m, err := NewJWTManager(dir, "iss", "aud", 5, false)
			if err != nil {
				t.Fatal(err)
			}
			if m.PublicKey.N.Cmp(key.N) != 0 {
				t.Fatal("the manager does not hold the key of the file")
			}
			tok, err := m.CreateToken("u1", "a@example.com", "Member", nil, nil, nil, 1)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := m.ValidateToken(tok); err != nil {
				t.Fatalf("a token signed with the %d-bit key does not verify: %v", c.bits, err)
			}
		})
	}
}

// With no key file, auth-service makes a 2048-bit key and writes it; the next start reads the same key back.
func TestNewJWTManager_MakesA2048BitKey(t *testing.T) {
	dir := t.TempDir()
	m1, err := NewJWTManager(dir, "iss", "aud", 5, false)
	if err != nil {
		t.Fatal(err)
	}
	if bits := m1.PrivateKey.N.BitLen(); bits != minRSAKeyBits {
		t.Fatalf("made a %d-bit key, want %d", bits, minRSAKeyBits)
	}
	written, err := loadPrivateKey(filepath.Join(dir, privateKeyFile))
	if err != nil {
		t.Fatal(err)
	}
	if bits := written.N.BitLen(); bits != minRSAKeyBits {
		t.Fatalf("wrote a %d-bit key, want %d", bits, minRSAKeyBits)
	}
	m2, err := NewJWTManager(dir, "iss", "aud", 5, false)
	if err != nil {
		t.Fatal(err)
	}
	if m2.KeyID != m1.KeyID {
		t.Fatal("the next start did not read the key it made")
	}
}
