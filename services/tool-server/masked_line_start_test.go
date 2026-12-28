package main

import (
	"strings"
	"testing"
	"unicode/utf8"
)

const forgedValue = "Zq7Xk2Wv9R mT4pLs8Hd"

var lineStartTexts = []string{
	`token="a b" login curl -u "admin:$(echo "` + forgedValue + `" | base64)" https://x end `,
	`{"note":"a b","password":"` + forgedValue + `","x":1} `,
	`msg="a b" run --password "` + forgedValue + `" --verbose done `,
	`msg="a b" GET / Authorization: Bearer Zq7Xk2Wv9RmT4pLs8Hd ok `,
	`msg="한글 값" 끝 --token "` + forgedValue + `" 끝 `,
	`msg='a b' DB_PASSWORD="` + forgedValue + `" env `,
}

// The end of a long line is masked from the start of that line, wherever the window of that end would begin.
func TestLongLineEndIsMaskedFromItsStart(t *testing.T) {
	was := maskedQuoteBytes
	defer func() { maskedQuoteBytes = was }()
	maskedQuoteBytes = 512
	for _, text := range lineStartTexts {
		if whole, _ := redactToolOutput(text); strings.Contains(whole, "Zq7Xk") {
			t.Fatalf("not masked whole: %q", text)
		}
		// pad behind the text so the window begins at each of its bytes in turn
		for at := 0; at < len(text); at++ {
			n := maskedQuoteBytes - (len(text) - at)
			if n < 0 {
				continue
			}
			s := "line\n" + strings.Repeat("word ", 200) + text + strings.Repeat("ok ", 200)[:n]
			if got, _ := redactToolOutput(maskFirst(s)); strings.Contains(got, "Zq7Xk") {
				t.Fatalf("window at byte %d of %q", at, text)
			}
		}
	}
}

func TestLongLineAtTheSizesOfAnAnswer(t *testing.T) {
	for _, far := range []int{0, 100, 5000, 20000} { // from where the window begins to the value
		before := `token="a b`
		after := `" login ` + strings.Repeat("ok ", far/3) + `curl -u "admin:$(echo "` + forgedValue + `" | base64)" https://x end `
		after += strings.Repeat("word ", maskedQuoteBytes)[:maskedQuoteBytes-len(after)]
		head := strings.Repeat("line ", outputMaxBytes)[:outputMaxBytes-len(before)-1-len(after)] + " " + before
		got, _ := redactToolOutput(capAnswer([]byte(head + after + "x more")))
		if strings.Contains(got, "Zq7Xk") {
			t.Errorf("answer, %d bytes to the value", far)
		}
		if got := maskedHead(head[len(head)-200000:]+after+"x more", 200000+len(after), nil); strings.Contains(got, "Zq7Xk") {
			t.Errorf("head, %d bytes to the value", far)
		}
	}
}

func TestBytesThatAreNotTextStayAsMarks(t *testing.T) {
	cut := "가"[:2]
	for name, got := range map[string]string{
		"first":      maskFirst("a \xff\xfe b " + cut),
		"open quote": maskOpenQuote("a \xff\xfe b password=\"c " + cut),
	} {
		if !utf8.ValidString(got) || !strings.Contains(got, "a � b") || strings.HasSuffix(got, "�") {
			t.Errorf("%s: %q", name, got)
		}
	}
}
