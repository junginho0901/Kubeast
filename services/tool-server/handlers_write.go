// Write tool handler 모음. main.go 에서 추출 (Phase 3.6.f).
//
// 12개 write 도구: apply / create / create_from_url / delete / patch /
// annotate / remove_annotation / label / remove_label / scale / rollout /
// execute_command. 모두 args 파서 + manifestFromArgs/patchFromArgs +
// runKubectlWrite(WithInput) 만 사용.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
)

func handleApplyManifest(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	manifest, err := manifestFromArgs(args)
	if err != nil {
		return "", err
	}
	if err := admissionPolicyGateManifest(manifest); err != nil {
		return "", err
	}
	return inManifestNamespaces(ctx, headers, manifest, func(flags ...string) (string, error) {
		if err := applyCreateGate(ctx, headers, manifest); err != nil {
			return "", err
		}
		notice, err := gitopsGuardManifest(ctx, headers, manifest)
		if err != nil {
			return "", err
		}
		out, err := runKubectlWriteWithInput(ctx, headers, manifest, append([]string{"apply", "-f", "-"}, flags...)...)
		return withGitopsNotice(notice, out), err
	})
}

func handleCreateResource(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	manifest, err := manifestFromArgs(args)
	if err != nil {
		return "", err
	}
	if err := admissionPolicyGateManifest(manifest); err != nil {
		return "", err
	}
	return inManifestNamespaces(ctx, headers, manifest, func(flags ...string) (string, error) {
		return runKubectlWriteWithInput(ctx, headers, manifest, append([]string{"create", "-f", "-"}, flags...)...)
	})
}

// wholeArg is a whole number of 0 or more that a write is given: absent when the call holds none, ok false when what
// it holds is not one.
func wholeArg(args map[string]interface{}, key string, absent int) (int, bool) {
	raw := args[key]
	if raw == nil {
		return absent, true
	}
	n := argInt(args, key, -1)
	f, isFloat := raw.(float64)
	return n, n >= 0 && !(isFloat && (f != math.Trunc(f) || f > math.MaxInt32))
}

func notWhole(args map[string]interface{}, key string) error {
	given, _ := json.Marshal(args[key])
	return wrapBadRequest(fmt.Sprintf("%s must be a whole number of 0 or more, got %s; nothing was run", key, given))
}

func handleDeleteResource(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := argString(args, "resource_type", "")
	if resourceType == "" {
		return "", wrapBadRequest("resource_type parameter is required")
	}
	if err := admissionPolicyGate(resourceType); err != nil {
		return "", err
	}
	resourceName := argString(args, "resource_name", "")
	all := argBool(args, "all")
	if resourceName == "" && !all {
		return "", wrapBadRequest("resource_name parameter is required unless all=true")
	}
	namespace := argString(args, "namespace", "")
	// refused like a revision: dropping it would delete with another grace period than the one approved
	grace, ok := wholeArg(args, "grace_period", -1)
	if !ok {
		return "", notWhole(args, "grace_period")
	}
	force := argBool(args, "force")
	wait := argBool(args, "wait")
	ignoreNotFound := argBool(args, "ignore_not_found")

	return inNamespace(ctx, headers, &resourceType, resourceName, namespace, func(namespace string) (string, error) {
		notice, err := gitopsGuard(ctx, headers, resourceType, resourceName, namespace)
		if err != nil {
			return "", err
		}
		if all && namespace != "" && namespace != noNamespace {
			if err := everyOfNamespace(ctx, headers, resourceType, namespace); err != nil {
				return "", err
			}
		}
		cmdArgs := []string{"delete", resourceType}
		if resourceName != "" {
			cmdArgs = append(cmdArgs, resourceName)
		}
		if all {
			cmdArgs = append(cmdArgs, "--all")
		}
		if namespace != "" {
			cmdArgs = append(cmdArgs, "-n", namespace)
		}
		if grace >= 0 {
			cmdArgs = append(cmdArgs, "--grace-period", strconv.Itoa(grace))
		}
		if force {
			cmdArgs = append(cmdArgs, "--force")
		}
		// false is said too: kubectl waits by default, and with --all passes over what is not found
		if args["wait"] != nil && args["wait"] != "" {
			cmdArgs = append(cmdArgs, "--wait="+strconv.FormatBool(wait))
		}
		if args["ignore_not_found"] != nil && args["ignore_not_found"] != "" {
			cmdArgs = append(cmdArgs, "--ignore-not-found="+strconv.FormatBool(ignoreNotFound))
		}
		out, err := runKubectlWrite(ctx, headers, cmdArgs...)
		return withGitopsNotice(notice, out), err
	})
}

func handlePatchResource(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := argString(args, "resource_type", "")
	resourceName := argString(args, "resource_name", "")
	if resourceType == "" || resourceName == "" {
		return "", wrapBadRequest("resource_type and resource_name are required")
	}
	if err := admissionPolicyGate(resourceType); err != nil {
		return "", err
	}
	patchContent, err := patchFromArgs(args)
	if err != nil {
		return "", err
	}
	namespace := argString(args, "namespace", "")
	patchType := argString(args, "patch_type", "")

	return inNamespace(ctx, headers, &resourceType, resourceName, namespace, func(namespace string) (string, error) {
		notice, err := gitopsGuard(ctx, headers, resourceType, resourceName, namespace)
		if err != nil {
			return "", err
		}
		cmdArgs := []string{"patch", resourceType, resourceName, "-p", patchContent}
		if namespace != "" {
			cmdArgs = append(cmdArgs, "-n", namespace)
		}
		if patchType != "" {
			cmdArgs = append(cmdArgs, "--type", patchType)
		}
		out, err := runKubectlWrite(ctx, headers, cmdArgs...)
		return withGitopsNotice(notice, out), err
	})
}

func handleAnnotateResource(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := argString(args, "resource_type", "")
	resourceName := argString(args, "resource_name", "")
	if resourceType == "" || resourceName == "" {
		return "", wrapBadRequest("resource_type and resource_name are required")
	}
	if err := admissionPolicyGate(resourceType); err != nil {
		return "", err
	}
	annotations := argStringMap(args, "annotations")
	if len(annotations) == 0 {
		return "", wrapBadRequest("annotations parameter is required")
	}
	namespace := argString(args, "namespace", "")
	overwrite := argBool(args, "overwrite")

	return inNamespace(ctx, headers, &resourceType, resourceName, namespace, func(namespace string) (string, error) {
		notice, err := gitopsGuard(ctx, headers, resourceType, resourceName, namespace)
		if err != nil {
			return "", err
		}
		cmdArgs := []string{"annotate", resourceType, resourceName}
		for k, v := range annotations {
			cmdArgs = append(cmdArgs, fmt.Sprintf("%s=%s", k, v))
		}
		if namespace != "" {
			cmdArgs = append(cmdArgs, "-n", namespace)
		}
		if overwrite {
			cmdArgs = append(cmdArgs, "--overwrite")
		}
		out, err := runKubectlWrite(ctx, headers, cmdArgs...)
		return withGitopsNotice(notice, out), err
	})
}

func handleRemoveAnnotation(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := argString(args, "resource_type", "")
	resourceName := argString(args, "resource_name", "")
	if resourceType == "" || resourceName == "" {
		return "", wrapBadRequest("resource_type and resource_name are required")
	}
	if err := admissionPolicyGate(resourceType); err != nil {
		return "", err
	}
	keys := argStringSlice(args, "keys")
	if len(keys) == 0 {
		return "", wrapBadRequest("keys parameter is required")
	}
	namespace := argString(args, "namespace", "")
	overwrite := argBool(args, "overwrite")

	return inNamespace(ctx, headers, &resourceType, resourceName, namespace, func(namespace string) (string, error) {
		notice, err := gitopsGuard(ctx, headers, resourceType, resourceName, namespace)
		if err != nil {
			return "", err
		}
		cmdArgs := []string{"annotate", resourceType, resourceName}
		for _, k := range keys {
			cmdArgs = append(cmdArgs, fmt.Sprintf("%s-", k))
		}
		if namespace != "" {
			cmdArgs = append(cmdArgs, "-n", namespace)
		}
		if overwrite {
			cmdArgs = append(cmdArgs, "--overwrite")
		}
		out, err := runKubectlWrite(ctx, headers, cmdArgs...)
		return withGitopsNotice(notice, out), err
	})
}

func handleLabelResource(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := argString(args, "resource_type", "")
	resourceName := argString(args, "resource_name", "")
	if resourceType == "" || resourceName == "" {
		return "", wrapBadRequest("resource_type and resource_name are required")
	}
	if err := admissionPolicyGate(resourceType); err != nil {
		return "", err
	}
	labels := argStringMap(args, "labels")
	if len(labels) == 0 {
		return "", wrapBadRequest("labels parameter is required")
	}
	namespace := argString(args, "namespace", "")
	overwrite := argBool(args, "overwrite")

	return inNamespace(ctx, headers, &resourceType, resourceName, namespace, func(namespace string) (string, error) {
		notice, err := gitopsGuard(ctx, headers, resourceType, resourceName, namespace)
		if err != nil {
			return "", err
		}
		cmdArgs := []string{"label", resourceType, resourceName}
		for k, v := range labels {
			cmdArgs = append(cmdArgs, fmt.Sprintf("%s=%s", k, v))
		}
		if namespace != "" {
			cmdArgs = append(cmdArgs, "-n", namespace)
		}
		if overwrite {
			cmdArgs = append(cmdArgs, "--overwrite")
		}
		out, err := runKubectlWrite(ctx, headers, cmdArgs...)
		return withGitopsNotice(notice, out), err
	})
}

func handleRemoveLabel(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := argString(args, "resource_type", "")
	resourceName := argString(args, "resource_name", "")
	if resourceType == "" || resourceName == "" {
		return "", wrapBadRequest("resource_type and resource_name are required")
	}
	if err := admissionPolicyGate(resourceType); err != nil {
		return "", err
	}
	keys := argStringSlice(args, "keys")
	if len(keys) == 0 {
		return "", wrapBadRequest("keys parameter is required")
	}
	namespace := argString(args, "namespace", "")
	overwrite := argBool(args, "overwrite")

	return inNamespace(ctx, headers, &resourceType, resourceName, namespace, func(namespace string) (string, error) {
		notice, err := gitopsGuard(ctx, headers, resourceType, resourceName, namespace)
		if err != nil {
			return "", err
		}
		cmdArgs := []string{"label", resourceType, resourceName}
		for _, k := range keys {
			cmdArgs = append(cmdArgs, fmt.Sprintf("%s-", k))
		}
		if namespace != "" {
			cmdArgs = append(cmdArgs, "-n", namespace)
		}
		if overwrite {
			cmdArgs = append(cmdArgs, "--overwrite")
		}
		out, err := runKubectlWrite(ctx, headers, cmdArgs...)
		return withGitopsNotice(notice, out), err
	})
}

func handleScaleResource(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	resourceType := argString(args, "resource_type", "")
	resourceName := argString(args, "resource_name", "")
	if resourceType == "" || resourceName == "" {
		return "", wrapBadRequest("resource_type and resource_name are required")
	}
	if err := admissionPolicyGate(resourceType); err != nil {
		return "", err
	}
	replicas := argInt(args, "replicas", -1)
	if replicas < 0 {
		return "", wrapBadRequest("replicas parameter is required")
	}
	namespace := argString(args, "namespace", "")

	return inNamespace(ctx, headers, &resourceType, resourceName, namespace, func(namespace string) (string, error) {
		notice, err := gitopsGuard(ctx, headers, resourceType, resourceName, namespace)
		if err != nil {
			return "", err
		}
		cmdArgs := []string{"scale", resourceType, resourceName, "--replicas", strconv.Itoa(replicas)}
		if namespace != "" {
			cmdArgs = append(cmdArgs, "-n", namespace)
		}
		out, err := runKubectlWrite(ctx, headers, cmdArgs...)
		return withGitopsNotice(notice, out), err
	})
}

// rolloutReads reports whether a rollout action only reads.
func rolloutReads(action string) bool { return action == "status" || action == "history" }

func handleRollout(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	action := argString(args, "action", "")
	if action == "" {
		return "", wrapBadRequest("action parameter is required")
	}
	resourceType := argString(args, "resource_type", "")
	resourceName := argString(args, "resource_name", "")
	if resourceType == "" || resourceName == "" {
		return "", wrapBadRequest("resource_type and resource_name are required")
	}
	if err := admissionPolicyGate(resourceType); err != nil {
		return "", err
	}
	namespace := argString(args, "namespace", "")
	// a number that cannot be read is refused: dropping it would undo to the previous revision, not the one approved
	revision, ok := wholeArg(args, "revision", 0)
	if !ok {
		return "", notWhole(args, "revision")
	}
	timeout := argString(args, "timeout", "")

	return inNamespace(ctx, headers, &resourceType, resourceName, namespace, func(namespace string) (string, error) {
		var notice string
		if !rolloutReads(action) {
			var err error
			if notice, err = gitopsGuard(ctx, headers, resourceType, resourceName, namespace); err != nil {
				return "", err
			}
		}
		cmdArgs := []string{"rollout", action, fmt.Sprintf("%s/%s", resourceType, resourceName)}
		if namespace != "" {
			cmdArgs = append(cmdArgs, "-n", namespace)
		}
		if revision > 0 {
			flag := "--revision"
			if action == "undo" {
				flag = "--to-revision"
			}
			cmdArgs = append(cmdArgs, flag, strconv.Itoa(revision))
		}
		if timeout != "" {
			cmdArgs = append(cmdArgs, "--timeout", timeout)
		}
		run := runKubectlWrite
		if rolloutReads(action) {
			run = runKubectl
		}
		out, err := run(ctx, headers, cmdArgs...)
		return withGitopsNotice(notice, out), err
	})
}

// execWords is argStringSlice with an array's words whole, the spaces at their ends too: the card shows them so.
func execWords(args map[string]interface{}, key string) []string {
	list, ok := args[key].([]interface{})
	if !ok {
		return argStringSlice(args, key)
	}
	out := make([]string, len(list))
	for i, item := range list {
		out[i] = fmt.Sprint(item)
	}
	return out
}

func handleExecuteCommand(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	podName := argString(args, "pod_name", "")
	if podName == "" {
		return "", wrapBadRequest("pod_name parameter is required")
	}
	namespace := argString(args, "namespace", "")
	if namespace == "" {
		return "", namespaceNeeded("pod " + podName)
	}
	container := argString(args, "container", "")
	command := execWords(args, "command")
	if len(command) == 0 {
		command = execWords(args, "cmd")
	}
	if len(command) == 0 {
		return "", wrapBadRequest("command parameter is required")
	}

	cmdArgs := []string{"exec", podName, "-n", namespace}
	if container != "" {
		cmdArgs = append(cmdArgs, "-c", container)
	}
	cmdArgs = append(cmdArgs, "--")
	cmdArgs = append(cmdArgs, command...)
	return runKubectlWrite(ctx, headers, cmdArgs...)
}
