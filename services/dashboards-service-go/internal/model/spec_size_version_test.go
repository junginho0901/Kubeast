package model

import "testing"

// A dashboard saved at the cap stays one a save takes however many versions it has had: the digits of the version
// number do not count.
func TestSpecSizeDoesNotGrowWithTheVersionNumber(t *testing.T) {
	d := Dashboard{}
	d.Metadata.Version = 9
	nine, err := SpecSize(&d)
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []int{10, 100, 100000} {
		d.Metadata.Version = v
		n, err := SpecSize(&d)
		if err != nil || n != nine {
			t.Errorf("version %d: %d bytes, version 9: %d (%v)", v, n, nine, err)
		}
		if d.Metadata.Version != v {
			t.Fatalf("the document was changed")
		}
	}
}
