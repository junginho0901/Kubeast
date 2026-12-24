package connectioncheck

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// Probe is what the credential's own connection found: the same reads the registration's Test makes, plus who the
// cluster says the credential is.
type Probe struct {
	Version string
	Server  string
	UID     string
	// Err is why the API server could not be reached (nothing else was read).
	Err string
	// User and Groups are the credential's identity (SelfSubjectReview); ReviewErr says why they are not known.
	User      string
	Groups    []string
	ReviewErr string
	// ExecCommand is the credential plugin of the kubeconfig, "" for a token or a certificate.
	ExecCommand string
}

// impersonatorGroup is the group an EKS access entry has to give the credential.
const impersonatorGroup = "kubeast:impersonator"

// MinorOf is the minor of a server version such as v1.35.2-eks-1, 0 when it does not read.
func MinorOf(version string) int {
	v := strings.TrimPrefix(version, "v")
	parts := strings.SplitN(v, ".", 3)
	if len(parts) < 2 {
		return 0
	}
	n, err := strconv.Atoi(strings.TrimRight(parts[1], "+"))
	if err != nil {
		return 0
	}
	return n
}

// EKS reports whether the credential reaches the cluster through the AWS IAM authenticator.
func (p Probe) EKS() bool {
	return strings.Contains(p.ExecCommand, "aws")
}

// ConnectionRows are the A rows that come from the credential's own connection.
func ConnectionRows(p Probe) []Row {
	if p.Err != "" {
		return []Row{
			{ID: "api_server", State: Missing, Detail: p.Err},
			{ID: "kube_system_uid", State: Unchecked, Detail: "not read: the API server did not answer"},
			{ID: "credential_identity", State: Unchecked, Detail: "not read: the API server did not answer"},
		}
	}
	rows := []Row{{ID: "api_server", State: Ok, Detail: fmt.Sprintf("%s at %s", p.Version, p.Server)}}
	if p.UID != "" {
		rows = append(rows, Row{ID: "kube_system_uid", State: Ok, Detail: "the kube-system Namespace UID was read, so a duplicate registration is caught"})
	} else {
		rows = append(rows, Row{ID: "kube_system_uid", State: Warn,
			Detail: "the credential cannot get the kube-system Namespace: kubeast-impersonator is missing, or it is from before 2026-11-19",
			Fix:    &Fix{Kind: "command", Text: "scripts/render-target-rbac.sh -f values.yaml | kubectl --context <cluster> apply -f -", Doc: DocRBAC},
			Verify: "kubectl --context <cluster> get clusterrole kubeast-impersonator"})
	}
	rows = append(rows, identityRow(p))
	return rows
}

func identityRow(p Probe) Row {
	if p.ReviewErr != "" || p.User == "" {
		return Row{ID: "credential_identity", State: Unchecked, Detail: "the cluster did not say who the credential is: " + p.ReviewErr}
	}
	detail := fmt.Sprintf("the credential is %s in %s", p.User, strings.Join(p.Groups, ", "))
	if p.EKS() && !slices.Contains(p.Groups, impersonatorGroup) {
		return Row{ID: "credential_identity", State: Warn,
			Detail: detail + ": the access entry does not give it the group " + impersonatorGroup + ", which EKS does not check when the entry is made",
			Fix:    &Fix{Kind: "command", Text: "aws eks create-access-entry --cluster-name <cluster> --principal-arn <role-arn> --kubernetes-groups " + impersonatorGroup, Doc: DocRBAC}}
	}
	return Row{ID: "credential_identity", State: Ok, Detail: detail}
}

// ServerVersionRow says whether the server is new enough for what Kubeast has on: in-place resize needs 1.35, the
// FlowSchemas of the chart need 1.29.
func ServerVersionRow(version string, resizeOn bool) Row {
	minor := MinorOf(version)
	if minor == 0 {
		return Row{ID: "server_version_needs", State: Unchecked, Detail: "the server version was not read"}
	}
	if resizeOn && minor < 35 {
		return Row{ID: "server_version_needs", State: Warn, Detail: fmt.Sprintf("in-place resize is on and %s is older than 1.35, which serves the resize subresource", version)}
	}
	if minor < 29 {
		return Row{ID: "server_version_needs", State: Ok, Detail: version + " is older than 1.29: the FlowSchemas of multicluster.flowSchemas need 1.29"}
	}
	return Row{ID: "server_version_needs", State: Ok, Detail: version + " serves what Kubeast has on"}
}
