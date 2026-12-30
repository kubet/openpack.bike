package connect

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"time"

	"openpack/backend/internal/store"
)

// Uploader sends queued rides to the apps riders connected, retrying with backoff.
type Uploader struct {
	Store     *store.Store
	Sealer    Sealer
	Intervals Intervals
	Strava    Strava
}

// MaxAttempts before an upload is marked failed: 1, 2, 4 … 32 minutes apart, then hourly, about
// seven hours in all (an app's outage of an hour or two doesn't lose the ride).
const MaxAttempts = 12

// Run sends due uploads every interval until ctx ends.
func (u Uploader) Run(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		u.SendDue(ctx, time.Now())
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// SendDue sends every upload due at now (a batch of up to 20).
func (u Uploader) SendDue(ctx context.Context, now time.Time) {
	due, err := u.Store.DueUploads(ctx, now, 20)
	if err != nil {
		slog.Error("reading due uploads", "error", err)
		return
	}
	for _, up := range due {
		// The process stopping (a deploy): the rest wait for the next one, not charged a try.
		if ctx.Err() != nil {
			return
		}
		id, err := u.send(ctx, up, now)
		var processing *Processing
		if errors.As(err, &processing) {
			id = uploadPrefix + processing.UploadID
		}
		giveUp := err != nil && (Permanent(err) || up.Attempts+1 >= MaxAttempts)
		retry := now.Add(time.Duration(math.Min(60, math.Pow(2, float64(up.Attempts)))) * time.Minute)
		if err != nil {
			slog.Warn("upload failed", "provider", up.Provider, "ride", up.RideID, "attempt", up.Attempts+1, "giveUp", giveUp, "error", err)
		}
		// Recorded even as the process stops (a deploy): unrecorded, an upload Strava had was sent again.
		if ferr := u.Store.FinishUpload(context.WithoutCancel(ctx), up.RideID, up.Provider, id, err, retry, giveUp); ferr != nil {
			slog.Error("recording upload", "error", ferr)
		}
	}
}

// uploadPrefix marks a pending upload's id at Strava (still processing): asked about, not sent again.
const uploadPrefix = "upload:"

func (u Uploader) send(ctx context.Context, up store.Upload, now time.Time) (string, error) {
	conn, err := u.Store.Connection(ctx, up.UserID, up.Provider)
	if errors.Is(err, store.ErrNotFound) {
		return "", &HTTPError{Status: 401, Body: "the app was disconnected"}
	}
	if err != nil {
		return "", err
	}
	ride, err := u.Store.Ride(ctx, up.UserID, up.RideID)
	if err != nil {
		return "", err
	}
	// Judged again when sent: carried on mostly on the keyboard since it was queued, it doesn't go.
	uploadID, sent := strings.CutPrefix(up.ExternalID, uploadPrefix)
	if !sent && (!ride.Measured || ride.RouteKey == "outdoor") {
		return "", &HTTPError{Status: http.StatusConflict, Body: "no longer a measured ride"}
	}
	fit, err := u.Store.RideFIT(ctx, up.UserID, up.RideID)
	if err != nil {
		return "", err
	}
	name := ride.RouteName + " · openpack"
	switch up.Provider {
	case "intervals":
		var c IntervalsCreds
		if err := u.Sealer.Open(conn.Secret, &c); err != nil {
			return "", err
		}
		return u.Intervals.Upload(ctx, c, fit, name, ride.PlannedEvent)
	case "strava":
		if !u.Strava.Available() {
			return "", errors.New("Strava isn't set up on this server")
		}
		var c StravaCreds
		if err := u.Sealer.Open(conn.Secret, &c); err != nil {
			return "", err
		}
		c, refreshed, err := u.Strava.Fresh(ctx, c, now)
		if err != nil {
			return "", err
		}
		if refreshed {
			// Only over the credentials refreshed: a rider who disconnected meanwhile stays so.
			if sealed, err := u.Sealer.Seal(c); err == nil {
				if kept, err := u.Store.ReplaceConnectionSecret(ctx, up.UserID, up.Provider, conn.Secret, sealed); err == nil && !kept {
					return "", &HTTPError{Status: http.StatusUnauthorized, Body: "the app was disconnected"}
				}
			}
		}
		if sent {
			return u.Strava.Poll(ctx, c, uploadID)
		}
		return u.Strava.Upload(ctx, c, fit, name, "openpack-"+ride.ID)
	}
	return "", &HTTPError{Status: 400, Body: "unknown app " + up.Provider}
}
