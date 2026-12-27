package k8s

import (
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// Whatever redact.Stored writes in place of a value is what a save refuses: a mark of a new form there needs one here.
func TestEveryMarkOfAHiddenValueIsRefused(t *testing.T) {
	for name, value := range map[string]string{
		"alertmanager yaml": "receivers:\n- name: a\n  webhook_configs:\n  - url: https://relay.example.com/fake-token\n",
		"alertmanager json": `{"receivers":[{"name":"a","webhook_configs":[{"url":"https://relay.example.com/fake-token"}]}]}`,
		"url password":      "u: postgres://app:fake-pw@db/shop\n",
		"slack":             "u: https://hooks.slack.com/services/T000/B000/fakeSlackToken\n",
		"url token":         "u: https://fakeTokenfakeToken0123456789@git.example.com/x.git\n",
		"discord":           "u: https://discord.com/api/webhooks/1/fakeDiscordToken\n",
		"logic app":         "u: https://a.logic.azure.com/workflows/x?sig=fakeSignature_0123456789\n",
		"secret yaml":       "kind: Secret\ndata:\n  a: ZmFrZQ==\n",
		"secret json":       `{"kind":"Secret","data":{"a":"ZmFrZQ=="}}`,
	} {
		out, n := redact.Stored(value)
		if n == 0 || out == value {
			t.Errorf("%s: nothing hidden", name)
		}
		object := map[string]interface{}{"data": map[string]interface{}{"k": out}}
		live := map[string]interface{}{"data": map[string]interface{}{"k": value}}
		if keys := configMapMarks(object, nil, live); len(keys) != 1 {
			t.Errorf("%s: a save of %q is not refused", name, out)
		}
	}
}

// A URL's mark stands after the user's name or in its place: a save of either is refused.
func TestAURLMarkIsRefusedInEitherPlace(t *testing.T) {
	for _, value := range []string{"u: redis://:<REDACTED:password>@redis:6379\n", "u: https://<REDACTED:password>@git.example.com/x.git\n"} {
		if keys := configMapMarks(map[string]interface{}{"data": map[string]interface{}{"k": value}}, nil, nil); len(keys) != 1 {
			t.Errorf("a save of %q is not refused", value)
		}
	}
}
