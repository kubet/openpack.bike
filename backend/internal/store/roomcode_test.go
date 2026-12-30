package store

import (
	"strings"
	"testing"
)

// One in 32,768 event codes began "grp": a guest coming to watch the race was refused as at a group ride.
func TestEventCodesNeverReadAsAGroupRide(t *testing.T) {
	for i := 0; i < 300_000; i++ {
		if c := newRoomCode(); strings.HasPrefix(c, "grp") {
			t.Fatalf("code %q reads as a group ride's", c)
		}
	}
}
