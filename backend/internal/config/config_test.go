package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEnvFileFillsOnlyWhatIsUnset(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".env")
	os.WriteFile(path, []byte("# Google\nOPENPACK_T_ID=from-file\nexport OPENPACK_T_SECRET=\"quoted value\"\n\nOPENPACK_T_SET=file\n"), 0o600)
	t.Setenv("OPENPACK_T_SET", "shell")
	for _, k := range []string{"OPENPACK_T_ID", "OPENPACK_T_SECRET"} {
		os.Unsetenv(k)
		t.Cleanup(func() { os.Unsetenv(k) })
	}
	if err := loadEnvFile(path); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("OPENPACK_T_ID") != "from-file" || os.Getenv("OPENPACK_T_SECRET") != "quoted value" || os.Getenv("OPENPACK_T_SET") != "shell" {
		t.Fatalf("got %q %q %q", os.Getenv("OPENPACK_T_ID"), os.Getenv("OPENPACK_T_SECRET"), os.Getenv("OPENPACK_T_SET"))
	}
	if err := loadEnvFile(filepath.Join(t.TempDir(), "missing")); err != nil {
		t.Fatalf("a missing file is fine: %v", err)
	}
	os.WriteFile(path, []byte("NOT A LINE\n"), 0o600)
	if err := loadEnvFile(path); err == nil {
		t.Fatal("a bad line passed")
	}
}

func TestProductionNeedsAWayIn(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("OPENPACK_ENV_FILE", filepath.Join(dir, "none"))
	t.Setenv("OPENPACK_DB", filepath.Join(dir, "db", "openpack.db"))
	t.Setenv("OPENPACK_SECRET", strings.Repeat("ab", 32))
	t.Setenv("OPENPACK_ORIGINS", "https://openpack.bike")
	t.Setenv("OPENPACK_DEV", "")
	t.Setenv("OPENPACK_SMTP_ADDR", "")
	t.Setenv("OPENPACK_GOOGLE_CLIENT_ID", "")
	t.Setenv("OPENPACK_GOOGLE_CLIENT_SECRET", "")
	if _, err := Load(); err == nil {
		t.Fatal("production without SMTP or Google started")
	}
	t.Setenv("OPENPACK_GOOGLE_CLIENT_ID", "gid")
	t.Setenv("OPENPACK_GOOGLE_CLIENT_SECRET", "gs")
	if _, err := Load(); err != nil {
		t.Fatalf("Google-only production: %v", err)
	}
}

// Development (sign-in codes in the answers) refuses to run for a site served over https.
func TestDevRefusesAnHTTPSOrigin(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("OPENPACK_DB", filepath.Join(dir, "db", "openpack.db"))
	t.Setenv("OPENPACK_DEV", "1")
	t.Setenv("OPENPACK_ORIGINS", "https://openpack.bike")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "https origin") {
		t.Fatalf("err %v", err)
	}
	t.Setenv("OPENPACK_ORIGINS", "http://localhost:3000")
	if _, err := Load(); err != nil {
		t.Fatalf("http dev origin: %v", err)
	}
}
