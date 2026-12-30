package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"sync"
	"testing"
)

// Writers that read before they write (a ride saved: its old self first) don't fail on each other:
// a deferred transaction that reads and then writes after another writer committed gets
// SQLITE_BUSY at once, without the busy timeout's wait; transactions here begin IMMEDIATE.
func TestConcurrentReadThenWriteTransactions(t *testing.T) {
	s, err := Open(context.Background(), filepath.Join(t.TempDir(), "tx.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err := s.db.Exec(`CREATE TABLE tx_probe (n INTEGER)`); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	errs := make(chan error, 16*25)
	for w := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 25 {
				errs <- s.tx(context.Background(), func(tx *sql.Tx) error {
					var n int
					if err := tx.QueryRow(`SELECT count(*) FROM tx_probe`).Scan(&n); err != nil {
						return err
					}
					_, err := tx.Exec(`INSERT INTO tx_probe (n) VALUES (?)`, w*100+i)
					return err
				})
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("a writer failed: %v", err)
		}
	}
	var n int
	if err := s.db.QueryRow(`SELECT count(*) FROM tx_probe`).Scan(&n); err != nil || n != 16*25 {
		t.Fatalf("%d rows, %v", n, err)
	}
}

// The operators' counts read on an empty store, every one of them there.
func TestCounts(t *testing.T) {
	s, err := Open(context.Background(), filepath.Join(t.TempDir(), "c.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	c, err := s.Counts(context.Background(), 0)
	if err != nil || len(c) != 8 || c["rides"] != 0 {
		t.Fatalf("%v %v", c, err)
	}
}
