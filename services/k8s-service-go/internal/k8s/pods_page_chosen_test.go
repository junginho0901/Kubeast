package k8s

import (
	"context"
	"fmt"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

// With two or more namespaces chosen and no pod index to read from, a namespace the cluster refuses is a 403 that names it,
// never left out of the page without a word.
func TestListPodRowsChosen_ARefusedNamespaceIsNamedNotLeftOut(t *testing.T) {
	ctx := context.Background()
	pod := func(ns, name string) *corev1.Pod {
		return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name}}
	}
	cs := fake.NewSimpleClientset(pod("a", "p1"), pod("b", "p2"), pod("c", "p3"))
	rows, err := listPodRowsChosen(ctx, cs.CoreV1(), []string{"a", "c"})
	if err != nil || len(rows) != 2 {
		t.Fatalf("a and c, none refused: %d rows, %v", len(rows), err)
	}
	cs.PrependReactor("list", "pods", func(a k8stesting.Action) (bool, k8sruntime.Object, error) {
		if a.GetNamespace() == "b" {
			return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "", fmt.Errorf("no"))
		}
		return false, nil, nil
	})
	_, err = listPodRowsChosen(ctx, cs.CoreV1(), []string{"a", "b"})
	if !apierrors.IsForbidden(err) || !strings.Contains(err.Error(), "b") {
		t.Fatalf("a and b, b refused: want a 403 naming b, got %v", err)
	}
	// the one-namespace read keeps its old way (a refused namespace is the plain refusal there)
	if _, err := listPodRows(ctx, cs.CoreV1(), []string{"b"}); !apierrors.IsForbidden(err) {
		t.Fatalf("only b: %v", err)
	}
}
