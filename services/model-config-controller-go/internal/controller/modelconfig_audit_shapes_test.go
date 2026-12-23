package controller

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
)

// made-up values of the published key shapes, put together so the file holds no key
var (
	madeProviderKey = "sk-" + "MadeUp0000000000000000"
	madeAWSKey      = "AKIA" + "MADEUPMADEUPMADE"
	madeToken       = "eyJ" + "madeupHead.madeupBody.madeupSign"
)

func TestARowKeepsNoTextWithAKeyOfAPublishedShape(t *testing.T) {
	for name, key := range map[string]string{"provider": madeProviderKey, "aws": madeAWSKey, "jwt": madeToken} {
		row := rowOf(viewOf(modelConfigData{Provider: "p " + key, Model: key, BaseURL: "https://llm.example/v1/" + key,
			ExtraHeaders: map[string]string{key: "x", "X-Team": "y"}}))
		raw, _ := json.Marshal(row)
		if strings.Contains(string(raw), key) {
			t.Errorf("%s: the row holds it: %s", name, raw)
		}
		for _, f := range []string{"provider", "model", "base_url"} {
			if row[f] != "(not recorded)" {
				t.Errorf("%s %s: %v", name, f, row[f])
			}
		}
		if got := strings.Join(row["extra_headers"].([]string), ","); got != "(not recorded),X-Team" {
			t.Errorf("%s headers: %s", name, got)
		}
	}
	// a name with the prefix but no upper-case letter and digit is a name
	row := rowOf(viewOf(modelConfigData{Model: "sk-local-model-for-the-team-cluster"}))
	if row["model"] != "sk-local-model-for-the-team-cluster" {
		t.Errorf("an ordinary name: %v", row["model"])
	}
}

func TestASyncRowHasNoKeyInItsNameOrError(t *testing.T) {
	rec := &execRecorder{}
	r := &ModelConfigReconciler{db: sql.OpenDB(rec)}
	r.recordSync(context.Background(), madeAWSKey, "upsert", nil, viewOf(modelConfigData{}),
		errors.New("model "+madeProviderKey+" and "+madeToken+" refused"))
	written := strings.Join(rec.args, "\n")
	for _, key := range []string{madeProviderKey, madeAWSKey, madeToken} {
		if strings.Contains(written, key) {
			t.Errorf("the row holds a key: %s", written)
		}
	}
	if len(rec.args) == 0 {
		t.Fatal("no row")
	}
}

// The patterns are pkg/redact's: this module does not import pkg, so the copy is held to the source.
func TestTheKeyShapesAreRedacts(t *testing.T) {
	src, err := os.ReadFile("../../../pkg/redact/redact.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{providerKey.String(), jwtToken.String(), awsAccessKey.String()} {
		if !strings.Contains(string(src), "`"+p+"`") {
			t.Errorf("redact.go has no such pattern: %s", p)
		}
	}
}
