package anomaly

import (
	"hash/fnv"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/util/rand"
)

// Another workload whose name is a Deployment's name and one more part has its pods and ReplicaSet left out: the part
// after the Deployment's name is its own only when it can be a pod-template-hash.
func TestADeploymentDoesNotTakeASiblingsPods(t *testing.T) {
	cart := &Workload{Kind: "Deployment", Name: "cart"}
	re := regexp.MustCompile("^(?:" + cart.PodPattern() + ")$")
	for _, pod := range []string{"cart-db-x7k2p", "cart-cdc-x7k2p", "cart-web-x7k2p", "cart-proxy-x7k2p", "cart-v2-x7k2p"} {
		if re.MatchString(pod) {
			t.Errorf("%s is matched by %s", pod, cart.PodPattern())
		}
		set := pod[:strings.LastIndex(pod, "-")]
		if cart.OwnsPod([]map[string]interface{}{{"kind": "ReplicaSet", "name": set}}) {
			t.Errorf("a pod of ReplicaSet %s is taken for cart's", set)
		}
	}
}

// Every hash the Deployment controller makes is taken: it is SafeEncodeString of a 32-bit sum in decimal.
func TestADeploymentTakesEveryPodTemplateHash(t *testing.T) {
	cart := &Workload{Kind: "Deployment", Name: "cart"}
	re := regexp.MustCompile("^(?:" + cart.PodPattern() + ")$")
	sums := []uint32{1000, 99999, 4294967295}
	for i := range 2000 {
		h := fnv.New32a()
		h.Write([]byte(strconv.Itoa(i)))
		sums = append(sums, h.Sum32())
	}
	for _, sum := range sums {
		hash := rand.SafeEncodeString(strconv.FormatUint(uint64(sum), 10))
		if !re.MatchString("cart-" + hash + "-x7k2p") {
			t.Fatalf("hash %s of %d is not matched", hash, sum)
		}
		if !cart.OwnsPod([]map[string]interface{}{{"kind": "ReplicaSet", "name": "cart-" + hash}}) {
			t.Fatalf("ReplicaSet cart-%s is not cart's", hash)
		}
	}
}
