{{- /*
The credential Kubeast connects with on a cluster it does not run in (templates/target-rbac-configmap.yaml, key
credential.yaml): a ServiceAccount, the Secret the cluster fills with its token, and the bindings to the
impersonator roles. The Secret holds no value here: the target cluster writes the token into it.
*/ -}}
{{- define "kubeast.targetCredential" -}}
apiVersion: v1
kind: ServiceAccount
metadata:
  name: kubeast
  namespace: kube-system
  labels:
    {{- include "kubeast.labels" . | nindent 4 }}
---
apiVersion: v1
kind: Secret
type: kubernetes.io/service-account-token
metadata:
  name: kubeast-token
  namespace: kube-system
  annotations:
    kubernetes.io/service-account.name: kubeast
  labels:
    {{- include "kubeast.labels" . | nindent 4 }}
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: kubeast-impersonator-sa
  labels:
    {{- include "kubeast.labels" . | nindent 4 }}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: kubeast-impersonator
subjects:
  - kind: ServiceAccount
    name: kubeast
    namespace: kube-system
{{- if .Values.auth.impersonation.customRoles }}
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: kubeast-impersonator-custom-roles-sa
  labels:
    {{- include "kubeast.labels" . | nindent 4 }}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: kubeast-impersonator-custom-roles
subjects:
  - kind: ServiceAccount
    name: kubeast
    namespace: kube-system
{{- end }}
{{- end }}
