package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"io"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	utiljson "k8s.io/apimachinery/pkg/util/json"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
)

// The typed clients read a list whole: the answer's bytes, then every object decoded whole (its field managers, its
// annotations with kubectl's copy of the object, a pod template's environment values), all held until the rows are
// made, by every caller at once. The list GETs of the screens a crowd keeps open (Deployments, ConfigMaps, PVCs, a
// namespace's pods) read the API server's JSON as it comes instead, one item at a time, and decode of each only what its
// row reads (the row packages' RowOfJSON), as the CRD list does (crdrow.Rows).

// listJSON asks rc for the list of resource in namespace ("" for every namespace) with opts, as JSON, and gives item
// the bytes of each item in turn, in a room reused for the next. It returns the list's metadata, whose continue token
// pages a read. A refusal is the API server's own error.
func listJSON(ctx context.Context, rc rest.Interface, namespace, resource string, opts metav1.ListOptions, item func(raw []byte) error) (metav1.ListMeta, error) {
	body, err := rc.Get().NamespaceIfScoped(namespace, namespace != "").Resource(resource).
		VersionedParams(&opts, scheme.ParameterCodec).SetHeader("Accept", "application/json").Stream(ctx)
	if err != nil {
		return metav1.ListMeta{}, err
	}
	defer body.Close()
	return eachListItem(body, item)
}

// listRows is the rows row makes of each item of the list of resource in namespace, read as listJSON reads it.
func listRows(ctx context.Context, rc rest.Interface, namespace, resource string, row func(raw []byte) (map[string]interface{}, error)) ([]map[string]interface{}, error) {
	rows := []map[string]interface{}{}
	_, err := listJSON(ctx, rc, namespace, resource, metav1.ListOptions{}, func(raw []byte) error {
		r, err := row(raw)
		if err != nil {
			return err
		}
		rows = append(rows, r)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return rows, nil
}

var errNotAList = errors.New("the answer is not a list")

// eachListItem walks a list object as JSON (its fields in any order, items null or a list) and gives item each item's
// bytes; what follows the object is an error.
func eachListItem(r io.Reader, item func(raw []byte) error) (metav1.ListMeta, error) {
	var meta metav1.ListMeta
	dec := json.NewDecoder(r)
	if err := listDelim(dec, '{'); err != nil {
		return meta, err
	}
	var raw json.RawMessage
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return meta, err
		}
		switch key {
		case "items":
			start, err := dec.Token()
			if err != nil {
				return meta, err
			}
			if start == nil {
				continue
			}
			if start != json.Delim('[') {
				return meta, errNotAList
			}
			for dec.More() {
				if err := dec.Decode(&raw); err != nil {
					return meta, err
				}
				if err := item(raw); err != nil {
					return meta, err
				}
			}
			if err := listDelim(dec, ']'); err != nil {
				return meta, err
			}
		case "metadata":
			if err := dec.Decode(&raw); err != nil {
				return meta, err
			}
			if err := utiljson.Unmarshal(raw, &meta); err != nil {
				return meta, err
			}
		default:
			if err := dec.Decode(&raw); err != nil {
				return meta, err
			}
		}
	}
	if err := listDelim(dec, '}'); err != nil {
		return meta, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return meta, errNotAList
	}
	return meta, nil
}

func listDelim(dec *json.Decoder, want json.Delim) error {
	t, err := dec.Token()
	if err != nil {
		return err
	}
	if t != want {
		return errNotAList
	}
	return nil
}
