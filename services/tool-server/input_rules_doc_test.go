package main

import (
	"bufio"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// docs/input-rules.md section 7 lists every argument argcheck.go checks and the longest value each takes: a value that
// long passes and one byte more is refused. docs/ko/input-rules.md has the same rows.
func TestInputRulesPageMatchesToolArgumentChecks(t *testing.T) {
	en := toolArgumentRows(t, "../../docs/input-rules.md")
	ko := toolArgumentRows(t, "../../docs/ko/input-rules.md")
	if len(en) == 0 || len(en) != len(ko) {
		t.Fatalf("tool argument rows: %d in English, %d in Korean", len(en), len(ko))
	}
	listed := map[string]bool{}
	for i, row := range en {
		if !slices.Equal(row.names, ko[i].names) || row.longest != ko[i].longest {
			t.Errorf("row %d: %v %s in English, %v %s in Korean", i+1, row.names, row.longest, ko[i].names, ko[i].longest)
		}
		for _, name := range row.names {
			listed[name] = true
			if _, checked := argRules[name]; !checked && !collectionArgs[name] {
				t.Errorf("%s: on the page but not an argument argcheck.go checks", name)
			}
			for _, word := range row.oneOf {
				if err := validateToolArgs(map[string]interface{}{name: word}); err != nil {
					t.Errorf("%s: the page accepts %q, the check refuses it: %v", name, word, err)
				}
			}
			if row.longest == "—" {
				continue
			}
			n, err := strconv.Atoi(row.longest)
			if err != nil {
				t.Errorf("%s: longest %q is not a number or —", name, row.longest)
				continue
			}
			if err := validateToolArgs(probeArgs(name, row.part, n)); err != nil {
				t.Errorf("%s: the page says %d bytes, a value that long is refused: %v", name, n, err)
			}
			if validateToolArgs(probeArgs(name, row.part, n+1)) == nil {
				t.Errorf("%s: the page says %d bytes, a value of %d passes", name, n, n+1)
			}
		}
	}
	for name := range argRules {
		if !listed[name] {
			t.Errorf("%s: argcheck.go checks it, the page does not list it", name)
		}
	}
	for name := range collectionArgs {
		if !listed[name] {
			t.Errorf("%s: argcheck.go checks it, the page does not list it", name)
		}
	}
}

// collectionArgs are the map and list arguments validateToolArgs checks besides argRules.
var collectionArgs = map[string]bool{"labels": true, "annotations": true, "alert_labels": true, "keys": true, "kinds": true}

type toolArgumentRow struct {
	names   []string
	part    string // "keys" or "values" for a map argument's row
	longest string
	oneOf   []string // the words of an English row that reads "One of ..."
}

var backticked = regexp.MustCompile("`([^`]+)`")

// toolArgumentRows reads the first table under the heading "## 7.", past its header row.
func toolArgumentRows(t *testing.T, path string) []toolArgumentRow {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var rows []toolArgumentRow
	section, header := false, false
	s := bufio.NewScanner(f)
	s.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for s.Scan() {
		line := s.Text()
		if !section {
			section = strings.HasPrefix(line, "## 7. ")
			continue
		}
		if !strings.HasPrefix(line, "|") {
			if header {
				break
			}
			continue
		}
		if !header {
			header = true
			continue
		}
		cells := strings.Split(strings.Trim(line, "|"), " | ")
		for i := range cells {
			cells[i] = strings.TrimSpace(cells[i])
		}
		if len(cells) != 4 {
			t.Fatalf("%s: a row of %d cells: %s", path, len(cells), line)
		}
		if strings.HasPrefix(cells[0], "---") {
			continue
		}
		row := toolArgumentRow{longest: cells[2]}
		for _, m := range backticked.FindAllStringSubmatch(cells[0], -1) {
			row.names = append(row.names, m[1])
		}
		switch {
		case strings.Contains(cells[0], "(keys)"):
			row.part = "keys"
		case strings.Contains(cells[0], "(values)"):
			row.part = "values"
		}
		if accepted := cells[1]; strings.HasPrefix(accepted, "One of") || strings.HasPrefix(accepted, "One or more of") {
			for _, m := range backticked.FindAllStringSubmatch(accepted, -1) {
				row.oneOf = append(row.oneOf, m[1])
			}
		}
		rows = append(rows, row)
	}
	if err := s.Err(); err != nil {
		t.Fatal(err)
	}
	return rows
}

// probeArgs is a call holding one value of n bytes for name that its check takes apart from the length.
func probeArgs(name, part string, n int) map[string]interface{} {
	v := probeValue(name, n)
	switch {
	case name == "keys" || name == "kinds":
		return map[string]interface{}{name: []interface{}{v}}
	case part == "keys":
		return map[string]interface{}{name: map[string]interface{}{v: "x"}}
	case part == "values":
		return map[string]interface{}{name: map[string]interface{}{"x": v}}
	}
	return map[string]interface{}{name: v}
}

func probeValue(name string, n int) string {
	fill := func(prefix, suffix string) string {
		return prefix + strings.Repeat("a", n-len(prefix)-len(suffix)) + suffix
	}
	switch name {
	case "since":
		return strings.Repeat("0", n-2) + "1s"
	case "since_time":
		return strings.Repeat("0", n-2) + "1h"
	case "api_version":
		return fill("", "/v1")
	case "field_selector":
		return fill("", "=a")
	case "columns":
		return fill("A:.", "")
	case "sort_by", "group_by":
		return fill(".", "")
	case "path":
		return fill("/", "")
	}
	return strings.Repeat("a", n)
}
