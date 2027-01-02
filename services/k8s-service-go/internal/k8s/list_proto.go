package k8s

// A list in the API server's protobuf, read one item at a time: a magic number, then runtime.Unknown, whose raw field
// is the list {metadata, items}. Every length is taken as a claim: nothing is made ready for it before its bytes come.

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"math"
	"sync"

	"google.golang.org/protobuf/encoding/protowire"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

var protoMagic = []byte("k8s\x00")

var errNotAProtoList = errors.New("the answer is not a list in protobuf")

const (
	unknownRaw    = 2 // runtime.Unknown.raw
	listMetaField = 1 // a list's metadata
	listItemField = 2 // a list's items
)

// protoMessage reads the fields of a message of left bytes as they come.
type protoMessage struct {
	r    *bufio.Reader
	left uint64
}

// cutShort is err of a read that had more to come: an end there is an answer cut short.
func cutShort(err error) error {
	if err == io.EOF {
		return io.ErrUnexpectedEOF
	}
	return err
}

func (m *protoMessage) ReadByte() (byte, error) {
	if m.left == 0 {
		return 0, errNotAProtoList
	}
	b, err := m.r.ReadByte()
	if err != nil {
		return 0, cutShort(err)
	}
	m.left--
	return b, nil
}

func (m *protoMessage) varint() (uint64, error) {
	var v uint64
	for shift := uint(0); shift < 64; shift += 7 {
		b, err := m.ReadByte()
		if err != nil {
			return 0, err
		}
		v |= uint64(b&0x7f) << shift
		if b < 0x80 {
			return v, nil
		}
	}
	return 0, errNotAProtoList
}

// next is the next field's number and, for a length-delimited one, its length. A field of another kind is passed over
// and has number 0.
func (m *protoMessage) next() (protowire.Number, uint64, error) {
	tag, err := m.varint()
	if err != nil {
		return 0, 0, err
	}
	num, typ := protowire.DecodeTag(tag)
	if num < 1 {
		return 0, 0, errNotAProtoList
	}
	var skip uint64
	switch typ {
	case protowire.BytesType:
		n, err := m.varint()
		if err != nil {
			return 0, 0, err
		}
		if n > m.left || n > math.MaxInt64 {
			return 0, 0, errNotAProtoList
		}
		return num, n, nil
	case protowire.VarintType:
		_, err := m.varint()
		return 0, 0, err
	case protowire.Fixed32Type:
		skip = 4
	case protowire.Fixed64Type:
		skip = 8
	default:
		return 0, 0, errNotAProtoList
	}
	return 0, 0, m.skip(skip)
}

func (m *protoMessage) skip(n uint64) error {
	if n > m.left {
		return errNotAProtoList
	}
	if _, err := io.CopyN(io.Discard, m.r, int64(n)); err != nil {
		return cutShort(err)
	}
	m.left -= n
	return nil
}

// eachProtoListItem reads what follows the magic number and gives item the bytes of each item in turn, in a room
// reused for the next.
func eachProtoListItem(r *bufio.Reader, item func(raw []byte) error) (metav1.ListMeta, error) {
	var meta metav1.ListMeta
	var buf bytes.Buffer
	envelope := protoMessage{r: r, left: math.MaxUint64}
	listed := false
	for {
		if _, err := r.Peek(1); err == io.EOF {
			if !listed {
				return meta, errNotAProtoList
			}
			return meta, nil
		} else if err != nil {
			return meta, err
		}
		num, size, err := envelope.next()
		if err != nil {
			return meta, err
		}
		if num != unknownRaw {
			if err := envelope.skip(size); err != nil {
				return meta, err
			}
			continue
		}
		listed = true
		list := protoMessage{r: r, left: size}
		for list.left > 0 {
			num, n, err := list.next()
			if err != nil {
				return meta, err
			}
			if num != listMetaField && num != listItemField {
				if err := list.skip(n); err != nil {
					return meta, err
				}
				continue
			}
			buf.Reset()
			// the buffer grows with what comes, not with what the answer says is coming
			if _, err := io.CopyN(&buf, r, int64(n)); err != nil {
				return meta, cutShort(err)
			}
			list.left -= n
			if num == listMetaField {
				err = meta.Unmarshal(buf.Bytes())
			} else {
				err = item(buf.Bytes())
			}
			if err != nil {
				return meta, err
			}
		}
	}
}

var listReaders = sync.Pool{New: func() any { return bufio.NewReaderSize(nil, 32<<10) }}

// eachItemOf reads body as what it is: protobuf by its magic number, else JSON. A server, or one in front of it, that
// has no protobuf answers JSON.
func eachItemOf(body io.Reader, ofProto, ofJSON func(raw []byte) error) (metav1.ListMeta, error) {
	br := listReaders.Get().(*bufio.Reader)
	br.Reset(body)
	defer func() { br.Reset(nil); listReaders.Put(br) }()
	head, err := br.Peek(len(protoMagic))
	if err != nil && err != io.EOF {
		return metav1.ListMeta{}, err
	}
	if bytes.Equal(head, protoMagic) {
		_, _ = br.Discard(len(protoMagic))
		return eachProtoListItem(br, ofProto)
	}
	return eachListItem(br, ofJSON)
}
