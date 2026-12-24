package controller

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/junginho0901/kubeast/model-config-controller-go/api/v1alpha1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
)

// A ModelConfig's status is read on the Custom resources screen and by the AI: a database that cannot be written says why,
// not which host, database and user the controller connects as.
func TestStatusOfAFailedDatabaseWriteHasNoHostDatabaseOrUser(t *testing.T) {
	clearDBLimitVars(t)
	scheme := runtime.NewScheme()
	_ = v1alpha1.AddToScheme(scheme)
	mc := &v1alpha1.ModelConfig{
		ObjectMeta: metav1.ObjectMeta{Name: "mc", Namespace: "ns", Generation: 1},
		Spec:       v1alpha1.ModelConfigSpec{Provider: "openai", Model: "m"},
	}
	cl := fake.NewClientBuilder().WithScheme(scheme).WithObjects(mc).WithStatusSubresource(mc).Build()
	cfg, err := dbConnConfig("postgresql://kubeuser:pw@db-primary.internal:5432/kubedb?sslmode=disable&connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	cfg.LookupFunc = func(context.Context, string) ([]string, error) { return []string{"127.0.0.1"}, nil }
	cfg.Port = 1
	r := &ModelConfigReconciler{Client: cl, Scheme: scheme}
	r.dbOnce.Do(func() {})
	r.db = stdlib.OpenDB(*cfg)
	defer r.db.Close()

	if _, err := r.Reconcile(context.Background(), ctrl.Request{NamespacedName: types.NamespacedName{Namespace: "ns", Name: "mc"}}); err != nil {
		t.Fatal(err)
	}
	var got v1alpha1.ModelConfig
	if err := cl.Get(context.Background(), types.NamespacedName{Namespace: "ns", Name: "mc"}, &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Message != "database unreachable (connection refused)" {
		t.Fatalf("message = %q", got.Status.Message)
	}
	for _, c := range got.Status.Conditions {
		for _, leak := range []string{"kubeuser", "kubedb", "db-primary", "127.0.0.1", "failed to connect"} {
			if strings.Contains(c.Message, leak) {
				t.Errorf("condition %s holds %q: %s", c.Type, leak, c.Message)
			}
		}
	}
}

func TestDatabaseFailureNamesTheReasonOnly(t *testing.T) {
	for _, c := range []struct {
		err  error
		want string
	}{
		{&pgconn.PgError{Code: "28P01", Message: `password authentication failed for user "kubeuser"`}, "database refused the sign-in"},
		{&pgconn.PgError{Code: "23505", Message: `duplicate key value violates unique constraint "model_configs_name_key"`}, "database refused the write (SQLSTATE 23505)"},
		{errors.New("failed to connect to `host=db.internal user=u database=d`: dial error (timeout: i/o timeout)"), "database did not answer in time"},
		{errors.New("failed to connect to `host=db.internal user=u database=d`: hostname resolving error (lookup db.internal: no such host)"), "database unreachable (no such host)"},
		{errors.New("something else on db.internal"), "database write failed"},
	} {
		if got := databaseFailure(context.Background(), c.err).Error(); got != c.want {
			t.Errorf("%v: got %q, want %q", c.err, got, c.want)
		}
	}
}
