package main

import (
	"context"
	"strings"
	"testing"
)

// A wide table keeps a Secret's name, reads each table by its own header, and a mask moves no later cell.
func TestAWideTablesNamesStayAndEachTableHasItsOwnHeader(t *testing.T) {
	secretsMasked(t)
	certs := "NAME   READY   SECRET     CONNECTION-SECRET   CREDENTIALS\nweb    False   web-tls    db-conn             cloud-creds\n"
	pods := "NAME    READY   STATUS             RESTARTS\npod/a   0/1     CrashLoopBackOff   5\n"
	creds := "NAME    PW   TOKEN   PASSWORD   CLIENT SECRET   AGE\nfirst   x    qqqq    wwwwwwww   eeeeeeee        3d\n"
	for name, table := range map[string]string{
		"names":             certs,
		"names then pods":   certs + "\n" + pods,
		"pods then names":   pods + "\n" + certs,
		"values second":     pods + "\n" + creds,
		"warning first":     "Warning: v1 is deprecated\n" + creds,
		"warning then both": "Warning: v1 is deprecated\n" + certs + "\n" + creds,
		"empty":             "",
		"none found":        "No resources found in shop namespace.\n",
		"no headers":        "my-token      Opaque   qqqqsecond\nother-token   Opaque   keepme\n",
	} {
		got := maskColumns(context.Background(), table)
		for _, secret := range []string{"qqqq ", "wwwwwwww", "eeeeeeee"} {
			if strings.Contains(table, "PASSWORD") && strings.Contains(got, secret) {
				t.Errorf("%s: a value stays:\n%s", name, got)
			}
		}
		for _, kept := range []string{"web-tls", "db-conn", "cloud-creds", "STATUS", "CrashLoopBackOff", "3d", "keepme", "No resources"} {
			if strings.Contains(table, kept) && !strings.Contains(got, kept) {
				t.Errorf("%s: %s is gone:\n%s", name, kept, got)
			}
		}
	}
}

// The note goes by what an operator is given, not by the word alone.
func TestTheMaskedPlacesAnOperatorIsGiven(t *testing.T) {
	var p maskedPlaces
	p.add(`{"items":[{"metadata":{"name":"a"},"data":{"api_token":"<REDACTED:api_token>"},"spec":{"replicas":1,"containers":[{"name":"c","env":[{"name":"PASSWORD","value":"<REDACTED:PASSWORD>"}]}]}}]}`)
	for _, expression := range []string{
		`.items[] | select(.metadata.name|contains("web"))`,
		`.items[] | select(.metadata.name|ascii_downcase|contains("web"))`,
		`.items[] | (.spec.replicas//0|tostring)`,
		`.items[] | [.metadata.name, .spec.replicas] | @tsv`,
		`[.items[]|.metadata.name] | contains(["a"])`,
		`.items[] | .metadata.name | @base64`,
		`.items[] | .spec.paths`,
	} {
		if p.readsMasked(expression) {
			t.Errorf("%s reads nothing masked", expression)
		}
	}
	for _, expression := range []string{
		`.items[] | select(.data|any(.=="x"))`,
		`.items[] | select(.data == {"api_token":"x"})`,
		`.items[] | select(.spec.containers == [{}])`,
		`.items[] | select(.data|all(. != "x"))`,
		`.items[] | select(.data.api_token|ascii_downcase|contains("x"))`,
		`.items[] | select(.data|tostring|contains("x"))`,
		`.items[] | .spec|tostring`,
		`.items[] | [.data] | @json`,
		`.items[] | [.metadata.name, .data.api_token] | @tsv`,
		`.items[] | select(tojson|test("x"))`,
		`[.items[] | .. | strings]`,
		`.items[] | @json`,
	} {
		if !p.readsMasked(expression) {
			t.Errorf("%s reads a masked value", expression)
		}
	}
}

// A key body written with JSON escapes, and a short key behind words that change, lose every line; a line that only
// names the mark, and the one-word lines after it, stay.
func TestAKeyBodyWithEscapesAndTheLinesAroundAMark(t *testing.T) {
	secretsMasked(t)
	for name, lines := range map[string][]string{
		"escaped slash": {`{"m":"-----BEGIN PRIVATE KEY-----"}`, `{"m":"` + strings.Repeat(`Ab3d\/x9`, 8) + `"}`, `{"m":"-----END PRIVATE KEY-----"}`},
		"escaped plus":  {`{"m":"-----BEGIN PRIVATE KEY-----"}`, `{"m":"` + strings.Repeat(`Ab3d\u002Bx9`, 8) + `"}`, `{"m":"-----END PRIVATE KEY-----"}`},
		"short key": {"info a -----BEGIN EC PRIVATE KEY-----", "warn bb " + strings.Repeat("Ab3d", 16), "error ccc " + strings.Repeat("Cd4e", 16),
			"trace dddd Zm9vQmFyUXV4Zm9vQmFyUXV4Zm9vQmFy", "-----END EC PRIVATE KEY-----"},
	} {
		storeLines(t, lines)
		for read, got := range storeReads(t) {
			for _, part := range []string{"Ab3d", "Cd4e", "Zm9vQmFy"} {
				if strings.Contains(got, part) {
					t.Errorf("%s, %s: %s stays: %s", name, read, part, got)
				}
			}
		}
	}
	storeLines(t, []string{"signing key must start with -----BEGIN PRIVATE KEY----- (got a path)", "timeout", "", "done", "0123456789abcdef"})
	for read, got := range storeReads(t) {
		for _, kept := range []string{"got a path", "timeout", "done", "0123456789abcdef"} {
			if !strings.Contains(got, kept) {
				t.Errorf("%s: %s is gone: %s", read, kept, got)
			}
		}
	}
}
