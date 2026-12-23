package main

import (
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// kubectlSaysItFailed is how a line kubectl writes about the cluster or its server begins; only these lines are text
// of a failed call. Every other line (a command's own output, a log line) is the data the caller asked for.
var kubectlSaysItFailed = []string{"Error from server", "Unable to connect to the server"}

// kubectlRefused is the line kubectl writes when the API server did not answer at its address: `The connection to the
// server 10.1.2.3:6443 was refused - did you specify the right host or port?`. The address goes, the reason stays.
var kubectlRefused = regexp.MustCompile(`^(The connection to the server) \S+ (.+)$`)

// kubectlFailed is the error of a kubectl run that failed with text. A line of kubectl's own report of a failed call
// reads as response.Public words it (the server's address out, the reason kept); every other line stays as it was.
func kubectlFailed(text string) error {
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		if kubectlRefused.MatchString(line) {
			lines[i] = kubectlRefused.ReplaceAllString(line, "$1 $2")
			continue
		}
		for _, lead := range kubectlSaysItFailed {
			if strings.HasPrefix(line, lead) {
				lines[i] = response.Public(errors.New(line))
				break
			}
		}
	}
	return fmt.Errorf("kubectl failed: %s", strings.Join(lines, "\n"))
}
