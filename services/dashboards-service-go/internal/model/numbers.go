package model

// A JSON number is short to send and may be long to keep: PostgreSQL's jsonb writes 1e131071 out as 131 072 digits, so
// a body of 3 KB stored 40 MB that every read gave back. A number past what a 64-bit float holds is refused on the way
// in, and a number with an exponent counts for the digits it is written out as.

import (
	"errors"
	"strconv"
)

// maxExponent is past every exponent of a 64-bit float, written any way; maxExpansion bounds what is counted for one.
const (
	maxExponent  = 400
	maxExpansion = 1 << 20
)

// numbers calls fn with each number of data outside its strings, until fn returns false.
func numbers(data []byte, fn func(tok []byte) bool) {
	inString := false
	for i := 0; i < len(data); i++ {
		switch b := data[i]; {
		case inString:
			if b == '\\' {
				i++
			} else if b == '"' {
				inString = false
			}
		case b == '"':
			inString = true
		case b == '-' || (b >= '0' && b <= '9'):
			end := i + 1
			for end < len(data) && isNumberByte(data[end]) {
				end++
			}
			if !fn(data[i:end]) {
				return
			}
			i = end - 1
		}
	}
}

func isNumberByte(b byte) bool {
	return (b >= '0' && b <= '9') || b == '.' || b == 'e' || b == 'E' || b == '+' || b == '-'
}

// exponent is the exponent a number is written with, held to ±maxExpansion; 0 without one. The mantissa's end is its
// place in tok.
func exponent(tok []byte) (exp, mantissaEnd int) {
	for i, b := range tok {
		if b != 'e' && b != 'E' {
			continue
		}
		rest, sign := tok[i+1:], 1
		if len(rest) > 0 && (rest[0] == '+' || rest[0] == '-') {
			if rest[0] == '-' {
				sign = -1
			}
			rest = rest[1:]
		}
		for _, d := range rest {
			if d >= '0' && d <= '9' {
				exp = min(exp*10+int(d-'0'), maxExpansion)
			}
		}
		return sign * exp, i
	}
	return 0, len(tok)
}

// NumberPastRange is the first number of data that no 64-bit float holds: one too large (past about 1.8e308), or one
// that is not zero and reads as zero (below about 5e-324). ok is false when there is none.
func NumberPastRange(data []byte) (number string, ok bool) {
	numbers(data, func(tok []byte) bool {
		exp, end := exponent(tok)
		if end == len(tok) && len(tok) < 300 {
			return true // no exponent and too short to leave the range
		}
		past := exp > maxExponent || exp < -maxExponent
		if !past {
			f, err := strconv.ParseFloat(string(tok), 64)
			past = errors.Is(err, strconv.ErrRange) || (err == nil && f == 0 && nonZero(tok[:end]))
		}
		if past {
			number, ok = string(tok[:min(len(tok), 40)]), true
		}
		return !past
	})
	return number, ok
}

func nonZero(mantissa []byte) bool {
	for _, b := range mantissa {
		if b >= '1' && b <= '9' {
			return true
		}
	}
	return false
}

// writtenOut is the digits the exponents of data's numbers add when they are written out in full.
func writtenOut(data []byte) int {
	n := 0
	numbers(data, func(tok []byte) bool {
		exp, _ := exponent(tok)
		n += max(exp, -exp)
		return true
	})
	return n
}
