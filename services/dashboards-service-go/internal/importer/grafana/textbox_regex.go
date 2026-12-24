package grafana

import (
	"fmt"
	"regexp"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// readQuery is a query the import converted, kept for the checks that need the dashboard's variables first: the path
// of its text in the source, the text and the store.
type readQuery struct {
	path, expr, store string
}

// regexBefore: a string opened after =~ or !~ (a label matcher, LogQL's line filter), |~ (LogQL's line filter) or
// LogQL's regexp parser holds a regex, as the screens read a query (frontend variables.ts REGEX_BEFORE).
var regexBefore = regexp.MustCompile(`(?:[=!|]~|\bregexp)\s*$`)

// regexBeforeLogsQL: in LogsQL a string opened after ~ holds a regex: =~ and !~ in a stream filter, :~ in a field
// filter, a bare ~ on the message.
var regexBeforeLogsQL = regexp.MustCompile(`~\s*$`)

// variableReference is Grafana's variable syntax (scenes VARIABLE_REGEX) as the screens read it: $var, [[var]],
// [[var:format]], ${var}, ${var:format}, ${var<field path>}.
var variableReference = regexp.MustCompile(`\$(\w+)|\[\[(\w+?)(?::(\w+))?\]\]|\$\{(\w+)((?:\.[^:^{}\[\]]+|\["[^"]*"\]|\['[^']*'\]|\[[^\]"']*\])*)(?::([^}]+))?\}`)

// regexStrings is the text of each string of a PromQL or LogQL query that holds a regex, read as the screens read a
// query: strings in ", ' or ` (no escape in the last), # to the end of the line a comment.
func regexStrings(expr string) []string {
	return regexStringsBefore(expr, regexBefore)
}

func regexStringsBefore(expr string, before *regexp.Regexp) []string {
	var out []string
	var quote byte
	comment, regex := false, false
	start := 0
	for i := 0; i < len(expr); i++ {
		c := expr[i]
		switch {
		case comment:
			if c == '\n' {
				comment = false
			}
		case quote != 0:
			if c == '\\' && quote != '`' && i+1 < len(expr) {
				i++
				continue
			}
			if c == quote {
				if regex {
					out = append(out, expr[start:i])
				}
				quote = 0
			}
		case c == '#':
			comment = true
		case c == '"' || c == '\'' || c == '`':
			quote, start = c, i+1
			regex = before.MatchString(expr[max(0, i-32):i])
		}
	}
	return out
}

// textboxRegexUses lists under adjusted each query of a Prometheus or Loki store that uses a textbox variable with no
// format inside a regex string: the screens match its value there as literal text (regex-escaped), where Grafana
// writes it into the pattern as it is.
func (im *importer) textboxRegexUses(vars []model.Variable) {
	textbox := map[string]bool{}
	for _, v := range vars {
		if v.Kind == model.VarTextbox {
			textbox[v.Name] = true
		}
	}
	if len(textbox) == 0 {
		return
	}
	for _, q := range im.read {
		if q.store != model.StorePrometheus && q.store != model.StoreLoki && q.store != model.StoreVictoriaLogs {
			continue
		}
		before := regexBefore
		if q.store == model.StoreVictoriaLogs {
			before = regexBeforeLogsQL
		}
		seen := map[string]bool{}
		for _, s := range regexStringsBefore(q.expr, before) {
			for _, m := range variableReference.FindAllStringSubmatch(s, -1) {
				name, format, fieldPath := m[1]+m[2]+m[4], m[3]+m[6], m[5]
				if !textbox[name] || format != "" || fieldPath != "" || seen[name] {
					continue
				}
				seen[name] = true
				im.adjusted(q.path, fmt.Sprintf("textbox variable %q is inside a regex matcher: Kubeast matches its value as literal text, where Grafana reads it as a pattern", name))
			}
		}
	}
}
