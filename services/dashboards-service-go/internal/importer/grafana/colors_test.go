package grafana

import "testing"

func TestToken(t *testing.T) {
	cases := []struct {
		in    string
		token string
		exact bool
	}{
		{"green", "state-ok", true},
		{"semi-dark-red", "state-crit", false},
		{"dark-orange", "state-warn", false},
		{"yellow", "state-warn", false}, // orange is state-warn's name
		{"orange", "state-warn", true},
		{"white", "neutral", false},
		{"blue", "state-info", true},
		{"text", "neutral", true},
		{"purple", "series-2", true}, // series-2 is the theme's violet; series-5 is a red
		{"dark-purple", "series-2", false},
		{"#B877D9", "series-2", false},   // Grafana's purple, by hue
		{"#73BF69", "state-ok", false},   // Grafana's green
		{"#F2495C", "state-crit", false}, // Grafana's red
		{"#FF9830", "state-warn", false}, // Grafana's orange
		{"#5794F2", "state-info", false}, // Grafana's blue
		{"#808080", "neutral", false},
		{"rgba(237, 129, 40, 0.89)", "state-warn", false},
		{"#abc", "state-info", false},
		{"not-a-colour", "neutral", false},
		{"", "", true},
	}
	for _, c := range cases {
		token, exact := Token(c.in)
		if token != c.token || exact != c.exact {
			t.Errorf("Token(%q) = %q, %v; want %q, %v", c.in, token, exact, c.token, c.exact)
		}
	}
}

// A token written as a fixed colour is of the hue of the theme's own colour for it (frontend/src/index.css, default mode).
func TestSeriesColoursAreOfTheThemesHue(t *testing.T) {
	theme := map[string]string{
		"series-1": "#38bdf8", "series-2": "#a78bfa", "series-3": "#34d399", "series-4": "#fbbf24", "series-5": "#f87171",
		"series-6": "#f472b6", "series-7": "#22d3ee", "series-8": "#a3e635", "series-9": "#fb923c", "series-10": "#c084fc",
	}
	for token, own := range theme {
		out := ColorOf(token)
		if out == "" {
			t.Errorf("%s has no Grafana colour", token)
			continue
		}
		if out[0] != '#' {
			out = "" // a name: the round-trip test holds it
			if got, _ := Token(ColorOf(token)); got != token {
				t.Errorf("%s is written as %q, which reads as %s", token, ColorOf(token), got)
			}
			continue
		}
		want, _ := Token(own)
		if got, _ := Token(out); got != want {
			t.Errorf("%s (%s in the theme) is written as %s, which reads as %s, not %s", token, own, out, got, want)
		}
	}
}

// The name a token is written back as reads back as the same token, for every token that has a name.
func TestColourNamesRoundTrip(t *testing.T) {
	for token, name := range tokenColors {
		got, exact := Token(name)
		if name[0] == '#' {
			continue // a fixed colour reads by its hue, not back to its token
		}
		if got != token || !exact {
			t.Errorf("Token(ColorOf(%q) = %q) = %q, %v", token, name, got, exact)
		}
	}
	if ColorOf("series-2") != "purple" {
		t.Errorf("series-2 is written as %q, want purple", ColorOf("series-2"))
	}
}
