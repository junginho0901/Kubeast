package profiles

import (
	"encoding/binary"

	flatbuffers "github.com/google/flatbuffers/go"
)

// The library turns a stream's schema and metadata into Go values without asking the allocator and without a limit on
// depth: a field that is its own child ends the process with a stack overflow, and a length the bytes do not have is
// taken at its word. So every message is walked first, and only counts a flame chart record comes near to pass.

const (
	// arrowMaxFields is every field of the schema, a field named twice counted twice.
	arrowMaxFields = 256
	arrowMaxDepth  = 4
	arrowMaxMeta   = 64
	// arrowMaxText is all the bytes of the names, metadata keys and values.
	arrowMaxText = 64 << 10
)

// The message header and field type numbers of Arrow's Message.fbs and Schema.fbs.
const (
	fbHeaderSchema = 1

	fbTypeNull = 1
	fbTypeInt  = 2
	fbTypeBin  = 4
	fbTypeUtf8 = 5
	fbTypeBool = 6
	fbTypeList = 12
)

type schemaCount struct{ fields, meta, text int }

// checkStream walks the messages of an Arrow IPC stream as the library frames them.
func checkStream(raw []byte) (err error) {
	// an offset past the bytes panics in the table reads
	defer func() {
		if recover() != nil {
			err = errArrow
		}
	}()
	var c schemaCount
	for len(raw) >= 4 {
		n := binary.LittleEndian.Uint32(raw)
		raw = raw[4:]
		if n == 0xFFFFFFFF {
			n, raw = binary.LittleEndian.Uint32(raw), raw[4:]
		}
		if n == 0 {
			return nil
		}
		if int64(n) > int64(len(raw)) {
			return errArrow
		}
		body, err := c.message(raw[:n])
		if err != nil {
			return err
		}
		raw = raw[n:]
		if body < 0 || body > int64(len(raw)) {
			return errArrow
		}
		raw = raw[body:]
	}
	return nil
}

// at is the offset of a table's member in the slot, 0 where it has none.
func at(t flatbuffers.Table, slot flatbuffers.VOffsetT) flatbuffers.UOffsetT {
	return flatbuffers.UOffsetT(t.Offset(4 + 2*slot))
}

// message counts one message and answers its body's length.
func (c *schemaCount) message(meta []byte) (int64, error) {
	msg := flatbuffers.Table{Bytes: meta, Pos: flatbuffers.GetUOffsetT(meta)}
	if err := c.metadata(msg, 4); err != nil {
		return 0, err
	}
	if o, h := at(msg, 1), at(msg, 2); o != 0 && h != 0 && msg.GetByte(msg.Pos+o) == fbHeaderSchema {
		schema := flatbuffers.Table{Bytes: meta, Pos: msg.Indirect(msg.Pos + h)}
		if err := c.metadata(schema, 2); err != nil {
			return 0, err
		}
		if err := c.list(schema, 1, 1); err != nil {
			return 0, err
		}
	}
	var body int64
	if o := at(msg, 3); o != 0 {
		body = msg.GetInt64(msg.Pos + o)
	}
	return body, nil
}

func (c *schemaCount) string(t flatbuffers.Table, slot flatbuffers.VOffsetT) error {
	if o := at(t, slot); o != 0 {
		if c.text += len(t.ByteVector(t.Pos + o)); c.text > arrowMaxText {
			return ErrTooLarge
		}
	}
	return nil
}

func (c *schemaCount) metadata(t flatbuffers.Table, slot flatbuffers.VOffsetT) error {
	o := at(t, slot)
	if o == 0 {
		return nil
	}
	n := t.VectorLen(o)
	if n < 0 || n > arrowMaxMeta-c.meta {
		return ErrTooLarge
	}
	c.meta += n
	for i, start := 0, t.Vector(o); i < n; i++ {
		pair := flatbuffers.Table{Bytes: t.Bytes, Pos: t.Indirect(start + flatbuffers.UOffsetT(4*i))}
		if err := c.string(pair, 0); err != nil {
			return err
		}
		if err := c.string(pair, 1); err != nil {
			return err
		}
	}
	return nil
}

// list counts the fields of a schema or the children of a field, depth fields down.
func (c *schemaCount) list(t flatbuffers.Table, slot flatbuffers.VOffsetT, depth int) error {
	o := at(t, slot)
	if o == 0 {
		return nil
	}
	n := t.VectorLen(o)
	if n < 0 || n > arrowMaxFields-c.fields || n > 0 && depth > arrowMaxDepth {
		return ErrTooLarge
	}
	c.fields += n
	for i, start := 0, t.Vector(o); i < n; i++ {
		field := flatbuffers.Table{Bytes: t.Bytes, Pos: t.Indirect(start + flatbuffers.UOffsetT(4*i))}
		// only the types a flame chart record is made of: others make the reader take more that is not counted here
		kind := byte(0)
		if k := at(field, 2); k != 0 {
			kind = field.GetByte(field.Pos + k)
		}
		switch kind {
		case fbTypeNull, fbTypeInt, fbTypeBin, fbTypeUtf8, fbTypeBool, fbTypeList:
		default:
			return errArrow
		}
		if err := c.string(field, 0); err != nil {
			return err
		}
		if err := c.metadata(field, 6); err != nil {
			return err
		}
		if err := c.list(field, 5, depth+1); err != nil {
			return err
		}
	}
	return nil
}
