package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
)

// BackupReport says what a backup holds, read back from the copy itself.
type BackupReport struct {
	Path      string `json:"path"`
	Bytes     int64  `json:"bytes"`
	Users     int    `json:"users"`
	Rides     int    `json:"rides"`
	Integrity string `json:"integrity"`
}

// Backup writes a consistent copy of the database to path while the API keeps serving (VACUUM
// INTO reads one snapshot), then opens the copy on its own and checks it: a backup is only good
// if it reads back. The path must not exist yet.
func (s *Store) Backup(ctx context.Context, path string) (BackupReport, error) {
	r := BackupReport{Path: path}
	if _, err := os.Stat(path); err == nil {
		return r, fmt.Errorf("backup %s: already exists", path)
	} else if !errors.Is(err, os.ErrNotExist) {
		return r, err
	}
	if _, err := s.db.ExecContext(ctx, `VACUUM INTO ?`, path); err != nil {
		return r, fmt.Errorf("backup: %w", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		return r, err
	}
	r.Bytes = info.Size()
	copyDB, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		return r, err
	}
	defer copyDB.Close()
	if err := copyDB.QueryRowContext(ctx, `PRAGMA integrity_check`).Scan(&r.Integrity); err != nil {
		return r, fmt.Errorf("backup check: %w", err)
	}
	if r.Integrity != "ok" {
		return r, fmt.Errorf("backup check: integrity %q", r.Integrity)
	}
	if err := copyDB.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM rides)`).Scan(&r.Users, &r.Rides); err != nil {
		return r, fmt.Errorf("backup check: %w", err)
	}
	return r, nil
}
