// Package auth holds the pieces of signing in that are not HTTP: session tokens, one-time email
// codes, guest tokens, and names and emails as the backend accepts them.
package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"net/mail"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// NewSessionToken returns a session token for the cookie and the hash the database keeps.
func NewSessionToken() (token string, hash []byte) {
	var b [32]byte
	rand.Read(b[:])
	token = base64.RawURLEncoding.EncodeToString(b[:])
	return token, HashToken(token)
}

func HashToken(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}

// NewCode returns a six-digit sign-in code.
func NewCode() string {
	n, _ := rand.Int(rand.Reader, big.NewInt(1_000_000))
	return fmt.Sprintf("%06d", n.Int64())
}

// Keyed signs and checks with the server secret: sign-in code hashes (so a leaked database can't be
// brute-forced back to live codes without the secret) and guest tokens.
type Keyed struct{ secret []byte }

func NewKeyed(secret []byte) Keyed { return Keyed{secret: secret} }

func (k Keyed) mac(parts ...string) []byte {
	m := hmac.New(sha256.New, k.secret)
	for _, p := range parts {
		m.Write([]byte(p))
		m.Write([]byte{0})
	}
	return m.Sum(nil)
}

func (k Keyed) CodeHash(email, code string) []byte {
	return k.mac("code", strings.ToLower(email), code)
}

func (k Keyed) CodeMatches(email, code string, hash []byte) bool {
	return subtle.ConstantTimeCompare(k.CodeHash(email, code), hash) == 1
}

// Guest is a rider without an account: a stable id and name for the free lobbies, nothing stored.
type Guest struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ExpiresAt int64  `json:"expiresAt"`
}

// GuestToken is "g1.<id>.<name, base64url>.<expiry ms>.<signature>": the realtime server can check
// it with the secret alone, no database.
func (k Keyed) GuestToken(g Guest) string {
	name := base64.RawURLEncoding.EncodeToString([]byte(g.Name))
	exp := strconv.FormatInt(g.ExpiresAt, 10)
	sig := base64.RawURLEncoding.EncodeToString(k.mac("guest", g.ID, name, exp))
	return "g1." + g.ID + "." + name + "." + exp + "." + sig
}

var ErrBadToken = errors.New("bad token")

// StateToken ties an app-connection round trip (OAuth state) to a rider for a few minutes.
func (k Keyed) StateToken(userID string, exp time.Time) string {
	e := strconv.FormatInt(exp.UnixMilli(), 10)
	return userID + "." + e + "." + base64.RawURLEncoding.EncodeToString(k.mac("state", userID, e))
}

// ParseState returns the rider a state token belongs to, if it is genuine and not expired.
func (k Keyed) ParseState(token string, now time.Time) (string, error) {
	p := strings.Split(token, ".")
	if len(p) != 3 {
		return "", ErrBadToken
	}
	sig, err := base64.RawURLEncoding.DecodeString(p[2])
	if err != nil || !hmac.Equal(sig, k.mac("state", p[0], p[1])) {
		return "", ErrBadToken
	}
	if exp, err := strconv.ParseInt(p[1], 10, 64); err != nil || exp <= now.UnixMilli() {
		return "", ErrBadToken
	}
	return p[0], nil
}

func (k Keyed) ParseGuest(token string, now time.Time) (Guest, error) {
	p := strings.Split(token, ".")
	if len(p) != 5 || p[0] != "g1" {
		return Guest{}, ErrBadToken
	}
	sig, err := base64.RawURLEncoding.DecodeString(p[4])
	if err != nil || !hmac.Equal(sig, k.mac("guest", p[1], p[2], p[3])) {
		return Guest{}, ErrBadToken
	}
	exp, err := strconv.ParseInt(p[3], 10, 64)
	if err != nil || exp <= now.UnixMilli() {
		return Guest{}, ErrBadToken
	}
	name, err := base64.RawURLEncoding.DecodeString(p[2])
	if err != nil {
		return Guest{}, ErrBadToken
	}
	return Guest{ID: p[1], Name: string(name), ExpiresAt: exp}, nil
}

// CleanName trims a display name and checks it: 1 to 24 characters, no control characters.
func CleanName(name string) (string, error) {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" || utf8.RuneCountInString(name) > 24 {
		return "", errors.New("name must be 1 to 24 characters")
	}
	for _, r := range name {
		if unicode.IsControl(r) || r == unicode.ReplacementChar {
			return "", errors.New("name has characters that can't be shown")
		}
	}
	return name, nil
}

// CleanEmail lowercases and checks an address; only a bare address is accepted.
func CleanEmail(email string) (string, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	a, err := mail.ParseAddress(email)
	if err != nil || a.Address != email || len(email) > 254 || !strings.Contains(email[strings.LastIndex(email, "@")+1:], ".") {
		return "", errors.New("enter an email address like name@example.com")
	}
	return email, nil
}
