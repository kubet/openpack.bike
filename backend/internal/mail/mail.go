// Package mail sends the few emails the backend needs (sign-in codes).
package mail

import (
	"context"
	"fmt"
	"log/slog"
	"net/smtp"
	"strings"
)

type Mailer interface {
	Send(ctx context.Context, to, subject, body string) error
}

// Log writes mail to the log instead of sending it: for development.
type Log struct{}

func (Log) Send(_ context.Context, to, subject, body string) error {
	slog.Info("mail (not sent: development)", "to", to, "subject", subject, "body", body)
	return nil
}

// SMTP sends through an SMTP relay with PLAIN auth over STARTTLS.
type SMTP struct {
	Addr, Username, Password, From string
}

func (m SMTP) Send(_ context.Context, to, subject, body string) error {
	if strings.ContainsAny(to, "\r\n") || strings.ContainsAny(subject, "\r\n") {
		return fmt.Errorf("mail: header injection")
	}
	host := m.Addr
	if i := strings.LastIndex(host, ":"); i >= 0 {
		host = host[:i]
	}
	msg := "From: " + m.From + "\r\nTo: " + to + "\r\nSubject: " + subject + "\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" + body
	return smtp.SendMail(m.Addr, smtp.PlainAuth("", m.Username, m.Password, host), m.From, []string{to}, []byte(msg))
}
