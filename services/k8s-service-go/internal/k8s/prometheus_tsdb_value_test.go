package k8s

import "testing"

// Numbers read and kept before the registration gained a cluster value are not given after it.
func TestAKeptTSDBStatusEndsWhenTheServiceGainsAClusterValue(t *testing.T) {
	s := proxyAnswering(t, func() (int, string) { return 200, `{"status":"success","data":` + tsdbBody + `}` })
	forgetTSDB()
	if st, shared, err := s.PrometheusTSDBStatus(metricsReader("a")); st == nil || shared || err != nil {
		t.Fatal(st, shared, err)
	}
	was := s.defaultBundle.Load()
	svc := *was.promSvc
	svc.valueNotApplied = true
	s.defaultBundle.Store(&clientBundle{clientset: was.clientset, prom: was.prom, promSvc: &svc})
	if st, shared, err := s.PrometheusTSDBStatus(metricsReader("a")); st != nil || !shared || err != nil {
		t.Errorf("given %v shared %v err %v", st != nil, shared, err)
	}
}
