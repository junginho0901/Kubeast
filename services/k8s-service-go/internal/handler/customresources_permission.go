package handler

import (
	"net/http"
	"slices"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
)

// customResourceName is the permission name of an object the custom resource routes reach: its Kind's own where the
// console's screens of that Kind read this group, else "customresource" (another group's Gateway).
func customResourceName(group, plural, kind string) string {
	if k8s.IsPolicyReportResource(group, plural) {
		return "policyreport"
	}
	if own, ok := ws.ResourceGroup(plural); ok && own == group {
		return permResource(kind)
	}
	return "customresource"
}

// ownReadPermission is the read a kind asks besides resource.objects.read: one some route of its own asks
// (readsAskTheirOwn), "" for none.
func ownReadPermission(name string) string {
	permission := "resource." + name + ".read"
	for _, asked := range readsAskTheirOwn {
		if asked == permission {
			return permission
		}
	}
	return ""
}

// requireCustomResourcePermission holds a custom resource route to the permissions of the kind it names: the kind's
// delete, and for a read the kind's own read where it has one.
func (h *Handler) requireCustomResourcePermission(r *http.Request, verb string) error {
	group, plural := chi.URLParam(r, "group"), chi.URLParam(r, "plural")
	kind, err := h.svc.CustomResourceKind(r.Context(), group, chi.URLParam(r, "version"), plural)
	if err != nil {
		// a delete with no kind to name asks the custom resource permission before it says why there is none
		if verb == "delete" {
			if denied := h.requirePermissionForCluster(r, "resource.customresource.delete"); denied != nil {
				return denied
			}
		}
		return err
	}
	name := customResourceName(group, plural, kind)
	if verb == "delete" {
		return h.requirePermissionForCluster(r, "resource."+name+".delete")
	}
	if permission := ownReadPermission(name); permission != "" {
		return h.requirePermissionForCluster(r, permission)
	}
	return nil
}

// leaveOutUnreadableKinds drops from the list of every custom resource the kinds whose own read the caller lacks, and
// names them among the refused ones.
func (h *Handler) leaveOutUnreadableKinds(r *http.Request, data *k8s.CustomResourceInstances) {
	data.Items = slices.DeleteFunc(data.Items, func(item map[string]interface{}) bool {
		group, _ := item["group"].(string)
		kind, _ := item["kind"].(string)
		crd, _ := item["crd_name"].(string)
		plural, _, _ := strings.Cut(crd, ".")
		permission := ownReadPermission(customResourceName(group, plural, kind))
		if permission == "" || h.canForCluster(r, permission) {
			return false
		}
		if !slices.Contains(data.ForbiddenKinds, kind) {
			data.ForbiddenKinds = append(data.ForbiddenKinds, kind)
			slices.Sort(data.ForbiddenKinds)
		}
		return true
	})
}
