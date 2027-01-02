package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	configmaprow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/configmap"
	secretrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/secret"
)

// GetConfigMaps lists configmaps in a namespace, each the row configmaprow.Info builds, read one at a time with
// no value decoded (listItems).
func (s *Service) GetConfigMaps(ctx context.Context, namespace string) ([]map[string]interface{}, error) {
	rows, err := s.configMapRows(ctx, namespace)
	if err != nil {
		return nil, fmt.Errorf("list configmaps: %w", err)
	}
	return rows, nil
}

// GetAllConfigMaps lists configmaps across all namespaces, as GetConfigMaps reads them.
func (s *Service) GetAllConfigMaps(ctx context.Context) ([]map[string]interface{}, error) {
	return s.listAcrossNamespaces(ctx, func(ns string) ([]map[string]interface{}, error) {
		rows, err := s.configMapRows(ctx, ns)
		if err != nil {
			return nil, fmt.Errorf("list all configmaps: %w", err)
		}
		return rows, nil
	})
}

func (s *Service) configMapRows(ctx context.Context, namespace string) ([]map[string]interface{}, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	return listRows(ctx, cs.CoreV1().RESTClient(), namespace, "configmaps", itemRow{configmaprow.RowOfProto, configmaprow.RowOfJSON})
}

// DescribeConfigMap returns detailed info about a configmap.
func (s *Service) DescribeConfigMap(ctx context.Context, namespace, name string) (map[string]interface{}, error) {
	cm, err := s.clientsetCtx(ctx).CoreV1().ConfigMaps(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("get configmap %s/%s: %w", namespace, name, err)
	}

	// Data entries (key-value)
	dataEntries := make(map[string]string, len(cm.Data))
	for k, v := range cm.Data {
		dataEntries[k] = v
	}

	result := configmaprow.Info(cm)
	result["binary_count"] = len(cm.BinaryData)
	result["data"] = dataEntries
	result["annotations"] = cm.Annotations
	result["uid"] = string(cm.UID)
	result["resource_version"] = cm.ResourceVersion

	// Immutable — true 면 update 불가. Secret 은 이미 노출, ConfigMap 도 일관성.
	if cm.Immutable != nil {
		result["immutable"] = *cm.Immutable
	}

	// Events
	events, eventsErr := s.objectEvents(ctx, namespace, "ConfigMap", name)
	setEvents(result, events, eventsErr, about(cm.UID))

	return result, nil
}

// DeleteConfigMap deletes a configmap.
func (s *Service) DeleteConfigMap(ctx context.Context, namespace, name string) error {
	return s.clientsetCtx(ctx).CoreV1().ConfigMaps(namespace).Delete(ctx, name, metav1.DeleteOptions{})
}

// GetConfigMapYAML returns a configmap as YAML.
func (s *Service) GetConfigMapYAML(ctx context.Context, namespace, name string) (string, error) {
	cacheKey := s.clusterCacheKey(ctx, yamlCacheKey(corev1.Resource("configmaps"), namespace, name))

	var cached string
	if s.cache.Get(ctx, cacheKey, &cached) {
		return cached, nil
	}

	cm, err := s.clientsetCtx(ctx).CoreV1().ConfigMaps(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return "", fmt.Errorf("get configmap %s/%s: %w", namespace, name, err)
	}

	cm.ManagedFields = nil
	data, err := json.Marshal(cm)
	if err != nil {
		return "", fmt.Errorf("marshal configmap: %w", err)
	}

	yamlStr := jsonToYAML(data)
	s.cache.Set(ctx, cacheKey, yamlStr, 10*time.Second)
	return yamlStr, nil
}

// GetSecrets lists secrets in a namespace (data values masked).
func (s *Service) GetSecrets(ctx context.Context, namespace string) ([]map[string]interface{}, error) {
	secretList, err := s.clientsetCtx(ctx).CoreV1().Secrets(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list secrets: %w", err)
	}
	return formatSecretList(secretList.Items), nil
}

// GetAllSecrets lists secrets across all namespaces (data values masked).
func (s *Service) GetAllSecrets(ctx context.Context) ([]map[string]interface{}, error) {
	return s.listAcrossNamespaces(ctx, func(ns string) ([]map[string]interface{}, error) {
		secretList, err := s.clientsetCtx(ctx).CoreV1().Secrets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, fmt.Errorf("list all secrets: %w", err)
		}
		return formatSecretList(secretList.Items), nil
	})
}

func formatSecretList(items []corev1.Secret) []map[string]interface{} {
	result := make([]map[string]interface{}, 0, len(items))
	for i := range items {
		result = append(result, secretrow.Info(&items[i]))
	}
	return result
}

// DescribeSecret returns detailed info about a secret.
// When canReveal is true (write/admin), the data values are included as text, not base64.
// When false (read), only key names and sizes are returned.
func (s *Service) DescribeSecret(ctx context.Context, namespace, name string, canReveal bool) (map[string]interface{}, error) {
	secret, err := s.clientsetCtx(ctx).CoreV1().Secrets(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("get secret %s/%s: %w", namespace, name, err)
	}

	dataSizes := make(map[string]int, len(secret.Data))
	for k, v := range secret.Data {
		dataSizes[k] = len(v)
	}

	result := secretrow.Info(secret)
	result["data_sizes"] = dataSizes
	result["can_reveal"] = canReveal
	result["annotations"] = secretAnnotations(secret.Annotations)
	result["uid"] = string(secret.UID)
	result["resource_version"] = secret.ResourceVersion

	// The values as text (not base64) for write/admin users
	if canReveal {
		dataValues := make(map[string]string, len(secret.Data))
		for k, v := range secret.Data {
			dataValues[k] = string(v)
		}
		result["data_values"] = dataValues
	}

	if secret.Immutable != nil {
		result["immutable"] = *secret.Immutable
	}

	// Owner references
	if len(secret.OwnerReferences) > 0 {
		owners := make([]map[string]interface{}, 0, len(secret.OwnerReferences))
		for _, ref := range secret.OwnerReferences {
			owners = append(owners, map[string]interface{}{
				"kind": ref.Kind,
				"name": ref.Name,
				"uid":  string(ref.UID),
			})
		}
		result["owner_references"] = owners
	}

	// Events
	events, eventsErr := s.objectEvents(ctx, namespace, "Secret", name)
	setEvents(result, events, eventsErr, about(secret.UID))

	return result, nil
}

// DeleteSecret deletes a secret.
func (s *Service) DeleteSecret(ctx context.Context, namespace, name string) error {
	return s.clientsetCtx(ctx).CoreV1().Secrets(namespace).Delete(ctx, name, metav1.DeleteOptions{})
}

// GetSecretYAML returns a secret as YAML.
// When canReveal is false (read), data values are masked with "***".
func (s *Service) GetSecretYAML(ctx context.Context, namespace, name string, canReveal bool) (string, error) {
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "secrets"}
	obj, err := s.GetResource(ctx, gvr, namespace, name)
	if err != nil {
		return "", fmt.Errorf("get secret %s/%s: %w", namespace, name, err)
	}

	obj.SetManagedFields(nil)

	if !canReveal {
		MaskSecretObject(obj.Object)
	}

	rawData, err := json.Marshal(obj.Object)
	if err != nil {
		return "", fmt.Errorf("marshal secret: %w", err)
	}

	return jsonToYAML(rawData), nil
}

// SecretMask stands in for a Secret's value for a caller without resource.secret.reveal.
const SecretMask = "***"

// lastAppliedAnnotation: kubectl apply keeps the object it applied here, so on a Secret it repeats the values,
// plain stringData included. It stays listed, as the screen shows every annotation.
const lastAppliedAnnotation = "kubectl.kubernetes.io/last-applied-configuration"

// MaskSecretObject blanks a Secret object's data, stringData and last-applied annotation in place.
func MaskSecretObject(obj map[string]interface{}) {
	for _, key := range []string{"data", "stringData"} {
		if m, ok := obj[key].(map[string]interface{}); ok {
			for k := range m {
				m[k] = SecretMask
			}
		}
	}
	if md, ok := obj["metadata"].(map[string]interface{}); ok {
		if ann, ok := md["annotations"].(map[string]interface{}); ok {
			if _, ok := ann[lastAppliedAnnotation]; ok {
				ann[lastAppliedAnnotation] = SecretMask
			}
		}
	}
}

// secretAnnotations is a Secret's annotations for a describe answer, the last-applied one masked for every caller:
// with reveal its values are in data_values, which the screen hides until Show (kubectl describe leaves it out).
func secretAnnotations(annotations map[string]string) map[string]string {
	if _, ok := annotations[lastAppliedAnnotation]; !ok {
		return annotations
	}
	out := make(map[string]string, len(annotations))
	for k, v := range annotations {
		out[k] = v
	}
	out[lastAppliedAnnotation] = SecretMask
	return out
}

// sortedKeys lists a map's keys in one order: a map's own differs per computation. An empty map gives [], not null.
func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
