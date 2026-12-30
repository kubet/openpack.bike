package jev

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

var two = map[string]Question{"kind": {Instructions: "?", Options: map[string]string{"a": "A", "b": "B"}}}

// A response is taken only as the questions asked: their options, probabilities summing to 1, the
// chosen one the highest; anything else is no answer.
func TestResponsesAreCheckedStrictly(t *testing.T) {
	ok := `{"model":"jev-1.13.0","answers":{"kind":{"type":"choice","choice":"b","probabilities":{"a":0.2,"b":0.8},"confidence":0.6}},"usage":{"input_tokens":9,"output_tokens":0}}`
	if a, model, err := parse([]byte(ok), two); err != nil || model != "jev-1.13.0" || a["kind"].Choice != "b" || a["kind"].P != 0.8 {
		t.Fatalf("%+v %s %v", a, model, err)
	}
	// Rounded to hundredths, two options may sum to 1.01.
	if _, _, err := parse([]byte(`{"model":"jev-1.13.0","answers":{"kind":{"type":"choice","choice":"b","probabilities":{"a":0.5,"b":0.51}}}}`), two); err != nil {
		t.Fatalf("rounded: %v", err)
	}
	for name, bad := range map[string]string{
		"not chosen the highest": `{"model":"jev-1.13.0","answers":{"kind":{"type":"choice","choice":"a","probabilities":{"a":0.2,"b":0.8}}}}`,
		"an option not asked":    `{"model":"jev-1.13.0","answers":{"kind":{"type":"choice","choice":"c","probabilities":{"a":0.2,"c":0.8}}}}`,
		"not summing to 1":       `{"model":"jev-1.13.0","answers":{"kind":{"type":"choice","choice":"b","probabilities":{"a":0.25,"b":0.8}}}}`,
		"a question missing":     `{"model":"jev-1.13.0","answers":{}}`,
		"another model":          `{"model":"gpt","answers":{"kind":{"type":"choice","choice":"b","probabilities":{"a":0.2,"b":0.8}}}}`,
		"not a choice":           `{"model":"jev-1.13.0","answers":{"kind":{"type":"noul","noul":0.4}}}`,
		"not JSON":               `<html>`,
	} {
		if _, _, err := parse([]byte(bad), two); err != ErrInvalid {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// The request: the pinned model, the key as a bearer token, the state, and choice questions.
func TestAskSendsChoiceQuestions(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Model     string
			State     map[string]string
			Questions map[string]struct {
				Type     string
				Criteria map[string]string
			}
		}
		json.NewDecoder(r.Body).Decode(&in)
		if r.Header.Get("Authorization") != "Bearer k" || in.Model != Model || in.State["question"] != "q?" || in.Questions["kind"].Type != "choice" || in.Questions["kind"].Criteria["a"] != "A" {
			w.WriteHeader(400)
			return
		}
		w.Write([]byte(`{"model":"jev-1.13.0","answers":{"kind":{"type":"choice","choice":"a","probabilities":{"a":0.9,"b":0.1}}},"usage":{"input_tokens":9,"output_tokens":0}}`))
	}))
	defer srv.Close()
	c := &Client{Key: "k", Endpoint: srv.URL}
	if a, _, err := c.Ask(context.Background(), map[string]string{"question": "q?"}, two); err != nil || a["kind"].Choice != "a" {
		t.Fatalf("%+v %v", a, err)
	}
	c.Key = "wrong"
	if _, _, err := c.Ask(context.Background(), map[string]string{"question": "q?"}, two); err == nil {
		t.Fatal("a refused request answered")
	}
}

// Only the pinned model's answers are read: another version's were never calibrated against the
// questions (any "jev-…" was taken).
func TestParseRefusesAnotherModelVersion(t *testing.T) {
	two := map[string]Question{"kind": {Instructions: "x", Options: map[string]string{"a": "A", "b": "B"}}}
	if _, _, err := parse([]byte(`{"model":"jev-0.1-uncalibrated","answers":{"kind":{"type":"choice","choice":"b","probabilities":{"a":0.2,"b":0.8}}}}`), two); err == nil {
		t.Fatal("another model version's answers were read")
	}
}
