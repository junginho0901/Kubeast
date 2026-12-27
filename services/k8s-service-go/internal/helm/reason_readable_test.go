package helm

import (
	"errors"
	"strings"
	"testing"
)

// Common refusals stay readable: the masking and the cut of differences take no more than they must.
func TestMaskReasonKeepsCommonRefusalsReadable(t *testing.T) {
	config := map[string]interface{}{
		"auth":        map[string]interface{}{"password": "fake-admin-value"},
		"extraEnv":    "A=1\nDB_PASSWORD=fake-env-value\nLOG_LEVEL=debug\n",
		"config.yaml": "spec:\n  password: fake-text-value\n",
		"extraDeploy": []interface{}{"apiVersion: v1\nkind: Secret\nmetadata:\n  name: extra\nstringData:\n  conn: fake-conn-value\n"},
	}
	for _, reason := range []string{
		`Upgrade "app" failed: cannot patch "app-db" with kind StatefulSet: StatefulSet.apps "app-db" is invalid: spec: Forbidden: updates to statefulset spec for fields other than 'replicas' are forbidden`,
		`Upgrade "app" failed: post-upgrade hooks failed: job app-migrate failed: BackoffLimitExceeded`,
		`failed to create resource: secrets "app-token" not found`,
		"values don't meet the specifications of the schema(s) in the following chart(s):\napp:\n- replicaCount: Must be greater than or equal to 1\n- image.tag: Invalid type. Expected: string, given: integer\n",
		"execution error at (app/templates/x.yaml:3:4): a Secret is required\nset auth.existingSecret\n",
		`Deployment.apps "app" is invalid: spec.template.spec.containers[0].image: Required value`,
		`admission webhook "validate.example.com" denied the request: kind Secret of apiVersion v1 is not allowed`,
	} {
		if got := MaskReason(reason, "app", "team-a", config); got != reason {
			t.Errorf("MaskReason(%q) = %q", reason, got)
		}
	}
}

// A difference goes up to the next of the errors Helm joins, which stays.
func TestMaskReasonCutsOnlyTheDifference(t *testing.T) {
	head := `Upgrade "app" failed: cannot patch "app" with kind Pod: Pod "app" is invalid: spec: Forbidden: pod updates may not change fields other than ` + "`spec.tolerations`"
	next := ` && cannot patch "web" with kind Service: Service "web" is invalid: spec.clusterIP: field is immutable`
	for _, difference := range []string{
		"  core.PodSpec{\n- \tValue: \"a && b\",\n  }\n",
		"@@ -1,3 +1,3 @@\n-  \"value\": \"fake-old-password\"\n",
		"a form not known here: fake-old-password\n",
		"\nafter a blank line: fake-old-password\n",
	} {
		got := MaskReason(head+"\n"+difference+next, "app", "team-a", nil)
		if !strings.HasPrefix(got, head+"\n") || !strings.HasSuffix(got, omittedDifference+next) || strings.Contains(got, "fake-old") || strings.Contains(got, "a && b") {
			t.Errorf("%q: got %q", difference, got)
		}
		if again := MaskReason(got, "app", "team-a", nil); again != got {
			t.Errorf("masked twice: %q", again)
		}
	}
	err := maskedError(errors.Join(ErrReleaseMoved, errors.New("Forbidden:\nfake-old-password")), releaseRef{"app", "team-a"})
	if !errors.Is(err, ErrReleaseMoved) || strings.Contains(err.Error(), "fake-old") {
		t.Errorf("err %v", err)
	}
}

// A text whose hidden parts cannot be told and that holds no document: the reason is not shown.
func TestMaskReasonOmitsWhatItCannotTell(t *testing.T) {
	config := map[string]interface{}{"script": "a: {{ .x }}\nconf: |\n  password: fake-one\n  token: |\n    fake-two\n    fake-three\nnext: 1\n"}
	got := MaskReason("failed: fake-two", "app", "team-a", config)
	if strings.Contains(got, "fake-two") {
		t.Errorf("got %q", got)
	}
}

// Knative's webhook writes the difference as field paths, with no "Forbidden:" before it.
func TestMaskReasonCutsAWebhooksFieldDifference(t *testing.T) {
	head := `Upgrade "app" failed: cannot patch "app" with kind Service: admission webhook "w" denied the request: Saw the following changes without a name change (-old +new): spec.template.metadata.name`
	next := ` && cannot patch "web" with kind Service: x`
	got := MaskReason(head+"\n{v1.RevisionTemplateSpec}.Spec.PodSpec.Containers[0].Env[0].Value:\n\t-: \"fake-old-password\"\n"+next, "app", "team-a", nil)
	if got != head+"\n"+omittedDifference+next {
		t.Errorf("got %q", got)
	}
}
