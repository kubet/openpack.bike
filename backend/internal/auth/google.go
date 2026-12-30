package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Google is "Sign in with Google" (OpenID Connect, authorization code flow with PKCE) for the
// server's own Google OAuth client (console.cloud.google.com → Credentials).
type Google struct {
	ClientID, ClientSecret string
	// Where riders approve and where the code is exchanged; empty: Google's (tests point elsewhere).
	AuthURL, TokenURL string
	Client            *http.Client
}

const (
	googleAuthURL  = "https://accounts.google.com/o/oauth2/v2/auth"
	googleTokenURL = "https://oauth2.googleapis.com/token"
)

func (g Google) Available() bool { return g.ClientID != "" && g.ClientSecret != "" }

// GoogleIdentity is who Google says signed in.
type GoogleIdentity struct {
	Subject, Email, Name string
}

var (
	ErrGoogleUnverified = errors.New("google email not verified")
	ErrGoogleToken      = errors.New("google id token rejected")
)

// AuthCodeURL is Google's consent page for this sign-in. The rider always picks the account, so a
// shared computer doesn't sign the next person in as the last.
func (g Google) AuthCodeURL(redirect string, f Flow) string {
	challenge := sha256.Sum256([]byte(f.Verifier))
	q := url.Values{
		"client_id": {g.ClientID}, "redirect_uri": {redirect}, "response_type": {"code"},
		"scope": {"openid email profile"}, "state": {f.State}, "nonce": {f.Nonce},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])}, "code_challenge_method": {"S256"},
		"prompt": {"select_account"},
	}
	base := g.AuthURL
	if base == "" {
		base = googleAuthURL
	}
	return base + "?" + q.Encode()
}

// Exchange trades the code Google returned for the rider's identity. The ID token comes straight
// from Google's token endpoint over TLS, in answer to our client secret, so its claims are checked
// and its signature is not (OpenID Connect Core 3.1.3.7; Google's "Validating an ID token").
func (g Google) Exchange(ctx context.Context, code, redirect string, f Flow, now time.Time) (GoogleIdentity, error) {
	form := url.Values{
		"code": {code}, "client_id": {g.ClientID}, "client_secret": {g.ClientSecret}, "redirect_uri": {redirect},
		"grant_type": {"authorization_code"}, "code_verifier": {f.Verifier},
	}
	tokenURL := g.TokenURL
	if tokenURL == "" {
		tokenURL = googleTokenURL
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, tokenURL, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	client := g.Client
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}
	res, err := client.Do(req)
	if err != nil {
		return GoogleIdentity{}, err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if res.StatusCode != http.StatusOK {
		return GoogleIdentity{}, fmt.Errorf("google token: %d %s", res.StatusCode, strings.TrimSpace(string(body[:min(len(body), 200)])))
	}
	var t struct {
		IDToken string `json:"id_token"`
	}
	if err := json.Unmarshal(body, &t); err != nil || t.IDToken == "" {
		return GoogleIdentity{}, ErrGoogleToken
	}
	return g.identity(t.IDToken, f.Nonce, now)
}

// identity reads and checks the ID token's claims: Google issued it, to us, for this sign-in, still
// in date, for an email Google has verified.
func (g Google) identity(idToken, nonce string, now time.Time) (GoogleIdentity, error) {
	parts := strings.Split(idToken, ".")
	if len(parts) != 3 {
		return GoogleIdentity{}, ErrGoogleToken
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return GoogleIdentity{}, ErrGoogleToken
	}
	var c struct {
		Iss, Sub, Email, Name, Nonce string
		GivenName                    string `json:"given_name"`
		Aud                          json.RawMessage
		Exp                          float64
		EmailVerified                json.RawMessage `json:"email_verified"`
	}
	if err := json.Unmarshal(raw, &c); err != nil {
		return GoogleIdentity{}, ErrGoogleToken
	}
	var aud []string
	if json.Unmarshal(c.Aud, &aud) != nil {
		var one string
		json.Unmarshal(c.Aud, &one)
		aud = []string{one}
	}
	audOK := false
	for _, a := range aud {
		audOK = audOK || a == g.ClientID
	}
	switch {
	case c.Iss != "https://accounts.google.com" && c.Iss != "accounts.google.com", !audOK, c.Sub == "",
		int64(c.Exp) <= now.Unix(), subtle.ConstantTimeCompare([]byte(c.Nonce), []byte(nonce)) != 1:
		return GoogleIdentity{}, ErrGoogleToken
	}
	// Older tokens carry the flag as a string.
	if v := strings.Trim(string(c.EmailVerified), `"`); v != "true" || c.Email == "" {
		return GoogleIdentity{}, ErrGoogleUnverified
	}
	name := c.GivenName
	if name == "" {
		name = c.Name
	}
	return GoogleIdentity{Subject: c.Sub, Email: c.Email, Name: name}, nil
}

// Flow is what the browser keeps, signed in a short cookie, while it is away at Google: the state
// Google must hand back (so a sign-in finishes only in the browser that started it), the PKCE
// verifier, the ID token's nonce, and whether it runs in a popup window or for the iPhone app (App:
// the app's own S256 challenge; see AppSignInToken).
type Flow struct {
	State, Verifier, Nonce string
	Popup                  bool
	App                    string
}

func NewFlow(popup bool) Flow {
	return Flow{State: randomToken(), Verifier: randomToken(), Nonce: randomToken(), Popup: popup}
}

// ValidChallenge: an S256 PKCE challenge, base64url of 32 bytes.
func ValidChallenge(c string) bool {
	b, err := base64.RawURLEncoding.DecodeString(c)
	return err == nil && len(b) == sha256.Size && len(c) == 43
}

func randomToken() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

// FlowToken is "f1.<state>.<verifier>.<nonce>.<mode>.<expiry ms>.<signature>", mode "0" for the
// page, "1" for a popup, or the app's challenge.
func (k Keyed) FlowToken(f Flow, exp time.Time) string {
	mode := "0"
	if f.App != "" {
		mode = f.App
	} else if f.Popup {
		mode = "1"
	}
	e := strconv.FormatInt(exp.UnixMilli(), 10)
	return "f1." + f.State + "." + f.Verifier + "." + f.Nonce + "." + mode + "." + e + "." + base64.RawURLEncoding.EncodeToString(k.mac("flow", f.State, f.Verifier, f.Nonce, mode, e))
}

func (k Keyed) ParseFlow(token string, now time.Time) (Flow, error) {
	p := strings.Split(token, ".")
	if len(p) != 7 || p[0] != "f1" {
		return Flow{}, ErrBadToken
	}
	sig, err := base64.RawURLEncoding.DecodeString(p[6])
	if err != nil || subtle.ConstantTimeCompare(sig, k.mac("flow", p[1], p[2], p[3], p[4], p[5])) != 1 {
		return Flow{}, ErrBadToken
	}
	if exp, err := strconv.ParseInt(p[5], 10, 64); err != nil || exp <= now.UnixMilli() {
		return Flow{}, ErrBadToken
	}
	f := Flow{State: p[1], Verifier: p[2], Nonce: p[3], Popup: p[4] == "1"}
	if ValidChallenge(p[4]) {
		f.App = p[4]
	}
	return f, nil
}

// AppSignInToken is what a Google sign-in started by the iPhone app hands back to the app, through
// the system's sign-in sheet: "a1.<user id>.<expiry ms>.<signature>", the signature over the
// app's challenge as well. Only the app holds the verifier that challenge came from, so only the
// app can redeem it (ParseAppSignIn), in its own web view, for a session there.
func (k Keyed) AppSignInToken(userID, challenge string, exp time.Time) string {
	e := strconv.FormatInt(exp.UnixMilli(), 10)
	return "a1." + userID + "." + e + "." + base64.RawURLEncoding.EncodeToString(k.mac("app-signin", userID, challenge, e))
}

// ParseAppSignIn returns the rider of an app sign-in token, given the verifier of its challenge.
func (k Keyed) ParseAppSignIn(token, verifier string, now time.Time) (string, error) {
	p := strings.Split(token, ".")
	if len(p) != 4 || p[0] != "a1" || p[1] == "" || verifier == "" {
		return "", ErrBadToken
	}
	sum := sha256.Sum256([]byte(verifier))
	sig, err := base64.RawURLEncoding.DecodeString(p[3])
	if err != nil || subtle.ConstantTimeCompare(sig, k.mac("app-signin", p[1], base64.RawURLEncoding.EncodeToString(sum[:]), p[2])) != 1 {
		return "", ErrBadToken
	}
	if exp, err := strconv.ParseInt(p[2], 10, 64); err != nil || exp <= now.UnixMilli() {
		return "", ErrBadToken
	}
	return p[1], nil
}
