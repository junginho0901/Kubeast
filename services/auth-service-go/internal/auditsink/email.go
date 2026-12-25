package auditsink

import (
	"context"

	"github.com/junginho0901/kubeast/services/pkg/notify"
)

// EmailConfig: one mail per batch over SMTP. tls = starttls (default, port
// 587), tls (implicit, 465) or none (a local relay such as Mailpit). Login
// comes from the sink Secret (username, password) and is refused without TLS.
type EmailConfig struct {
	Host string   `yaml:"host"`
	Port int      `yaml:"port"`
	TLS  string   `yaml:"tls"`
	From string   `yaml:"from"`
	To   []string `yaml:"to"`
}

type emailSink struct{ n *notify.Email }

func newEmailSink(s SinkConfig) (Sink, error) {
	c := s.Email
	v := notify.EmailValues{Host: c.Host, Port: c.Port, TLS: c.TLS, Username: s.secret("username"), Password: s.secret("password")}
	n, err := notify.NewEmail(notify.EmailConfig{From: c.From, To: c.To},
		func() (notify.EmailValues, error) { return v, nil }, installerRule)
	if err != nil {
		return nil, named(err)
	}
	return &emailSink{n: n}, nil
}

func (e *emailSink) Send(ctx context.Context, events []Event) error {
	return e.n.Send(ctx, batchOf(events))
}
