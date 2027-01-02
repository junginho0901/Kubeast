package pvc

import (
	corev1 "k8s.io/api/core/v1"
	utiljson "k8s.io/apimachinery/pkg/util/json"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/protorow"
)

// kept is what a row reads of an item in the API server's protobuf: the fields of listed.
var kept = protorow.Of[corev1.PersistentVolumeClaim, listed]()

// RowOfProto is RowOfJSON for an item in the API server's protobuf. It writes over raw, cutting the item to what Info
// reads before it is decoded.
func RowOfProto(raw []byte) (map[string]interface{}, error) {
	raw, err := protorow.Cut(raw, kept)
	if err != nil {
		return nil, err
	}
	var c corev1.PersistentVolumeClaim
	if err := c.Unmarshal(raw); err != nil {
		return nil, err
	}
	row := Info(&c)
	if protorow.ValidText(row) {
		return row, nil
	}
	// a string that is not UTF-8: the row of the JSON the API server would have sent for it
	// a copy: handing c itself to the encoder would move every item's object to the heap
	whole := c
	asJSON, err := utiljson.Marshal(&whole)
	if err != nil {
		return nil, err
	}
	return RowOfJSON(asJSON)
}
