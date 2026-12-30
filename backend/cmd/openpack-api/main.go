// openpack-api serves the account API (/api/v1) that the game server proxies to.
package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"
	_ "time/tzdata" // riders' time zones by name (api/zone.go), on an image without the zone files

	"openpack/backend/internal/analysis"
	"openpack/backend/internal/api"
	"openpack/backend/internal/auth"
	"openpack/backend/internal/config"
	"openpack/backend/internal/connect"
	"openpack/backend/internal/game"
	"openpack/backend/internal/jev"
	"openpack/backend/internal/mail"
	"openpack/backend/internal/progress"
	"openpack/backend/internal/store"
)

func main() {
	// openpack-api backup <file>: a checked copy of the database while the API serves (store.Backup).
	if len(os.Args) == 3 && os.Args[1] == "backup" {
		if err := backup(os.Args[2]); err != nil {
			slog.Error("backup failed", "error", err)
			os.Exit(1)
		}
		return
	}
	// openpack-api backtest: every analysed ride against the power model of its rider's rides before
	// it (analysis.Backtest); prints totals by duration only, no rider's numbers.
	if len(os.Args) == 2 && os.Args[1] == "backtest" {
		if err := backtest(); err != nil {
			slog.Error("backtest failed", "error", err)
			os.Exit(1)
		}
		return
	}
	// openpack-api tier <email> free|paid: moves that account to a plan (before billing exists).
	if len(os.Args) == 4 && os.Args[1] == "tier" {
		if err := setTier(os.Args[2], os.Args[3]); err != nil {
			slog.Error("tier failed", "error", err)
			os.Exit(1)
		}
		return
	}
	// openpack-api stats: how many users, rides, streams and analyses (the last 7 days too); counts only.
	if len(os.Args) == 2 && os.Args[1] == "stats" {
		if err := stats(); err != nil {
			slog.Error("stats failed", "error", err)
			os.Exit(1)
		}
		return
	}
	if err := run(); err != nil {
		slog.Error("openpack-api stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if cfg.Role == "runner" {
		return runRunner(ctx, cfg)
	}

	db, err := store.Open(ctx, cfg.DBPath)
	if err != nil {
		return err
	}
	defer db.Close()

	// No mailer: email codes are off (Google signs in). In development codes go to the log.
	var mailer mail.Mailer
	if cfg.Dev {
		mailer = mail.Log{}
	}
	if cfg.SMTP.Addr != "" {
		mailer = mail.SMTP{Addr: cfg.SMTP.Addr, Username: cfg.SMTP.Username, Password: cfg.SMTP.Password, From: cfg.SMTP.From}
	}
	// The API and the rooms share this process: rooms know signed-in riders, the API knows who rides where.
	sealer := connect.NewSealer(cfg.Secret)
	intervals := connect.Intervals{Base: "https://intervals.icu"}
	strava := connect.Strava{ClientID: cfg.StravaClientID, ClientSecret: cfg.StravaClientSecret, AuthBase: "https://www.strava.com", APIBase: "https://www.strava.com"}
	keyed := auth.NewKeyed(cfg.Secret)
	server := api.New(api.Options{Store: db, Keyed: keyed, Mailer: mailer, Dev: cfg.Dev, TrustProxy: cfg.TrustProxy, Origins: cfg.Origins, Sealer: sealer, Intervals: intervals, Strava: strava, RunnerKey: cfg.RunnerKey,
		Google: auth.Google{ClientID: cfg.GoogleClientID, ClientSecret: cfg.GoogleClientSecret, AuthURL: cfg.GoogleAuthURL, TokenURL: cfg.GoogleTokenURL}, GoogleRedirect: cfg.GoogleRedirectURL,
		Jev: jevClient(cfg.TypesafeKey)})
	rooms := game.NewHub(game.HTTPEnvLoader(cfg.GameOrigin), server.SessionUser, cfg.PackEnabled)
	rooms.DevTools = cfg.Dev
	rooms.MaxPeople, rooms.MaxRoomPeople = cfg.MaxPeople, cfg.MaxRoomPeople
	// A scheduled ride's room: its race called on time, or its group kept together.
	rooms.EventFor = func(ctx context.Context, code string) (game.RoomEvent, bool) {
		e, err := db.EventByRoom(ctx, code)
		if err != nil {
			return game.RoomEvent{}, false
		}
		return game.RoomEvent{Map: e.Map, StartAt: e.StartAt, Kind: e.Kind, Distance: e.Distance, Together: e.Together}, true
	}
	// A signed-in rider's races ride at the highest weight their account stood at this week.
	rooms.RaceWeight = func(ctx context.Context, userID string) (float64, bool) {
		now := time.Now()
		log, err := db.WeightLog(ctx, userID, now)
		if err != nil {
			slog.Warn("weight log unavailable", "error", err)
			return 0, false
		}
		return store.RaceWeight(log, now)
	}
	// Signed-in riders' official segment times, the ones a board counts, kept for the boards (off
	// the room's tick).
	rooms.Efforts = func(e game.SegmentEffort) {
		cat, counts := e.Board()
		if !counts {
			return
		}
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if err := db.AddSegmentEffort(ctx, e.UserID, e.Map, e.Segment, cat, e.Ms, e.At, e.AvgW, e.DraftPct); err != nil {
				slog.Error("segment effort not kept", "map", e.Map, "segment", e.Segment, "error", err)
			}
		}()
	}
	// The jerseys: a route's segment leaders on the day's boards (game/jerseys.go).
	rooms.Leaders = func(ctx context.Context, mapName string) (map[string]string, error) {
		return db.SegmentLeaders(ctx, mapName, time.Now().Add(-store.JerseyWindow).UnixMilli())
	}
	// Signed-in riders' catalog routes ridden whole (game/routes.go): their badges, and the XP.
	rooms.Routes = func(d game.RouteDone) {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, err := db.AddRouteBadge(ctx, d.UserID, d.Map, d.At, progress.RouteXP(d.LengthM, d.ClimbM)); err != nil {
				slog.Error("route badge not kept", "map", d.Map, "error", err)
			}
		}()
	}
	// Tickets too (a game server bridging to this process's rooms sends one), and the runners'
	// key for game servers on other machines.
	rooms.Tickets, rooms.RunnerKey = &keyed, cfg.RunnerKey
	// Lobbies and friends riding: here, and on the runners (SCALING.md).
	server.UseRooms(&game.Directory{Local: rooms, Runners: cfg.Runners, Key: cfg.RunnerKey})
	mux := http.NewServeMux()
	mux.Handle("/rt/v1", rooms)
	mux.Handle("/rt/v1/load", rooms.LoadHandler())
	mux.Handle("/rt/v1/lobbies", rooms.LobbiesHandler())
	mux.Handle("/rt/v1/riding", rooms.RidingHandler())
	remotes := game.NewRemotes()
	remotes.RunnerKey = cfg.RunnerKey
	mux.Handle("/rt/v1/remote", remotes)
	mux.Handle("/", server.Handler())

	go sweep(ctx, db)
	// Rides analysed by an older version of the analysis, made again (oldest first).
	go server.Reanalyse(ctx)
	go rooms.LogLoad(ctx, 5*time.Minute)
	// Finished rides to the apps riders connected, every 20 seconds.
	go connect.Uploader{Store: db, Sealer: sealer, Intervals: intervals, Strava: strava}.Run(ctx, 20*time.Second)
	slog.Info("openpack-api listening", "addr", cfg.Addr, "db", cfg.DBPath, "dev", cfg.Dev, "game", cfg.GameOrigin, "runners", len(cfg.Runners), "google", cfg.GoogleClientID != "" && cfg.GoogleClientSecret != "", "email", mailer != nil)
	return serve(ctx, cfg.Addr, mux)
}

// runRunner runs rooms only (OPENPACK_ROLE=runner): no database; riders are known by the API's
// tickets, segment times go to the API, and the API asks for lobbies and riders.
// jevClient: Jev for Ask your rides, or nil (no key: the feature is off).
func jevClient(key string) *jev.Client {
	if key == "" {
		return nil
	}
	return &jev.Client{Key: key, HTTP: &http.Client{Timeout: 5 * time.Second}}
}

func runRunner(ctx context.Context, cfg config.Config) error {
	keyed := auth.NewKeyed(cfg.Secret)
	rooms := game.NewHub(game.HTTPEnvLoader(cfg.GameOrigin), nil, cfg.PackEnabled)
	rooms.DevTools = cfg.Dev
	rooms.MaxPeople, rooms.MaxRoomPeople = cfg.MaxPeople, cfg.MaxRoomPeople
	rooms.Tickets, rooms.RunnerKey = &keyed, cfg.RunnerKey
	go rooms.LogLoad(ctx, 5*time.Minute)
	client := &http.Client{Timeout: 5 * time.Second}
	// What the rooms keep for signed-in riders goes to the API (it has the database), off the tick.
	toAPI := func(path string, v any, what ...any) {
		go func() {
			body, _ := json.Marshal(v)
			req, err := http.NewRequest(http.MethodPost, cfg.APIURL+path, bytes.NewReader(body))
			if err != nil {
				return
			}
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set(game.RunnerKeyHeader, cfg.RunnerKey)
			res, err := client.Do(req)
			if err != nil {
				slog.Error("not sent to the API", append(what, "path", path, "error", err)...)
				return
			}
			res.Body.Close()
			if res.StatusCode != http.StatusNoContent {
				slog.Error("refused by the API", append(what, "path", path, "status", res.StatusCode)...)
			}
		}()
	}
	rooms.Efforts = func(e game.SegmentEffort) {
		if _, counts := e.Board(); !counts {
			return
		}
		toAPI("/internal/v1/efforts", e, "map", e.Map, "segment", e.Segment)
	}
	rooms.Routes = func(d game.RouteDone) { toAPI("/internal/v1/routes", d, "map", d.Map) }
	// The jerseys: the route's segment leaders, from the API.
	rooms.Leaders = func(ctx context.Context, mapName string) (map[string]string, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, cfg.APIURL+"/internal/v1/leaders?map="+url.QueryEscape(mapName), nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set(game.RunnerKeyHeader, cfg.RunnerKey)
		res, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("leaders: %d", res.StatusCode)
		}
		var out struct {
			Leaders map[string]string `json:"leaders"`
		}
		if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out); err != nil {
			return nil, err
		}
		return out.Leaders, nil
	}
	mux := http.NewServeMux()
	mux.Handle("/rt/v1", rooms)
	mux.Handle("/rt/v1/load", rooms.LoadHandler())
	mux.Handle("/rt/v1/lobbies", rooms.LobbiesHandler())
	mux.Handle("/rt/v1/riding", rooms.RidingHandler())
	slog.Info("openpack runner listening", "addr", cfg.Addr, "game", cfg.GameOrigin, "api", cfg.APIURL, "maxPeople", cfg.MaxPeople)
	return serve(ctx, cfg.Addr, mux)
}

// serve answers on addr until ctx is done, then lets requests finish (10 s at most).
func serve(ctx context.Context, addr string, handler http.Handler) error {
	srv := &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    16 << 10,
	}
	// HTTP/1.1 and HTTP/2 without TLS: the API sits behind a proxy that terminates TLS.
	srv.Protocols = new(http.Protocols)
	srv.Protocols.SetHTTP1(true)
	srv.Protocols.SetUnencryptedHTTP2(true)

	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	select {
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return srv.Shutdown(shutdown)
}

// sweep lets expired rides, sessions and sign-in codes go, every half hour.
func sweep(ctx context.Context, db *store.Store) {
	tick := time.NewTicker(30 * time.Minute)
	defer tick.Stop()
	for {
		if n, err := db.SweepRides(ctx, time.Now()); err != nil {
			slog.Error("sweeping rides", "error", err)
		} else if n > 0 {
			slog.Info("expired rides removed", "count", n)
		}
		if err := db.SweepAuth(ctx); err != nil {
			slog.Error("sweeping sessions", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func backtest() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx := context.Background()
	db, err := store.Open(ctx, cfg.DBPath)
	if err != nil {
		return err
	}
	defer db.Close()
	riders, err := db.AnalysedRiders(ctx)
	if err != nil {
		return err
	}
	var points []analysis.BacktestPoint
	var recovery analysis.RecoveryScore
	rides, scored := 0, 0
	for _, id := range riders {
		loads, err := db.RideLoads(ctx, id, 0)
		if err != nil {
			return err
		}
		curves := map[string]analysis.RideCurve{}
		for _, l := range loads {
			var c []analysis.MaxPoint
			if json.Unmarshal(l.Curve, &c) == nil && len(c) > 0 {
				curves[l.RideID] = analysis.RideCurve{At: time.UnixMilli(l.StartedAt), Curve: c}
			}
		}
		rides += len(curves)
		ps := analysis.Backtest(curves, 90*24*time.Hour)
		if len(ps) > 0 {
			scored++
		}
		points = append(points, ps...)
		// The W′ recovery rate, held out ride by ride on the rider's model from all their rides.
		if m := analysis.FitModel(analysis.FitCurve(curves)); m.OK {
			bounds, err := recoveryBounds(ctx, db, id, m)
			if err != nil {
				return err
			}
			recovery = recovery.Add(analysis.ScoreRecovery(bounds))
		}
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"riders": len(riders), "ridersScored": scored, "rides": rides, "byDuration": analysis.SummarizeBacktest(points), "recovery": recovery})
}

func backup(path string) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx := context.Background()
	db, err := store.Open(ctx, cfg.DBPath)
	if err != nil {
		return err
	}
	defer db.Close()
	report, err := db.Backup(ctx, path)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(report)
}

func setTier(email, tier string) error {
	if tier != "free" && tier != "paid" {
		return fmt.Errorf("the plan is free or paid, not %q", tier)
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx := context.Background()
	db, err := store.Open(ctx, cfg.DBPath)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := db.SetTierByEmail(ctx, email, tier); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return fmt.Errorf("no account for %s", email)
		}
		return err
	}
	fmt.Printf("%s: %s\n", email, tier)
	return nil
}

func stats() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx := context.Background()
	db, err := store.Open(ctx, cfg.DBPath)
	if err != nil {
		return err
	}
	defer db.Close()
	counts, err := db.Counts(ctx, time.Now().Add(-7*24*time.Hour).UnixMilli())
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(counts)
}

// recoveryBounds are the rider's rides' bounds on their W′ recovery rate (analysis.RecoveryBound).
func recoveryBounds(ctx context.Context, db *store.Store, userID string, m analysis.Model) ([]float64, error) {
	list, err := db.RecentAnalyses(ctx, userID, 0)
	if err != nil {
		return nil, err
	}
	var out []float64
	for _, a := range list {
		gz, _, err := db.RideStream(ctx, userID, a.RideID)
		if err != nil {
			continue
		}
		zr, err := gzip.NewReader(bytes.NewReader(gz))
		if err != nil {
			continue
		}
		data, err := io.ReadAll(io.LimitReader(zr, 64<<20))
		if err != nil {
			continue
		}
		st, err := analysis.ParseStream(data)
		if err != nil {
			continue
		}
		if b, ok := analysis.RecoveryBound(st, m.CP, m.WPrime); ok {
			out = append(out, b)
		}
	}
	return out, nil
}
