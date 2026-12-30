package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

// The owner's tier command: the account of an email (any case) moves to a plan; an email no account
// has is refused, and no account is made for it.
func TestSetTierByEmail(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, _, _ := db.UserForEmail(ctx, "ana@example.com", "Ana")
	if err := db.SetTierByEmail(ctx, " Ana@Example.com ", "paid"); err != nil {
		t.Fatal(err)
	}
	if got, _ := db.UserByID(ctx, u.ID); got.Tier != "paid" {
		t.Fatalf("tier %q", got.Tier)
	}
	if err := db.SetTierByEmail(ctx, "nobody@example.com", "paid"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown email: %v", err)
	}
	if n, _ := db.Counts(ctx, 0); n["users"] != 1 {
		t.Fatalf("users %d", n["users"])
	}
}
