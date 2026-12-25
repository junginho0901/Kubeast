package alertrules

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"text/template"
	"text/template/parse"
	"time"
	"unicode/utf8"
)

const maxFormatWidth = 100

// The variables Prometheus declares before an annotation or label template.
const templatePrefix = `{{$labels := .Labels}}{{$externalLabels := .ExternalLabels}}{{$value := .Value}}`

const prefixNodes = 3

var templateFuncs = []string{"humanize", "humanize1024", "humanizeDuration", "humanizePercentage", "humanizeTimestamp", "printf"}

// CheckAnnotation refuses a template that does more than print the series labels, the value and the cluster.
func CheckAnnotation(text string) error { return checkTemplate(text, true) }

// CheckLabelTemplate is CheckAnnotation for a label value, which must not read the value: it would split the series.
func CheckLabelTemplate(text string) error { return checkTemplate(text, false) }

func checkTemplate(text string, value bool) error {
	if utf8.RuneCountInString(text) > MaxTemplateChars {
		return fmt.Errorf("longer than %d characters", MaxTemplateChars)
	}
	// The parser drops an empty define named as its own tree, so the text is read under two names.
	var tree *parse.Tree
	for _, name := range []string{"t", "u"} {
		tree = parse.New(name)
		tree.Mode = parse.SkipFuncCheck
		set := map[string]*parse.Tree{}
		if _, err := tree.Parse(templatePrefix+text, "", "", set); err != nil {
			return fmt.Errorf("template: %w", err)
		}
		if len(set) > 1 {
			return errors.New("template: define is not allowed")
		}
	}
	c := checker{value: value}
	for _, n := range tree.Root.Nodes[prefixNodes:] {
		switch node := n.(type) {
		case *parse.TextNode:
		case *parse.ActionNode:
			c.printfs = 0
			if err := c.pipe(node.Pipe); err != nil {
				return fmt.Errorf("template: %w", err)
			}
		default:
			return fmt.Errorf("template: %q is not allowed", n.String())
		}
	}
	return nil
}

// ExpandData is what an annotation or label template reads.
type ExpandData struct {
	Labels         map[string]string
	ExternalLabels map[string]string
	Value          float64
}

// errTemplateFull stops a template once its output is as long as it may be.
var errTemplateFull = errors.New("template: output is full")

type fullWriter struct {
	b    strings.Builder
	left int
}

func (w *fullWriter) Write(p []byte) (int, error) {
	if len(p) <= w.left {
		w.left -= len(p)
		return w.b.Write(p)
	}
	w.b.Write(p[:w.left])
	w.left = 0
	return 0, errTemplateFull
}

// Expand prints a template that passed CheckAnnotation or CheckLabelTemplate, cut at MaxTemplateChars bytes. One that
// does not expand with this data gives the words of the failure in its place, as Prometheus does: a series must not
// lose its alert to a label a template expected a number in.
func Expand(text string, data ExpandData) string {
	if !strings.Contains(text, "{{") {
		return cutBytes(text, MaxTemplateChars)
	}
	// Checked again: what a row of the database holds need not be what the API saved.
	if err := checkTemplate(text, true); err != nil {
		return expandFailed(err)
	}
	t, err := template.New("t").Funcs(expandFuncs).Option("missingkey=zero").Parse(templatePrefix + text)
	if err != nil {
		return expandFailed(err)
	}
	w := &fullWriter{left: MaxTemplateChars}
	if err := t.Execute(w, data); err != nil && !errors.Is(err, errTemplateFull) {
		return expandFailed(err)
	}
	// The writer stops at a byte, which may be inside a character.
	return cutBytes(strings.ToValidUTF8(w.b.String(), ""), MaxTemplateChars)
}

// ExpandSample expands a template with made-up values, "1" for each label it reads, for a check at save and a preview.
func ExpandSample(text string) string {
	data := ExpandData{Labels: map[string]string{}, ExternalLabels: map[string]string{LabelCluster: "cluster"}, Value: 1}
	for _, m := range labelRead.FindAllStringSubmatch(text, -1) {
		data.Labels[m[1]] = "1"
	}
	return Expand(text, data)
}

var labelRead = regexp.MustCompile(`(?:\$labels|\.Labels)\.([A-Za-z_][A-Za-z0-9_]*)`)

const expandFailedPrefix = "<error expanding template: "

// CheckExpand refuses a template that passes the checks of its form and still cannot be expanded, as a function given
// the wrong number of values.
func CheckExpand(text string) error {
	if out := ExpandSample(text); strings.HasPrefix(out, expandFailedPrefix) && !strings.HasPrefix(text, expandFailedPrefix) {
		return errors.New(strings.TrimSuffix(strings.TrimPrefix(out, expandFailedPrefix), ">"))
	}
	return nil
}

func expandFailed(err error) string {
	return cutBytes(expandFailedPrefix+err.Error()+">", MaxTemplateChars)
}

// cutBytes is s cut to at most n bytes without splitting a character.
func cutBytes(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

var expandFuncs = template.FuncMap{
	"humanize":           func(v any) (string, error) { return humanize(v, 1000, siPrefixes) },
	"humanize1024":       func(v any) (string, error) { return humanize(v, 1024, iecPrefixes) },
	"humanizeDuration":   humanizeDuration,
	"humanizePercentage": humanizePercentage,
	"humanizeTimestamp":  humanizeTimestamp,
}

var (
	siPrefixes    = []string{"", "k", "M", "G", "T", "P", "E"}
	siSmall       = []string{"", "m", "u", "n", "p", "f", "a"}
	iecPrefixes   = []string{"", "ki", "Mi", "Gi", "Ti", "Pi", "Ei"}
	errNotANumber = errors.New("not a number")
)

func number(v any) (float64, error) {
	switch n := v.(type) {
	case float64:
		return n, nil
	case int:
		return float64(n), nil
	case string:
		if f, err := strconv.ParseFloat(n, 64); err == nil {
			return f, nil
		}
	}
	return 0, errNotANumber
}

// humanize prints as Prometheus's humanize and humanize1024 do.
func humanize(v any, base float64, prefixes []string) (string, error) {
	f, err := number(v)
	if err != nil {
		return "", err
	}
	if f == 0 || math.IsNaN(f) || math.IsInf(f, 0) {
		return fmt.Sprintf("%.4g", f), nil
	}
	if base == 1000 && math.Abs(f) < 1 {
		i := 0
		for ; math.Abs(f) < 1 && i < len(siSmall)-1; i++ {
			f *= base
		}
		return fmt.Sprintf("%.4g%s", f, siSmall[i]), nil
	}
	i := 0
	for ; math.Abs(f) >= base && i < len(prefixes)-1; i++ {
		f /= base
	}
	return fmt.Sprintf("%.4g%s", f, prefixes[i]), nil
}

func humanizeDuration(v any) (string, error) {
	f, err := number(v)
	if err != nil {
		return "", err
	}
	if math.IsNaN(f) || math.IsInf(f, 0) || f != 0 && math.Abs(f) < 1 {
		s, err := humanize(f, 1000, siPrefixes)
		return s + "s", err
	}
	sign := ""
	if f < 0 {
		sign, f = "-", -f
	}
	if f < 60 {
		return fmt.Sprintf("%s%.4gs", sign, f), nil
	}
	t := int64(f)
	d, h, m, s := t/86400, t/3600%24, t/60%60, t%60
	switch {
	case d > 0:
		return fmt.Sprintf("%s%dd %dh %dm %ds", sign, d, h, m, s), nil
	case h > 0:
		return fmt.Sprintf("%s%dh %dm %ds", sign, h, m, s), nil
	}
	return fmt.Sprintf("%s%dm %ds", sign, m, s), nil
}

func humanizePercentage(v any) (string, error) {
	f, err := number(v)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%.4g%%", f*100), nil
}

func humanizeTimestamp(v any) (string, error) {
	f, err := number(v)
	if err != nil {
		return "", err
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return fmt.Sprintf("%.4g", f), nil
	}
	return time.Unix(0, int64(f*1e9)).UTC().String(), nil
}

type checker struct {
	value   bool
	printfs int
}

func (c *checker) pipe(p *parse.PipeNode) error {
	if len(p.Decl) > 0 {
		return errors.New("variables cannot be declared or assigned")
	}
	for i, cmd := range p.Cmds {
		if err := c.command(cmd, i > 0); err != nil {
			return err
		}
	}
	return nil
}

func (c *checker) command(cmd *parse.CommandNode, piped bool) error {
	args := cmd.Args
	if fn, ok := args[0].(*parse.IdentifierNode); ok {
		if !slices.Contains(templateFuncs, fn.Ident) {
			return fmt.Errorf("function %q is not allowed", fn.Ident)
		}
		if fn.Ident == "printf" {
			// Feeding one printf into another grows the text by a factor at every step (%x, %q).
			if c.printfs++; c.printfs > 1 {
				return errors.New("printf can be used once in an action")
			}
			// A format that is not a constant here, including a piped one, could come from a series.
			format, ok := secondString(args)
			if !ok {
				return errors.New("printf needs a constant format as its first argument")
			}
			if err := checkFormat(format); err != nil {
				return err
			}
		}
		args = args[1:]
	} else if len(args) > 1 || piped {
		return fmt.Errorf("%q cannot be called", args[0].String())
	}
	for _, a := range args {
		if err := c.operand(a); err != nil {
			return err
		}
	}
	return nil
}

func secondString(args []parse.Node) (string, bool) {
	if len(args) < 2 {
		return "", false
	}
	s, ok := args[1].(*parse.StringNode)
	if !ok {
		return "", false
	}
	return s.Text, true
}

func (c *checker) operand(n parse.Node) error {
	switch a := n.(type) {
	case *parse.StringNode, *parse.NumberNode:
		return nil
	case *parse.PipeNode:
		return c.pipe(a)
	case *parse.VariableNode:
		id := a.Ident
		switch {
		case len(id) == 1 && id[0] == "$value":
			return c.readValue()
		case len(id) == 2 && id[0] == "$labels":
			return nil
		case len(id) == 2 && id[0] == "$externalLabels" && id[1] == LabelCluster:
			return nil
		}
	case *parse.FieldNode:
		switch {
		case len(a.Ident) == 1 && a.Ident[0] == "Value":
			return c.readValue()
		case len(a.Ident) == 2 && a.Ident[0] == "Labels":
			return nil
		}
	}
	return fmt.Errorf("%q is not allowed", n.String())
}

func (c *checker) readValue() error {
	if !c.value {
		return errors.New("a label cannot read the value")
	}
	return nil
}

func checkFormat(f string) error {
	for {
		i := strings.IndexByte(f, '%')
		if i < 0 {
			return nil
		}
		f = f[i+1:]
		spec := f[:len(f)-len(strings.TrimLeft(f, "+-# 0123456789.*[]"))]
		f = strings.TrimPrefix(f[len(spec):], "%")
		switch {
		case strings.Contains(spec, "["):
			return errors.New("printf: argument indexes are not allowed")
		case strings.Contains(spec, "*"):
			return errors.New("printf: * is not allowed")
		}
		for _, digits := range strings.FieldsFunc(spec, func(r rune) bool { return r < '0' || r > '9' }) {
			if n, err := strconv.Atoi(digits); err != nil || n > maxFormatWidth {
				return fmt.Errorf("printf: width and precision stop at %d", maxFormatWidth)
			}
		}
	}
}
