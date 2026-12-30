package auth

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"
	"time"
)

func TestRideTicketsAreCheckedWithTheSecretAlone(t *testing.T) {
	k, other := NewKeyed(bytes.Repeat([]byte{1}, 32)), NewKeyed(bytes.Repeat([]byte{2}, 32))
	now := time.Unix(1_800_000_000, 0)
	want := RideTicket{UserID: "u_ana", Name: "Ana", RaceKg: 71, Map: "alpine_loop", Room: "abcdefghij", Event: &TicketEvent{StartAt: 1, Kind: "race", Distance: 20000}, Exp: now.Add(TicketTTL).UnixMilli()}
	token := k.Ticket(want)
	got, err := k.ParseTicket(token, now)
	if err != nil || got.UserID != "u_ana" || got.RaceKg != 71 || got.Event == nil || got.Event.Distance != 20000 {
		t.Fatalf("round trip: %+v %v", got, err)
	}
	if _, err := other.ParseTicket(token, now); err == nil {
		t.Fatal("another secret's ticket accepted")
	}
	if _, err := k.ParseTicket(token, now.Add(TicketTTL+time.Second)); err == nil {
		t.Fatal("an expired ticket accepted")
	}
	// A ticket edited to be someone else, its signature kept: refused.
	body, _ := base64.RawURLEncoding.DecodeString(strings.Split(token, ".")[1])
	edited := base64.RawURLEncoding.EncodeToString(bytes.Replace(body, []byte("u_ana"), []byte("u_ben"), 1))
	forged := "t1." + edited + "." + strings.Split(token, ".")[2]
	if _, err := k.ParseTicket(forged, now); err == nil || edited == strings.Split(token, ".")[1] {
		t.Fatal("an edited ticket accepted")
	}
}
