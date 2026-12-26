// The API group of each kind that has a drawer of its own ('' = core).
export const DRAWER_GROUPS: Record<string, string> = {
  Pod: '', Node: '', Namespace: '', Service: '', ConfigMap: '', Secret: '', ServiceAccount: '', Endpoints: '',
  PersistentVolume: '', PersistentVolumeClaim: '', ResourceQuota: '', LimitRange: '',
  Deployment: 'apps', StatefulSet: 'apps', DaemonSet: 'apps', ReplicaSet: 'apps', Job: 'batch', CronJob: 'batch',
  HorizontalPodAutoscaler: 'autoscaling', VerticalPodAutoscaler: 'autoscaling.k8s.io', PodDisruptionBudget: 'policy',
  Ingress: 'networking.k8s.io', IngressClass: 'networking.k8s.io', NetworkPolicy: 'networking.k8s.io', EndpointSlice: 'discovery.k8s.io',
  StorageClass: 'storage.k8s.io', VolumeAttachment: 'storage.k8s.io',
  Role: 'rbac.authorization.k8s.io', RoleBinding: 'rbac.authorization.k8s.io', ClusterRole: 'rbac.authorization.k8s.io', ClusterRoleBinding: 'rbac.authorization.k8s.io',
  PriorityClass: 'scheduling.k8s.io', RuntimeClass: 'node.k8s.io', Lease: 'coordination.k8s.io',
  MutatingWebhookConfiguration: 'admissionregistration.k8s.io', ValidatingWebhookConfiguration: 'admissionregistration.k8s.io',
  ValidatingAdmissionPolicy: 'admissionregistration.k8s.io', MutatingAdmissionPolicy: 'admissionregistration.k8s.io',
  CustomResourceDefinition: 'apiextensions.k8s.io',
  Gateway: 'gateway.networking.k8s.io', GatewayClass: 'gateway.networking.k8s.io', HTTPRoute: 'gateway.networking.k8s.io',
  GRPCRoute: 'gateway.networking.k8s.io', ReferenceGrant: 'gateway.networking.k8s.io', BackendTLSPolicy: 'gateway.networking.k8s.io',
  DeviceClass: 'resource.k8s.io', ResourceClaim: 'resource.k8s.io', ResourceClaimTemplate: 'resource.k8s.io', ResourceSlice: 'resource.k8s.io',
}
