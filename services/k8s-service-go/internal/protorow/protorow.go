// Package protorow cuts an object in the API server's protobuf to the fields a row reads, before the object is decoded.
package protorow

import (
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"unicode/utf8"

	"google.golang.org/protobuf/encoding/protowire"
)

// Keep is the fields kept of a message, by number; nil keeps all of it.
type Keep map[protowire.Number]Keep

// Of is the fields listed reads of whole, a Kubernetes type: listed names them as JSON does, whole's protobuf tags
// number them. It panics on a name whole does not have.
func Of[whole, listed any]() Keep {
	return keepOf(reflect.TypeFor[whole](), reflect.TypeFor[listed]())
}

func keepOf(whole, listed reflect.Type) Keep {
	if whole == listed {
		return nil
	}
	switch listed.Kind() {
	case reflect.Pointer, reflect.Slice:
		return keepOf(whole.Elem(), listed.Elem())
	case reflect.Map: // an entry is {1: key, 2: value}: the keys alone
		return Keep{1: nil}
	case reflect.Struct:
		keep := Keep{}
		for i := range listed.NumField() {
			f := listed.Field(i)
			if !keep.field(whole, jsonName(f), f.Type) {
				panic(fmt.Sprintf("%v has no field %q", whole, jsonName(f)))
			}
		}
		return keep
	}
	panic(fmt.Sprintf("%v is not %v", listed, whole))
}

// field keeps the field of whole called name, in whole or in a struct whole holds inline.
func (k Keep) field(whole reflect.Type, name string, listed reflect.Type) bool {
	for i := range whole.NumField() {
		f := whole.Field(i)
		_, tag, _ := strings.Cut(f.Tag.Get("protobuf"), ",")
		tag, _, _ = strings.Cut(tag, ",")
		n, err := strconv.ParseInt(tag, 10, 32)
		if err != nil {
			continue // kind and apiVersion, which a list's items come without
		}
		num := protowire.Number(n)
		if jsonName(f) == name {
			k[num] = keepOf(f.Type, listed)
			return true
		}
		if f.Anonymous {
			in := k[num]
			if in == nil {
				in = Keep{}
			}
			if in.field(f.Type, name, listed) {
				k[num] = in
				return true
			}
		}
	}
	return false
}

func jsonName(f reflect.StructField) string {
	name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
	return name
}

// Cut is msg with only the fields of keep. It is written over msg: what is kept is never longer than what it came from.
func Cut(msg []byte, keep Keep) ([]byte, error) { return cut(msg[:0], msg, keep) }

func cut(dst, msg []byte, keep Keep) ([]byte, error) {
	for len(msg) > 0 {
		num, typ, n := protowire.ConsumeTag(msg)
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		v := protowire.ConsumeFieldValue(num, typ, msg[n:])
		if v < 0 {
			return nil, protowire.ParseError(v)
		}
		field := msg[:n+v]
		msg = msg[n+v:]
		in, kept := keep[num]
		if !kept {
			continue
		}
		if in == nil || typ != protowire.BytesType {
			dst = append(dst, field...)
			continue
		}
		inner, _ := protowire.ConsumeBytes(field[n:])
		dst = append(dst, field[:n]...)
		at := len(dst)
		var err error
		if dst, err = cut(dst, inner, in); err != nil {
			return nil, err
		}
		// the length goes before what was kept, which moves up to make room for it
		size := len(dst) - at
		head := protowire.SizeVarint(uint64(size))
		dst = dst[:at+head+size]
		copy(dst[at+head:], dst[at:at+size])
		protowire.AppendVarint(dst[:at], uint64(size))
	}
	return dst, nil
}

// ValidText reports whether every string of a row is UTF-8. The API server's protobuf carries a string's bytes as they
// were stored, and its JSON has U+FFFD in place of the ones that are not UTF-8.
func ValidText(v any) bool {
	switch v := v.(type) {
	case string:
		return utf8.ValidString(v)
	case []string:
		for _, s := range v {
			if !utf8.ValidString(s) {
				return false
			}
		}
	case map[string]string:
		for k, s := range v {
			if !utf8.ValidString(k) || !utf8.ValidString(s) {
				return false
			}
		}
	case map[string]interface{}:
		for k, e := range v {
			if !utf8.ValidString(k) || !ValidText(e) {
				return false
			}
		}
	case []map[string]interface{}:
		for _, e := range v {
			if !ValidText(e) {
				return false
			}
		}
	}
	return true
}
