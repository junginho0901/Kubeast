// How many different values each <_> of an error or a warning shape took, in the whole-log read (pod_log_whole.go):
// Datadog's log patterns show the values of a pattern's variable parts, and a failing call to one peer reads apart from
// one to many when the address took one value and the time many. Of the first wholeLogSlotShapes error and warning
// shapes, the first wholeLogSlots <_> of each line are counted up to wholeLogSlotValues different values each, as hashes
// of the values podLineShapeValues masks: a count is said, never a value, so a value the answer masks is not in it.

package main

import (
	"fmt"
	"strings"
)

const (
	wholeLogSlots      = 4
	wholeLogSlotValues = 10
	wholeLogSlotShapes = 500
)

// slotValues counts the different values of a shape's first <_>: count past wholeLogSlotValues says more.
type slotValues struct {
	slots int
	seen  [wholeLogSlots][wholeLogSlotValues]uint64
	count [wholeLogSlots]int
}

func valueHash(s string) uint64 {
	h := uint64(14695981039346656037)
	for i := 0; i < len(s); i++ {
		h ^= uint64(s[i])
		h *= 1099511628211
	}
	return h
}

func (v *slotValues) add(slot int, value string) {
	if slot >= wholeLogSlots {
		return
	}
	v.slots = max(v.slots, slot+1)
	c := v.count[slot]
	if c > wholeLogSlotValues {
		return
	}
	h := valueHash(value)
	for _, seen := range v.seen[slot][:min(c, wholeLogSlotValues)] {
		if seen == h {
			return
		}
	}
	if c < wholeLogSlotValues {
		v.seen[slot][c] = h
	}
	v.count[slot]++
}

// valuesOf counts the values of s, a new shape, when it is one of the first wholeLogSlotShapes error and warning shapes.
func (r *wholeLogRead) valuesOf(s *wholeLogShape) {
	if s.level != levelOther && r.valueShapes < wholeLogSlotShapes {
		s.values = &slotValues{}
		r.valueShapes++
	}
}

// counted counts the values of the line being read, of s, a shape whose values are counted: the first wholeLogSlots its
// shape's one pass handed over (take), so the line is not gone over again.
func (r *wholeLogRead) counted(s *wholeLogShape) {
	if s.values == nil {
		return
	}
	for slot, value := range r.lineValues {
		s.values.add(slot, value)
	}
}

// valuesText is how many different values each <_> of a shape's lines took, "" for a shape of one line or none counted.
func valuesText(s *wholeLogShape) string {
	v := s.values
	if v == nil || v.slots == 0 || s.count < 2 {
		return ""
	}
	words := make([]string, v.slots)
	for i := range words {
		words[i] = fmt.Sprint(v.count[i])
		if v.count[i] > wholeLogSlotValues {
			words[i] = fmt.Sprintf("%d+", wholeLogSlotValues)
		}
	}
	return "values per <_>: " + strings.Join(words, ", ")
}
