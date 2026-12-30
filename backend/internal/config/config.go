// Package config reads the backend's settings from the environment.
package config

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	Addr    string   // OPENPACK_API_ADDR, default 127.0.0.1:8787 (behind the game server's proxy)
	DBPath  string   // OPENPACK_DB, default data/openpack.db
	Dev     bool     // OPENPACK_DEV=1: codes in responses, cookies over plain HTTP, mail to the log
	Secret  []byte   // OPENPACK_SECRET: 64 hex characters; in dev, generated once into data/dev-secret
	Origins []string // OPENPACK_ORIGINS: comma-separated sites allowed to call the API from a browser
	// OPENPACK_TRUST_PROXY=1: the game server in front of the API is on a private network (Docker),
	// and its X-Forwarded-For names the rider.
	TrustProxy bool
	SMTP       SMTP
	// OPENPACK_GAME_ORIGIN: the game server, which builds routes (rooms fetch their route data there).
	GameOrigin string
	// OPENPACK_PACK=0 turns the pack's bots off, as on the game server.
	PackEnabled bool
	// OPENPACK_MAX_PEOPLE (default 1000): the most people this process's rooms take in all;
	// OPENPACK_ROOM_MAX_PEOPLE (default 100): in one room (a public route rides in more rooms past
	// that). 0: no limit. SCALING.md has the measurements behind the defaults.
	MaxPeople, MaxRoomPeople int
	// OPENPACK_ROLE: "" runs the API and rooms in one process; "runner" only rooms, no database
	// (riders known by the API's tickets; SCALING.md).
	Role string
	// OPENPACK_RUNNER_KEY: the key runners, game servers and the API share for their calls to each
	// other; none: runners take only this machine's connections.
	RunnerKey string
	// OPENPACK_RUNNERS: the runners' addresses (comma-separated, http://host:port), whose lobbies
	// and riders the API lists beside its own.
	Runners []string
	// OPENPACK_API_URL: where a runner sends its segment times (the API), default http://127.0.0.1:8787.
	APIURL string
	// OPENPACK_STRAVA_CLIENT_ID / _SECRET: the server's Strava API app (strava.com/settings/api);
	// without them Strava shows as not yet available.
	StravaClientID, StravaClientSecret string
	// OPENPACK_GOOGLE_CLIENT_ID / _SECRET: the server's Google OAuth client (Sign in with Google);
	// without them only email codes sign in. OPENPACK_GOOGLE_REDIRECT_URL: the redirect URI the
	// client lists, default <site>/google/redirect. OPENPACK_GOOGLE_AUTH_URL / _TOKEN_URL: tests only.
	GoogleClientID, GoogleClientSecret, GoogleRedirectURL, GoogleAuthURL, GoogleTokenURL string
	// TYPESAFE_API_KEY: TypeSafe's Jev, which reads paid riders' Ask your rides questions; without
	// it (or with OPENPACK_ASK=off) the feature is off.
	TypesafeKey string
}

type SMTP struct{ Addr, Username, Password, From string } // OPENPACK_SMTP_ADDR, _USER, _PASS, _FROM

// Load reads the environment, after a .env file of KEY=value lines (OPENPACK_ENV_FILE, default
// .env in the working directory), whose keys don't replace ones already set. Keep secrets there,
// out of the repository (.gitignore) and shell history.
func Load() (Config, error) {
	if err := loadEnvFile(env("OPENPACK_ENV_FILE", ".env")); err != nil {
		return Config{}, err
	}
	c := Config{
		Addr:           env("OPENPACK_API_ADDR", "127.0.0.1:8787"),
		DBPath:         env("OPENPACK_DB", filepath.Join("data", "openpack.db")),
		Dev:            os.Getenv("OPENPACK_DEV") == "1",
		GameOrigin:     env("OPENPACK_GAME_ORIGIN", "http://127.0.0.1:3000"),
		PackEnabled:    os.Getenv("OPENPACK_PACK") != "0",
		StravaClientID: os.Getenv("OPENPACK_STRAVA_CLIENT_ID"), StravaClientSecret: os.Getenv("OPENPACK_STRAVA_CLIENT_SECRET"),
		SMTP:           SMTP{Addr: os.Getenv("OPENPACK_SMTP_ADDR"), Username: os.Getenv("OPENPACK_SMTP_USER"), Password: os.Getenv("OPENPACK_SMTP_PASS"), From: os.Getenv("OPENPACK_SMTP_FROM")},
		GoogleClientID: os.Getenv("OPENPACK_GOOGLE_CLIENT_ID"), GoogleClientSecret: os.Getenv("OPENPACK_GOOGLE_CLIENT_SECRET"),
		GoogleRedirectURL: os.Getenv("OPENPACK_GOOGLE_REDIRECT_URL"), GoogleAuthURL: os.Getenv("OPENPACK_GOOGLE_AUTH_URL"), GoogleTokenURL: os.Getenv("OPENPACK_GOOGLE_TOKEN_URL"),
	}
	if os.Getenv("OPENPACK_ASK") != "off" {
		c.TypesafeKey = strings.TrimSpace(os.Getenv("TYPESAFE_API_KEY"))
	}
	var err error
	if c.MaxPeople, err = count("OPENPACK_MAX_PEOPLE", 1000); err != nil {
		return c, err
	}
	if c.MaxRoomPeople, err = count("OPENPACK_ROOM_MAX_PEOPLE", 100); err != nil {
		return c, err
	}
	c.Role, c.RunnerKey, c.APIURL = os.Getenv("OPENPACK_ROLE"), os.Getenv("OPENPACK_RUNNER_KEY"), env("OPENPACK_API_URL", "http://127.0.0.1:8787")
	c.TrustProxy = os.Getenv("OPENPACK_TRUST_PROXY") == "1"
	if c.Role != "" && c.Role != "runner" {
		return c, fmt.Errorf("OPENPACK_ROLE is empty (API and rooms) or runner, not %q", c.Role)
	}
	for _, r := range strings.Split(os.Getenv("OPENPACK_RUNNERS"), ",") {
		if r = strings.TrimRight(strings.TrimSpace(r), "/"); r != "" {
			c.Runners = append(c.Runners, r)
		}
	}
	origins := env("OPENPACK_ORIGINS", "")
	if origins == "" && c.Dev {
		origins = "http://localhost:3000,http://127.0.0.1:3000,http://localhost:3040,http://127.0.0.1:3040"
	}
	for _, o := range strings.Split(origins, ",") {
		if o = strings.TrimSpace(o); o != "" {
			c.Origins = append(c.Origins, o)
			// Development hands out sign-in codes in its answers: never where the site is served over https.
			if c.Dev && strings.HasPrefix(o, "https://") {
				return c, fmt.Errorf("OPENPACK_DEV=1 gives sign-in codes away: it can't run with an https origin (%s)", o)
			}
		}
	}
	if err := os.MkdirAll(filepath.Dir(c.DBPath), 0o755); err != nil {
		return c, err
	}
	secret, err := loadSecret(c)
	if err != nil {
		return c, err
	}
	c.Secret = secret
	if c.Role == "runner" {
		// A runner keeps no accounts: it sends no mail and answers no browser.
		return c, nil
	}
	// Outside development riders need a way in: emailed codes (SMTP), Google, or both.
	if !c.Dev && c.SMTP.Addr == "" && (c.GoogleClientID == "" || c.GoogleClientSecret == "") {
		return c, errors.New("outside development set OPENPACK_SMTP_ADDR (emailed sign-in codes) or a Google client (OPENPACK_GOOGLE_CLIENT_ID and _SECRET)")
	}
	if !c.Dev && len(c.Origins) == 0 {
		return c, errors.New("OPENPACK_ORIGINS is required outside development")
	}
	return c, nil
}

// count reads a whole number setting (0 or more).
func count(key string, fallback int) (int, error) {
	v := os.Getenv(key)
	if v == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		return 0, fmt.Errorf("%s must be a whole number (0: no limit), not %q", key, v)
	}
	return n, nil
}

// loadEnvFile sets each KEY=value line's key unless the environment has it; no file is fine.
func loadEnvFile(path string) error {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for i, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "export "))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		key, value = strings.TrimSpace(key), strings.TrimSpace(value)
		if !ok || key == "" || strings.ContainsAny(key, " \t") {
			return fmt.Errorf("%s line %d: expected KEY=value", path, i+1)
		}
		if len(value) >= 2 && (value[0] == '"' || value[0] == '\'') && value[len(value)-1] == value[0] {
			value = value[1 : len(value)-1]
		}
		if _, set := os.LookupEnv(key); !set {
			os.Setenv(key, value)
		}
	}
	return nil
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func loadSecret(c Config) ([]byte, error) {
	if v := os.Getenv("OPENPACK_SECRET"); v != "" {
		b, err := hex.DecodeString(v)
		if err != nil || len(b) < 32 {
			return nil, errors.New("OPENPACK_SECRET must be at least 64 hex characters")
		}
		return b, nil
	}
	if !c.Dev {
		return nil, errors.New("OPENPACK_SECRET is required outside development")
	}
	path := filepath.Join(filepath.Dir(c.DBPath), "dev-secret")
	if b, err := os.ReadFile(path); err == nil {
		if s, err := hex.DecodeString(strings.TrimSpace(string(b))); err == nil && len(s) >= 32 {
			return s, nil
		}
	}
	s := make([]byte, 32)
	rand.Read(s)
	if err := os.WriteFile(path, []byte(hex.EncodeToString(s)), 0o600); err != nil {
		return nil, fmt.Errorf("writing %s: %w", path, err)
	}
	return s, nil
}
