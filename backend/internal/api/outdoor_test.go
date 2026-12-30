package api

import (
	"context"
	"encoding/binary"
	"testing"
	"time"
)

// sessionFIT is a FIT activity whose session says its sub-sport (58: virtual activity, as the game's
// own files and other apps' do; 0: generic, a device's ride outside), defined little- or big-endian.
func sessionFIT(subSport byte, bigEndian bool) []byte {
	arch, global := byte(0), []byte{18, 0}
	if bigEndian {
		arch, global = 1, []byte{0, 18}
	}
	// A definition (local 0: session; sport and sub-sport, one byte each), then its message.
	data := []byte{0x40, 0, arch, global[0], global[1], 2, 5, 1, 0, 6, 1, 0, 0x00, 2, subSport}
	b := make([]byte, 14, 14+len(data)+2)
	b[0] = 14
	binary.LittleEndian.PutUint32(b[4:8], uint32(len(data)))
	copy(b[8:12], ".FIT")
	b = append(b, data...)
	return append(b, 0, 0)
}

func outdoor(clientID string, at time.Time) map[string]any {
	r := ride(clientID, at, 32)
	r["routeKey"], r["routeName"] = "outdoor", "Outdoor ride"
	return r
}

// The game's own file of a keyboard ride, added as an outdoor ride, counted as measured (badges)
// and went to the rider's apps: a game's or an app's file isn't an outdoor ride. A device's is,
// still, and stays where its device sent it; with seconds attached, they judge it.
func TestAnOutdoorRideIsADevicesRideOutside(t *testing.T) {
	f := &fakeApps{intervalsKey: "secret-key-123"}
	e, up := appsEnv(t, f)
	r := e.rider()
	r.signIn("out@example.com", "Out")
	r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "secret-key-123"}, nil)
	at := time.Now().Add(-2 * time.Hour)
	for _, big := range []bool{false, true} {
		if st, out := r.uploadRideFinalStream(outdoor("game", at), sessionFIT(58, big), nil); st != 400 || out["error"].(map[string]any)["code"] != "virtual_ride" {
			t.Fatalf("a game's file (big-endian %v) as outdoor: %d %v", big, st, out)
		}
	}
	if st, out := r.uploadRideFinalStream(outdoor("garmin", at), sessionFIT(0, false), nil); st != 200 || out["uploadsQueued"] != float64(0) {
		t.Fatalf("a device's ride outside: %d %v (saved, sent nowhere)", st, out)
	}
	var me struct {
		Progress struct{ Badges []struct{ Earned bool } }
	}
	r.do("GET", "/api/v1/me", nil, &me)
	if !me.Progress.Badges[0].Earned {
		t.Fatal("a device's ride outside counts toward the badges")
	}
	// Seconds from the keyboard, sent along an outdoor ride: not measured.
	r2 := e.rider()
	r2.signIn("kb@example.com", "Kb")
	flat := make([]float64, 600)
	for i := range flat {
		flat[i] = 250
	}
	if st, out := r2.uploadRideFinalStream(outdoor("kb", at), sessionFIT(0, false), streamOf(flat, "", 'k', 260)); st != 200 || out["uploadsQueued"] != float64(0) {
		t.Fatalf("outdoor with keyboard seconds: %d %v", st, out)
	}
	r2.do("GET", "/api/v1/me", nil, &me)
	if me.Progress.Badges[0].Earned {
		t.Fatal("an outdoor ride whose seconds are the keyboard's counts toward the badges")
	}
	up.SendDue(context.Background(), time.Now())
	if len(f.uploads) != 0 {
		t.Fatalf("outdoor rides went to the apps: %v", f.uploads)
	}
}
