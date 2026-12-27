package profiles

import (
	"encoding/binary"
	"errors"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/apache/arrow-go/v18/arrow/memory"
	flatbuffers "github.com/google/flatbuffers/go"
)

// The records here are Arrow IPC schema messages written by hand, to hold what the library's writer never does: fields
// that name each other, and lengths and strings the bytes do not have.

const (
	fbNull   = 1
	fbList   = 12
	fbStruct = 13
)

// fbField is a Field table with a type of no members, a name, children and custom metadata.
func fbField(b *flatbuffers.Builder, typ byte, name, children, meta flatbuffers.UOffsetT) flatbuffers.UOffsetT {
	b.StartObject(0)
	empty := b.EndObject()
	b.StartObject(7)
	b.PrependUOffsetTSlot(0, name, 0)
	b.PrependByteSlot(2, typ, 0)
	b.PrependUOffsetTSlot(3, empty, 0)
	b.PrependUOffsetTSlot(5, children, 0)
	b.PrependUOffsetTSlot(6, meta, 0)
	return b.EndObject()
}

func fbVector(b *flatbuffers.Builder, items ...flatbuffers.UOffsetT) flatbuffers.UOffsetT {
	b.StartVector(4, len(items), 4)
	for i := len(items) - 1; i >= 0; i-- {
		b.PrependUOffsetT(items[i])
	}
	return b.EndVector(len(items))
}

// fbSchema frames a Schema message of the fields as a stream holds it.
func fbSchema(b *flatbuffers.Builder, fields ...flatbuffers.UOffsetT) []byte {
	vector := fbVector(b, fields...)
	b.StartObject(4)
	b.PrependUOffsetTSlot(1, vector, 0)
	schema := b.EndObject()
	b.StartObject(5)
	b.PrependInt16Slot(0, 4, 0)
	b.PrependByteSlot(1, 1, 0)
	b.PrependUOffsetTSlot(2, schema, 0)
	b.Finish(b.EndObject())
	meta := b.FinishedBytes()
	meta = append(meta, make([]byte, (8-len(meta)%8)%8)...)
	out := binary.LittleEndian.AppendUint32(nil, 0xFFFFFFFF)
	out = binary.LittleEndian.AppendUint32(out, uint32(len(meta)))
	return append(out, meta...)
}

// fbFirstField is the metadata of a stream's first message and the first Field of its schema.
func fbFirstField(stream []byte) (meta []byte, field flatbuffers.Table) {
	meta = stream[8:]
	msg := flatbuffers.Table{Bytes: meta, Pos: flatbuffers.GetUOffsetT(meta)}
	schema := flatbuffers.Table{Bytes: meta, Pos: msg.Indirect(msg.Pos + flatbuffers.UOffsetT(msg.Offset(8)))}
	fields := schema.Vector(flatbuffers.UOffsetT(schema.Offset(6)))
	return meta, flatbuffers.Table{Bytes: meta, Pos: schema.Indirect(fields)}
}

// badSchemas are a few kilobytes (the last two, some tens of them) that a reader of the schema pays far more
// for.
var badSchemas = map[string]func() []byte{
	"a field that is its own child": func() []byte {
		b := flatbuffers.NewBuilder(0)
		leaf := fbField(b, fbNull, 0, 0, 0)
		out := fbSchema(b, fbField(b, fbList, 0, fbVector(b, leaf), 0))
		meta, field := fbFirstField(out)
		child := field.Vector(flatbuffers.UOffsetT(field.Offset(14)))
		binary.LittleEndian.PutUint32(meta[child:], uint32(field.Pos-child))
		return out
	},
	"two children that are one, 40 deep": func() []byte {
		b := flatbuffers.NewBuilder(0)
		f := fbField(b, fbNull, 0, 0, 0)
		for range 40 {
			f = fbField(b, fbStruct, 0, fbVector(b, f, f), 0)
		}
		return fbSchema(b, f)
	},
	"a list 40 deep": func() []byte {
		b := flatbuffers.NewBuilder(0)
		f := fbField(b, fbNull, 0, 0, 0)
		for range 40 {
			f = fbField(b, fbList, 0, fbVector(b, f), 0)
		}
		return fbSchema(b, f)
	},
	"children past the bytes": func() []byte {
		b := flatbuffers.NewBuilder(0)
		leaf := fbField(b, fbNull, 0, 0, 0)
		out := fbSchema(b, fbField(b, fbList, 0, fbVector(b, leaf), 0))
		meta, field := fbFirstField(out)
		binary.LittleEndian.PutUint32(meta[field.Vector(flatbuffers.UOffsetT(field.Offset(14)))-4:], 0xFFFFFFFF)
		return out
	},
	"metadata past the bytes": func() []byte {
		b := flatbuffers.NewBuilder(0)
		out := fbSchema(b, fbField(b, fbNull, 0, 0, fbVector(b)))
		meta, field := fbFirstField(out)
		binary.LittleEndian.PutUint32(meta[field.Vector(flatbuffers.UOffsetT(field.Offset(16)))-4:], 0xFFFFFFFF)
		return out
	},
	"one long name three times": func() []byte {
		b := flatbuffers.NewBuilder(0)
		f := fbField(b, fbNull, b.CreateString(strings.Repeat("x", 30<<10)), 0, 0)
		return fbSchema(b, f, f, f)
	},
	"one long string as many metadata values": func() []byte {
		b := flatbuffers.NewBuilder(0)
		long := b.CreateString(strings.Repeat("x", 32<<10))
		b.StartObject(2)
		b.PrependUOffsetTSlot(0, long, 0)
		b.PrependUOffsetTSlot(1, long, 0)
		pair := b.EndObject()
		pairs := make([]flatbuffers.UOffsetT, 5000)
		for i := range pairs {
			pairs[i] = pair
		}
		return fbSchema(b, fbField(b, fbNull, 0, 0, fbVector(b, pairs...)))
	},
	"one long string as many names": func() []byte {
		b := flatbuffers.NewBuilder(0)
		f := fbField(b, fbNull, b.CreateString(strings.Repeat("x", 64<<10)), 0, 0)
		fields := make([]flatbuffers.UOffsetT, 5000)
		for i := range fields {
			fields[i] = f
		}
		return fbSchema(b, fields...)
	},
}

func TestASchemaThatCostsMoreThanItsBytesIsRefusedBeforeItIsRead(t *testing.T) {
	for name, stream := range badSchemas {
		// a struct is no type of the record; everything else is over a count
		want := ErrTooLarge
		if name == "two children that are one, 40 deep" {
			want = errArrow
		}
		t.Run(name, func(t *testing.T) {
			raw := stream()
			var before, after runtime.MemStats
			runtime.ReadMemStats(&before)
			began := time.Now()
			err := readFlameRecord(raw, &cappedAllocator{mem: memory.NewGoAllocator(), limit: arrowMaxAlloc}, &FlameChart{}, time.Minute, "namespace")
			took := time.Since(began)
			runtime.ReadMemStats(&after)
			if !errors.Is(err, want) {
				t.Fatalf("answered %v, not %v", err, want)
			}
			if took > 100*time.Millisecond {
				t.Errorf("took %s", took)
			}
			if grew := after.TotalAlloc - before.TotalAlloc; grew > 1<<20 {
				t.Errorf("allocated %d bytes for %d", grew, len(raw))
			}
		})
	}
}
