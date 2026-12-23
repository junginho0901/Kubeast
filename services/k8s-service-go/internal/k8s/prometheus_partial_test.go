package k8s

import (
	"slices"
	"strings"
	"testing"
)

func TestAPartialMetricsAnswerCarriesAWarning(t *testing.T) {
	body := `{"status":"success","isPartial":true,"warnings":["w"],"data":{"resultType":"vector","result":[{"metric":{"a":"b"},"value":[1,"2"]}]}}`
	for _, anyType := range []bool{false, true} {
		_, warnings, err := readPromAnswer([]byte(body), anyType)
		if err != nil || !slices.Contains(warnings, promPartialWarning) || !slices.Contains(warnings, "w") {
			t.Fatalf("anyType %v: %v %v", anyType, warnings, err)
		}
	}
	for _, keep := range []int{0, 1} {
		_, _, _, warnings, err := decodeSeriesCut(strings.NewReader(body), keep)
		if err != nil || len(warnings) != 2 || warnings[0] != promPartialWarning {
			t.Fatalf("keep %d: %v %v", keep, warnings, err)
		}
		whole := strings.Replace(body, `"isPartial":true`, `"isPartial":false`, 1)
		if _, _, _, warnings, err = decodeSeriesCut(strings.NewReader(whole), keep); err != nil || len(warnings) != 1 {
			t.Fatalf("whole, keep %d: %v %v", keep, warnings, err)
		}
	}
}
