// Package connect sends finished rides to the apps a rider connects: intervals.icu (an athlete id
// and API key the rider pastes) and Strava (OAuth, once the server has a Strava API app). Credentials
// are sealed with the server secret before they are stored.
package connect

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Sealer encrypts credentials at rest (AES-256-GCM with a key derived from the server secret).
type Sealer struct{ aead cipher.AEAD }

func NewSealer(secret []byte) Sealer {
	m := hmac.New(sha256.New, secret)
	m.Write([]byte("openpack connections v1"))
	block, _ := aes.NewCipher(m.Sum(nil))
	aead, _ := cipher.NewGCM(block)
	return Sealer{aead: aead}
}

func (s Sealer) Seal(v any) ([]byte, error) {
	plain, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, s.aead.NonceSize())
	rand.Read(nonce)
	return s.aead.Seal(nonce, nonce, plain, nil), nil
}

func (s Sealer) Open(sealed []byte, v any) error {
	n := s.aead.NonceSize()
	if len(sealed) < n {
		return errors.New("sealed credentials too short")
	}
	plain, err := s.aead.Open(nil, sealed[:n], sealed[n:], nil)
	if err != nil {
		return err
	}
	return json.Unmarshal(plain, v)
}

// ---- intervals.icu

// Intervals talks to intervals.icu (API key auth: user "API_KEY", password the key).
type Intervals struct {
	Base   string // https://intervals.icu
	Client *http.Client
}

type IntervalsCreds struct {
	AthleteID string `json:"athleteId"`
	APIKey    string `json:"apiKey"`
}

func (i Intervals) client() *http.Client {
	if i.Client != nil {
		return i.Client
	}
	return &http.Client{Timeout: 30 * time.Second}
}

// Verify checks the id and key by reading the athlete; it returns their name.
func (i Intervals) Verify(ctx context.Context, c IntervalsCreds) (string, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, i.Base+"/api/v1/athlete/"+url.PathEscape(c.AthleteID), nil)
	req.SetBasicAuth("API_KEY", c.APIKey)
	res, err := i.client().Do(req)
	if err != nil {
		return "", fmt.Errorf("intervals.icu can't be reached: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusNotFound {
		return "", errors.New("intervals.icu didn't accept that athlete id and API key")
	}
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("intervals.icu answered %d", res.StatusCode)
	}
	var athlete struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	json.NewDecoder(res.Body).Decode(&athlete)
	if athlete.Name == "" {
		athlete.Name = c.AthleteID
	}
	return athlete.Name, nil
}

// Upload sends a FIT file as a new activity; it returns the activity id.
func (i Intervals) Upload(ctx context.Context, c IntervalsCreds, fit []byte, name, pairedEvent string) (string, error) {
	body, contentType := fitForm(fit, map[string]string{"name": name})
	endpoint := i.Base + "/api/v1/athlete/" + url.PathEscape(c.AthleteID) + "/activities"
	// A ride that followed a planned workout lands on that day's plan, marked done.
	if pairedEvent != "" {
		endpoint += "?paired_event_id=" + url.QueryEscape(pairedEvent)
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, body)
	req.Header.Set("Content-Type", contentType)
	req.SetBasicAuth("API_KEY", c.APIKey)
	res, err := i.client().Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 300))
		return "", &HTTPError{Status: res.StatusCode, Body: string(msg)}
	}
	var created struct {
		ID any `json:"id"`
	}
	json.NewDecoder(res.Body).Decode(&created)
	return fmt.Sprint(created.ID), nil
}

// ---- Strava

// Strava is the server's Strava API app; Available only when it has a client id and secret.
type Strava struct {
	ClientID, ClientSecret string
	AuthBase, APIBase      string // https://www.strava.com
	Client                 *http.Client
	// PollEvery: how often an upload Strava is still processing is asked about (0: every 2 s).
	PollEvery time.Duration
}

func (s Strava) Available() bool { return s.ClientID != "" && s.ClientSecret != "" }

type StravaCreds struct {
	AccessToken  string `json:"accessToken"`
	RefreshToken string `json:"refreshToken"`
	ExpiresAt    int64  `json:"expiresAt"`
	AthleteID    int64  `json:"athleteId"`
}

func (s Strava) client() *http.Client {
	if s.Client != nil {
		return s.Client
	}
	return &http.Client{Timeout: 30 * time.Second}
}

// AuthURL is where the rider approves uploads to their Strava account.
func (s Strava) AuthURL(redirect, state string) string {
	q := url.Values{"client_id": {s.ClientID}, "redirect_uri": {redirect}, "response_type": {"code"}, "approval_prompt": {"force"}, "scope": {"activity:write,read"}, "state": {state}}
	return s.AuthBase + "/oauth/authorize?" + q.Encode()
}

type stravaToken struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresAt    int64  `json:"expires_at"`
	Athlete      struct {
		ID        int64  `json:"id"`
		Firstname string `json:"firstname"`
		Lastname  string `json:"lastname"`
	} `json:"athlete"`
}

func (s Strava) token(ctx context.Context, form url.Values) (stravaToken, error) {
	form.Set("client_id", s.ClientID)
	form.Set("client_secret", s.ClientSecret)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.AuthBase+"/oauth/token", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var t stravaToken
	res, err := s.client().Do(req)
	if err != nil {
		return t, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return t, &HTTPError{Status: res.StatusCode}
	}
	return t, json.NewDecoder(res.Body).Decode(&t)
}

// Exchange turns the code Strava sent back into credentials and the athlete's name.
func (s Strava) Exchange(ctx context.Context, code string) (StravaCreds, string, error) {
	t, err := s.token(ctx, url.Values{"code": {code}, "grant_type": {"authorization_code"}})
	if err != nil {
		return StravaCreds{}, "", err
	}
	name := strings.TrimSpace(t.Athlete.Firstname + " " + t.Athlete.Lastname)
	if name == "" {
		name = "Strava athlete " + strconv.FormatInt(t.Athlete.ID, 10)
	}
	return StravaCreds{AccessToken: t.AccessToken, RefreshToken: t.RefreshToken, ExpiresAt: t.ExpiresAt, AthleteID: t.Athlete.ID}, name, nil
}

// Fresh returns credentials with a token valid for a few minutes more, refreshing when needed.
func (s Strava) Fresh(ctx context.Context, c StravaCreds, now time.Time) (StravaCreds, bool, error) {
	if c.ExpiresAt > now.Add(5*time.Minute).Unix() {
		return c, false, nil
	}
	t, err := s.token(ctx, url.Values{"refresh_token": {c.RefreshToken}, "grant_type": {"refresh_token"}})
	if err != nil {
		return c, false, err
	}
	c.AccessToken, c.RefreshToken, c.ExpiresAt = t.AccessToken, t.RefreshToken, t.ExpiresAt
	return c, true, nil
}

// Deauthorize takes openpack off the rider's Strava account: its tokens stop working there (deleting
// ours alone left openpack among their authorised apps, able to upload).
func (s Strava) Deauthorize(ctx context.Context, c StravaCreds, now time.Time) error {
	c, _, err := s.Fresh(ctx, c, now)
	if err != nil {
		return err
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.AuthBase+"/oauth/deauthorize", strings.NewReader(url.Values{"access_token": {c.AccessToken}}.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := s.client().Do(req)
	if err != nil {
		return err
	}
	res.Body.Close()
	if res.StatusCode/100 != 2 {
		return &HTTPError{Status: res.StatusCode}
	}
	return nil
}

// stravaUpload is Strava's answer about an upload: processed into an activity, refused (a
// duplicate, a file it can't read), or still being processed.
type stravaUpload struct {
	ID         json.Number `json:"id"`
	IDStr      string      `json:"id_str"`
	Error      *string     `json:"error"`
	ActivityID json.Number `json:"activity_id"`
}

// stravaPolls: about 20 s of asking; Strava makes a ride's activity in a few.
const stravaPolls = 10

// Processing: Strava has the upload but hasn't made its activity yet (or couldn't be asked): it is
// asked again later by the upload's id (Poll), never sent twice.
type Processing struct{ UploadID string }

func (p *Processing) Error() string { return "Strava is still processing upload " + p.UploadID }

// Upload sends a FIT file; Strava processes it and makes the activity. It returns the activity's
// id once Strava made it (asked again while it processes), else Processing; Strava's refusal (a
// duplicate of an activity already there, a file it can't read) is the upload's failure.
func (s Strava) Upload(ctx context.Context, c StravaCreds, fit []byte, name, externalID string) (string, error) {
	body, contentType := fitForm(fit, map[string]string{"data_type": "fit", "name": name, "external_id": externalID, "trainer": "1"})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.APIBase+"/api/v3/uploads", body)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Authorization", "Bearer "+c.AccessToken)
	res, err := s.client().Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 300))
		return "", &HTTPError{Status: res.StatusCode, Body: string(msg)}
	}
	var up stravaUpload
	json.NewDecoder(res.Body).Decode(&up)
	id := up.IDStr
	if id == "" {
		id = up.ID.String()
	}
	return s.await(ctx, c, id, up)
}

// Poll asks again about an upload Strava was still processing.
func (s Strava) Poll(ctx context.Context, c StravaCreds, uploadID string) (string, error) {
	return s.await(ctx, c, uploadID, stravaUpload{})
}

// await asks Strava about upload `id` until it made the activity or refused the file.
func (s Strava) await(ctx context.Context, c StravaCreds, id string, up stravaUpload) (string, error) {
	every := s.PollEvery
	if every <= 0 {
		every = 2 * time.Second
	}
	for i := 0; i < stravaPolls && (up.Error == nil || *up.Error == "") && up.ActivityID == "" && id != ""; i++ {
		select {
		case <-ctx.Done():
			return "", &Processing{UploadID: id}
		case <-time.After(every):
		}
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.APIBase+"/api/v3/uploads/"+url.PathEscape(id), nil)
		req.Header.Set("Authorization", "Bearer "+c.AccessToken)
		res, err := s.client().Do(req)
		if err != nil {
			break
		}
		// Refused (no such upload, openpack taken off the rider's Strava): not one to ask again.
		if res.StatusCode/100 == 4 && res.StatusCode != http.StatusTooManyRequests {
			res.Body.Close()
			return "", &HTTPError{Status: res.StatusCode}
		}
		var next stravaUpload
		ok := res.StatusCode/100 == 2 && json.NewDecoder(res.Body).Decode(&next) == nil
		res.Body.Close()
		if !ok {
			break
		}
		up = next
	}
	if up.Error != nil && *up.Error != "" {
		return "", &HTTPError{Status: http.StatusUnprocessableEntity, Body: *up.Error}
	}
	if up.ActivityID != "" {
		return up.ActivityID.String(), nil
	}
	if id == "" {
		return "", nil
	}
	// Still processing after the asks (or not answered): a "✓" here hid a refusal to come.
	return "", &Processing{UploadID: id}
}

// HTTPError is an app's refusal; 4xx other than 429 won't succeed on retry.
type HTTPError struct {
	Status int
	Body   string
}

func (e *HTTPError) Error() string {
	if e.Body != "" {
		return fmt.Sprintf("answered %d: %s", e.Status, e.Body)
	}
	return fmt.Sprintf("answered %d", e.Status)
}

// Permanent: retrying the same request can't help.
func Permanent(err error) bool {
	var h *HTTPError
	return errors.As(err, &h) && h.Status >= 400 && h.Status < 500 && h.Status != http.StatusTooManyRequests
}

func fitForm(fit []byte, fields map[string]string) (*bytes.Buffer, string) {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for k, v := range fields {
		w.WriteField(k, v)
	}
	part, _ := w.CreateFormFile("file", "ride.fit")
	part.Write(fit)
	w.Close()
	return &buf, w.FormDataContentType()
}

// PlannedWorkout is a workout on the rider's intervals.icu calendar, as a .zwo file.
type PlannedWorkout struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Date     string `json:"date"`
	Filename string `json:"filename"`
	File     string `json:"file"`
}

// maxPlannedFile bounds one workout file (a .zwo is a few KB).
const maxPlannedFile = 256 << 10

// Planned returns the workouts planned from one day to another (YYYY-MM-DD, the rider's local dates,
// both included), each as the .zwo intervals.icu renders from the plan (targets as % of FTP).
func (i Intervals) Planned(ctx context.Context, c IntervalsCreds, oldest, newest string) ([]PlannedWorkout, error) {
	q := url.Values{"oldest": {oldest}, "newest": {newest}, "category": {"WORKOUT"}, "ext": {"zwo"}}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, i.Base+"/api/v1/athlete/"+url.PathEscape(c.AthleteID)+"/events?"+q.Encode(), nil)
	req.SetBasicAuth("API_KEY", c.APIKey)
	res, err := i.client().Do(req)
	if err != nil {
		return nil, fmt.Errorf("intervals.icu can't be reached: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 300))
		return nil, &HTTPError{Status: res.StatusCode, Body: string(msg)}
	}
	var events []struct {
		ID       json.Number `json:"id"`
		Name     string      `json:"name"`
		Start    string      `json:"start_date_local"`
		Filename string      `json:"workout_filename"`
		File     string      `json:"workout_file_base64"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(&events); err != nil {
		return nil, fmt.Errorf("intervals.icu sent an unreadable calendar: %w", err)
	}
	out := []PlannedWorkout{}
	for _, e := range events {
		file, err := base64.StdEncoding.DecodeString(e.File)
		if err != nil || len(file) == 0 || len(file) > maxPlannedFile {
			continue
		}
		name := e.Filename
		if name == "" {
			name = "workout.zwo"
		}
		out = append(out, PlannedWorkout{ID: e.ID.String(), Name: e.Name, Date: e.Start, Filename: name, File: string(file)})
	}
	return out, nil
}
