package auth

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestFlowTokenIsSignedAndExpires(t *testing.T) {
	k, now := NewKeyed(bytes.Repeat([]byte{3}, 32)), time.Now()
	f := NewFlow(true)
	tok := k.FlowToken(f, now.Add(time.Minute))
	if got, err := k.ParseFlow(tok, now); err != nil || got != f {
		t.Fatalf("round trip = %+v %v", got, err)
	}
	if _, err := k.ParseFlow(tok, now.Add(2*time.Minute)); err == nil {
		t.Fatal("expired flow accepted")
	}
	// Turning the popup flag or swapping the state breaks the signature.
	for _, bad := range []string{strings.Replace(tok, ".1.", ".0.", 1), strings.Replace(tok, f.State, NewFlow(false).State, 1), tok + "x"} {
		if _, err := k.ParseFlow(bad, now); err == nil {
			t.Fatalf("tampered flow accepted: %s", bad)
		}
	}
	if _, err := NewKeyed(bytes.Repeat([]byte{4}, 32)).ParseFlow(tok, now); err == nil {
		t.Fatal("another server's flow accepted")
	}
}

func challengeOf(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func TestAppFlowAndSignInToken(t *testing.T) {
	k, now := NewKeyed(bytes.Repeat([]byte{3}, 32)), time.Now()
	verifier := randomToken()
	f := NewFlow(false)
	f.App = challengeOf(verifier)
	if got, err := k.ParseFlow(k.FlowToken(f, now.Add(time.Minute)), now); err != nil || got != f {
		t.Fatalf("app flow round trip = %+v %v", got, err)
	}
	if ValidChallenge("short") || ValidChallenge(strings.Repeat("!", 43)) || !ValidChallenge(f.App) {
		t.Fatal("challenge check")
	}
	tok := k.AppSignInToken("u1", f.App, now.Add(time.Minute))
	if id, err := k.ParseAppSignIn(tok, verifier, now); err != nil || id != "u1" {
		t.Fatalf("redeem = %q %v", id, err)
	}
	// Without the app's verifier, late, for another rider, or from another server: no.
	if _, err := k.ParseAppSignIn(tok, randomToken(), now); err == nil {
		t.Fatal("redeemed with another verifier")
	}
	if _, err := k.ParseAppSignIn(tok, verifier, now.Add(2*time.Minute)); err == nil {
		t.Fatal("redeemed late")
	}
	if _, err := k.ParseAppSignIn(strings.Replace(tok, ".u1.", ".u2.", 1), verifier, now); err == nil {
		t.Fatal("redeemed for another rider")
	}
	if _, err := NewKeyed(bytes.Repeat([]byte{4}, 32)).ParseAppSignIn(tok, verifier, now); err == nil {
		t.Fatal("another server's token redeemed")
	}
}

func idToken(claims map[string]any) string {
	b, _ := json.Marshal(claims)
	return "h." + base64.RawURLEncoding.EncodeToString(b) + ".s"
}

func TestGoogleIdentityClaims(t *testing.T) {
	g, now := Google{ClientID: "gid"}, time.Now()
	good := func() map[string]any {
		return map[string]any{"iss": "accounts.google.com", "aud": []string{"other", "gid"}, "sub": "1", "email": "a@b.co", "email_verified": true, "name": "Ann Lee", "nonce": "n", "exp": now.Add(time.Minute).Unix()}
	}
	if id, err := g.identity(idToken(good()), "n", now); err != nil || id.Email != "a@b.co" || id.Name != "Ann Lee" {
		t.Fatalf("good token = %+v %v", id, err)
	}
	for key, value := range map[string]any{"iss": "https://evil.example", "aud": "other", "sub": "", "exp": now.Add(-time.Second).Unix(), "nonce": "m"} {
		c := good()
		c[key] = value
		if _, err := g.identity(idToken(c), "n", now); err != ErrGoogleToken {
			t.Fatalf("%s=%v → %v", key, value, err)
		}
	}
	c := good()
	c["email_verified"] = false
	if _, err := g.identity(idToken(c), "n", now); err != ErrGoogleUnverified {
		t.Fatalf("unverified → %v", err)
	}
	if _, err := g.identity("not-a-jwt", "n", now); err != ErrGoogleToken {
		t.Fatalf("garbage → %v", err)
	}
}
