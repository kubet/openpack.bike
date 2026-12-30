// Package jev asks TypeSafe's Jev (POST /v1/systemone) typed questions about a piece of state:
// "choice" questions answer with one of their options and a probability for each. Jev reads; it
// never writes text or numbers, so what a rider sees is computed by our code from what it chose
// (docs.typesafe.ai: keep arithmetic in code, let Jev pick among named buckets).
package jev

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
)

const (
	Endpoint = "https://api.typesafe.ai/v1/systemone"
	// Model is pinned: "jev-latest" moves. A new version is calibrated first (api's TestAskCalibration).
	Model = "jev-1.13.0"
	// The most of a response read (a few questions' answers are well under 4 KB).
	responseLimit = 64 << 10
)

// Question is a "choice": Instructions say what to judge, Options name each answer and what it means.
type Question struct {
	Instructions string
	Options      map[string]string
}

// Answer is the option Jev chose, with its probability and every option's.
type Answer struct {
	Choice        string
	P             float64
	Probabilities map[string]float64
}

type Client struct {
	Key      string
	Endpoint string // default Endpoint
	HTTP     *http.Client
}

// ErrInvalid: Jev answered something other than the questions asked (a schema it doesn't keep):
// treated as no answer, never guessed at.
var ErrInvalid = errors.New("jev: invalid response")

// Ask asks the questions about state at once (Jev answers each on its own). It returns the
// answers by question name and the model that answered, or an error: callers show nothing then.
func (c *Client) Ask(ctx context.Context, state any, questions map[string]Question) (map[string]Answer, string, error) {
	qs := map[string]any{}
	for name, q := range questions {
		qs[name] = map[string]any{"type": "choice", "instructions": q.Instructions, "criteria": q.Options}
	}
	body, err := json.Marshal(map[string]any{"model": Model, "state": state, "questions": qs})
	if err != nil {
		return nil, "", err
	}
	endpoint := c.Endpoint
	if endpoint == "" {
		endpoint = Endpoint
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Authorization", "Bearer "+c.Key)
	req.Header.Set("Content-Type", "application/json")
	client := c.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, responseLimit))
	if err != nil {
		return nil, "", err
	}
	if res.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("jev: status %d", res.StatusCode)
	}
	return parse(raw, questions)
}

// parse checks the response strictly: exactly the questions asked, each a choice among its own
// options with probabilities that are probabilities, summing to 1, the chosen one the highest.
func parse(raw []byte, questions map[string]Question) (map[string]Answer, string, error) {
	var out struct {
		Model   string `json:"model"`
		Answers map[string]struct {
			Type          string             `json:"type"`
			Choice        string             `json:"choice"`
			Probabilities map[string]float64 `json:"probabilities"`
		} `json:"answers"`
	}
	// (The pinned model's answers only: another version's were never calibrated.)
	if json.Unmarshal(raw, &out) != nil || out.Model != Model || len(out.Answers) != len(questions) {
		return nil, "", ErrInvalid
	}
	answers := map[string]Answer{}
	for name, q := range questions {
		a, ok := out.Answers[name]
		if !ok || a.Type != "choice" || len(a.Probabilities) != len(q.Options) {
			return nil, "", ErrInvalid
		}
		sum, top := 0.0, 0.0
		for option, p := range a.Probabilities {
			if _, known := q.Options[option]; !known || !(p >= 0 && p <= 1) {
				return nil, "", ErrInvalid
			}
			sum += p
			top = math.Max(top, p)
		}
		// Probabilities come rounded to 2 decimals: their sum is 1 within half a hundredth each.
		chosen, ok := a.Probabilities[a.Choice]
		if !ok || math.Abs(sum-1) > 0.005*float64(len(q.Options))+1e-9 || chosen < top {
			return nil, "", ErrInvalid
		}
		answers[name] = Answer{Choice: a.Choice, P: chosen, Probabilities: a.Probabilities}
	}
	return answers, out.Model, nil
}
