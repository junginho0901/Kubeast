package controller

import "testing"

func TestARowKeepsAnAddressWithoutItsUserPartAndQuery(t *testing.T) {
	for in, want := range map[string]string{
		"https://my-resource.openai.azure.com/openai/v1/":                  "https://my-resource.openai.azure.com/openai/v1/",
		"http://ollama.ai.svc.cluster.local:11434/v1":                      "http://ollama.ai.svc.cluster.local:11434/v1",
		"https://me:madeupValue@llm.example/v1":                            "https://***@llm.example/v1",
		"https://llm.example/v1?key=madeupValue#f":                         "https://llm.example/v1?***",
		"madeupValueForThisTestOnly0042":                                   "(not recorded)",
		"https://9f8e7d6c5b4a39281706f5e4d3c2b1a0.gateway.example:8443/v1": "https://9f8e7d6c5b4a39281706f5e4d3c2b1a0.gateway.example:8443/v1",
	} {
		if got := rowOf(viewOf(modelConfigData{BaseURL: in}))["base_url"]; got != want {
			t.Errorf("%q: %v, want %q", in, got, want)
		}
	}
	if got := rowOf(viewOf(modelConfigData{}))["base_url"]; got != "" {
		t.Errorf("no address: %v", got)
	}
}
