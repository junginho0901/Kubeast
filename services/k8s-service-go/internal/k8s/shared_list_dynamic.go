package k8s

import (
	"context"
	"errors"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/dynamic"
)

// errListOnly is what a call of the list-only dynamic client other than List gets, nothing sent.
var errListOnly = errors.New("the shared list reads' dynamic client lists only")

// listOnlyDynamic is the dynamic client a shared list read reads with (listDynamicCtx): the cluster's kubeast:cache
// dynamic client passing List alone, and every other call refused before anything is sent. It holds the inner client by
// a field and not by embedding, so a method client-go adds does not pass silently but stops the build. A zero value
// refuses every call, List too.
type listOnlyDynamic struct {
	d dynamic.Interface
}

func (l listOnlyDynamic) Resource(gvr schema.GroupVersionResource) dynamic.NamespaceableResourceInterface {
	return listOnlyResource{d: l.d, gvr: gvr}
}

// listOnlyResource is one resource of listOnlyDynamic, of one namespace when ns is set.
type listOnlyResource struct {
	d   dynamic.Interface
	gvr schema.GroupVersionResource
	ns  string
	set bool
}

func (r listOnlyResource) Namespace(ns string) dynamic.ResourceInterface {
	r.ns, r.set = ns, true
	return r
}

func (r listOnlyResource) List(ctx context.Context, opts metav1.ListOptions) (*unstructured.UnstructuredList, error) {
	if r.d == nil {
		return nil, errListOnly
	}
	if r.set {
		return r.d.Resource(r.gvr).Namespace(r.ns).List(ctx, opts)
	}
	return r.d.Resource(r.gvr).List(ctx, opts)
}

func (listOnlyResource) Create(context.Context, *unstructured.Unstructured, metav1.CreateOptions, ...string) (*unstructured.Unstructured, error) {
	return nil, errListOnly
}

func (listOnlyResource) Update(context.Context, *unstructured.Unstructured, metav1.UpdateOptions, ...string) (*unstructured.Unstructured, error) {
	return nil, errListOnly
}

func (listOnlyResource) UpdateStatus(context.Context, *unstructured.Unstructured, metav1.UpdateOptions) (*unstructured.Unstructured, error) {
	return nil, errListOnly
}

func (listOnlyResource) Delete(context.Context, string, metav1.DeleteOptions, ...string) error {
	return errListOnly
}

func (listOnlyResource) DeleteCollection(context.Context, metav1.DeleteOptions, metav1.ListOptions) error {
	return errListOnly
}

func (listOnlyResource) Get(context.Context, string, metav1.GetOptions, ...string) (*unstructured.Unstructured, error) {
	return nil, errListOnly
}

func (listOnlyResource) Watch(context.Context, metav1.ListOptions) (watch.Interface, error) {
	return nil, errListOnly
}

func (listOnlyResource) Patch(context.Context, string, types.PatchType, []byte, metav1.PatchOptions, ...string) (*unstructured.Unstructured, error) {
	return nil, errListOnly
}

func (listOnlyResource) Apply(context.Context, string, *unstructured.Unstructured, metav1.ApplyOptions, ...string) (*unstructured.Unstructured, error) {
	return nil, errListOnly
}

func (listOnlyResource) ApplyStatus(context.Context, string, *unstructured.Unstructured, metav1.ApplyOptions) (*unstructured.Unstructured, error) {
	return nil, errListOnly
}
