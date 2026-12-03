package ws

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// client-go's streaming decoder reads each event of a watch into a buffer of its own, which grows to the largest event,
// from the stream's framer. json.Framer's framer reads through encoding/json's decoder, which holds a second buffer as
// big for as long as the watch is open, and the event's envelope then decodes with a copy of the object
// (metav1.WatchEvent's RawExtension), which the object's decoder reads at once and drops. The row watch client frames
// the stream with a small read-ahead straight into the streaming decoder's buffer (rowFramer) and gives the object as
// the bytes in that buffer (eventEnvelope).

// frameReadAhead is what a watch's framer holds of its stream between reads.
const frameReadAhead = 1 << 10

// errNotAnObject is a watch stream value that is no JSON object or array: json.Framer frames it, and the event decoder
// then refuses it, which ends the watch the same way.
var errNotAnObject = errors.New("watch stream: a value that is not a JSON object")

// rowFramer frames a watch's JSON stream as json.Framer does, one JSON object a frame, reading it through
// frameReadAhead bytes into the buffer its reader is given (frameReader). It writes as json.Framer.
type rowFramer struct{ runtime.Framer }

func (rowFramer) NewFrameReader(r io.ReadCloser) io.ReadCloser {
	return &frameReader{r: r, br: bufio.NewReaderSize(r, frameReadAhead)}
}

// frameReader is a frame reader as client-go's streaming decoder reads one: each Read gives the next frame, or as much
// of it as fits with io.ErrShortBuffer, the rest coming with the next Reads. io.EOF is the end of the stream between
// frames and io.ErrUnexpectedEOF its end inside one, as encoding/json's decoder says them. It only finds where a frame
// ends (strings, escapes, nesting); whether the frame is JSON is for the decoder (eventEnvelope checks).
type frameReader struct {
	r  io.ReadCloser
	br *bufio.Reader

	in       bool // part way through a frame
	depth    int
	inString bool
	escaped  bool
}

func (f *frameReader) Read(p []byte) (int, error) {
	if !f.in {
		if err := f.start(); err != nil {
			return 0, err
		}
	}
	n := 0
	for n < len(p) {
		if f.br.Buffered() == 0 {
			if _, err := f.br.Peek(1); err != nil {
				if err == io.EOF {
					err = io.ErrUnexpectedEOF
				}
				return n, err
			}
		}
		chunk, _ := f.br.Peek(min(f.br.Buffered(), len(p)-n))
		used, done := f.scan(chunk)
		n += copy(p[n:], chunk[:used])
		_, _ = f.br.Discard(used)
		if done {
			f.in = false
			return n, nil
		}
	}
	return n, io.ErrShortBuffer
}

// start goes past the space before the next frame and onto its first byte.
func (f *frameReader) start() error {
	for {
		b, err := f.br.ReadByte()
		if err != nil {
			return err
		}
		switch b {
		case ' ', '\t', '\n', '\r':
			continue
		case '{', '[':
			_ = f.br.UnreadByte()
			f.in, f.depth, f.inString, f.escaped = true, 0, false, false
			return nil
		}
		return errNotAnObject
	}
}

// scan follows the frame through b and says how much of b is the frame's and whether the frame ends there.
func (f *frameReader) scan(b []byte) (used int, done bool) {
	for i, c := range b {
		switch {
		case f.escaped:
			f.escaped = false
		case f.inString:
			switch c {
			case '\\':
				f.escaped = true
			case '"':
				f.inString = false
			}
		default:
			switch c {
			case '"':
				f.inString = true
			case '{', '[':
				f.depth++
			case '}', ']':
				f.depth--
				if f.depth == 0 {
					return i + 1, true
				}
			}
		}
	}
	return len(b), false
}

func (f *frameReader) Close() error { return f.r.Close() }

// eventEnvelope is the watch stream's serializer with a Decode that gives a metav1.WatchEvent's object as the bytes of
// it in the frame (splitWatchEvent), where client-go's copies them. Any other frame, or one it does not follow, goes to the
// serializer.
type eventEnvelope struct{ runtime.Serializer }

func (s eventEnvelope) Decode(data []byte, defaults *schema.GroupVersionKind, into runtime.Object) (runtime.Object, *schema.GroupVersionKind, error) {
	if e, ok := into.(*metav1.WatchEvent); ok {
		if eventType, object, ok := splitWatchEvent(data); ok {
			e.Type, e.Object = eventType, runtime.RawExtension{Raw: object}
			return e, nil, nil
		}
	}
	return s.Serializer.Decode(data, defaults, into)
}

// watchEventTypes are the types client-go's watch decoder takes, by their text, so an event's type costs no string.
var watchEventTypes = map[string]string{"ADDED": "ADDED", "MODIFIED": "MODIFIED", "DELETED": "DELETED", "ERROR": "ERROR", "BOOKMARK": "BOOKMARK"}

// splitWatchEvent reads data, one JSON object, as a metav1.WatchEvent: its type, one of watchEventTypes, and its object,
// as the bytes of that value in data. ok is false for anything else — invalid JSON, a key other than type and object, a
// key twice, an escaped type, a null object —, which the serializer reads as it would.
func splitWatchEvent(data []byte) (eventType string, object []byte, ok bool) {
	if !json.Valid(data) {
		return "", nil, false
	}
	c := cursor{b: data}
	var sawType, sawObject bool
	err := c.object(func(key []byte) error {
		c.space()
		start := c.i
		switch string(key) {
		case "type":
			if sawType {
				return errShape
			}
			sawType = true
			if err := c.skipString(); err != nil {
				return err
			}
			t, known := watchEventTypes[string(c.b[start+1:c.i-1])]
			if !known {
				return errShape
			}
			eventType = t
		case "object":
			if sawObject {
				return errShape
			}
			sawObject = true
			if err := c.skipValue(); err != nil {
				return err
			}
			if object = c.b[start:c.i]; string(object) == "null" {
				return errShape
			}
		default:
			return errShape
		}
		return nil
	})
	if err != nil || !sawType || !sawObject {
		return "", nil, false
	}
	c.space()
	return eventType, object, c.i == len(c.b)
}
