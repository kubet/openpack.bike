package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestBackupIsAWholeCheckedCopy(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	db, err := Open(ctx, filepath.Join(dir, "live.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, email := range []string{"a@b.co", "c@d.co"} {
		if _, _, err := db.UserForEmail(ctx, email, "Rider"); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(dir, "backup.db")
	r, err := db.Backup(ctx, path)
	if err != nil || r.Users != 2 || r.Integrity != "ok" || r.Bytes == 0 {
		t.Fatalf("backup = %+v %v", r, err)
	}
	// The copy is a working database: it opens as the API would and has the accounts.
	restored, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	if u, created, err := restored.UserForEmail(ctx, "c@d.co", "x"); err != nil || created || u.Email != "c@d.co" {
		t.Fatalf("restored account = %+v created=%v %v", u, created, err)
	}
	if _, err := db.Backup(ctx, path); err == nil {
		t.Fatal("a backup overwrote an existing file")
	}
}
