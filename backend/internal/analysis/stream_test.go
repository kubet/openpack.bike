package analysis

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

// streamJSON is a small valid stream as the client would send it, with a dropout, a pause and the
// target column left out.
const streamJSON = `{
  "version": 1,
  "meta": {"weightKg": 75, "bikeKg": 8, "cdA": 0.324, "eta": 0.97, "rho": 1.225, "ftp": null, "hrMax": 190,
           "map": "alpine_loop", "routeLength": 4000, "closed": true, "estimated": false},
  "t":   [0, 1000, 2000, 63000, 64000],
  "d":   [0, 8.1, 16.3, 16.3, 24.5],
  "s":   [120, 128.1, 136.3, 136.3, 144.5],
  "alt": [101.2, 101.3, 101.3, 101.3, 101.4],
  "v":   [8.1, 8.2, 8.2, 0.5, 8.2],
  "p":   [210, null, 205, 0, 1e2],
  "sp":  [210, 180, 205, 0, 100],
  "c":   [88, null, 90, 0, 91],
  "hr":  [141, null, 142, 140, 141],
  "g":   [0.031, 0.031, 0.03, 0.03, 0.029],
  "w":   [1.2, 1.2, -0.4, 0, 0],
  "cr":  [0.004, 0.004, 0.004, 0.004, 0.0055],
  "dr":  [0, 35.5, 0, 0, 0],
  "src": "tkttt",
  "ev":  [[0, "start"], [2000, "stop"], [62000, "start"]]
}`

func TestParseStream(t *testing.T) {
	s, err := ParseStream([]byte(streamJSON))
	if err != nil {
		t.Fatal(err)
	}
	if s.Version != 1 || s.Meta.FTP != 0 || s.Meta.HRMax != 190 || len(s.T) != 5 || s.V[1] != 8.2 || s.P[4] != 100 {
		t.Fatalf("parsed %+v", s)
	}
	if !math.IsNaN(s.P[1]) || !math.IsNaN(s.Cad[1]) || len(s.Target) != 5 || !math.IsNaN(s.Target[0]) {
		t.Fatalf("nulls and the left-out target should be NaN: p %v, c %v, tg %v", s.P, s.Cad, s.Target)
	}
	if len(s.Events) != 3 || s.Events[1] != (Event{AtMs: 2000, Kind: "stop"}) {
		t.Fatalf("events %+v", s.Events)
	}
	// Written back, it reads the same.
	b, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	again, err := ParseStream(b)
	if err != nil || again.Src != s.Src || again.Meta != s.Meta || !math.IsNaN(again.P[1]) || again.Alt[4] != 101.4 {
		t.Fatalf("round trip: %v", err)
	}
}

func TestParseStreamRejects(t *testing.T) {
	cases := []struct {
		name, from, to, want string
	}{
		{"mismatched lengths", `"alt": [101.2, 101.3, 101.3, 101.3, 101.4]`, `"alt": [101.2, 101.3, 101.3, 101.3]`, "the alt column has 4 samples, but t has 5"},
		{"time standing still", `"t":   [0, 1000, 2000, 63000, 64000]`, `"t":   [0, 1000, 1000, 63000, 64000]`, "time does not move forward at sample 2"},
		{"time going back", `"t":   [0, 1000, 2000, 63000, 64000]`, `"t":   [0, 1000, 2000, 1500, 64000]`, "time does not move forward at sample 3"},
		{"distance going back", `"d":   [0, 8.1, 16.3, 16.3, 24.5]`, `"d":   [0, 8.1, 16.3, 16.2, 24.5]`, "distance goes backwards at sample 3"},
		{"bad source", `"src": "tkttt"`, `"src": "tkxtt"`, `src has an unknown source 'x' at sample 2`},
		{"short source", `"src": "tkttt"`, `"src": "tktt"`, "src has 4 sources, but t has 5 samples"},
		{"NaN", `"alt": [101.2, 101.3`, `"alt": [101.2, NaN`, "the ride stream is not valid JSON"},
		{"infinity", `"alt": [101.2, 101.3`, `"alt": [101.2, 1e999`, "the alt column has a number too large at sample 1"},
		{"null where a value is needed", `"alt": [101.2, 101.3`, `"alt": [101.2, null`, "the alt column has no value at sample 1"},
		{"a string for a number", `"sp":  [210, 180`, `"sp":  [210, "180"`, "a column must be an array of numbers and nulls"},
		{"negative power", `"p":   [210, null`, `"p":   [-210, null`, "the p column has a negative value at sample 0"},
		{"watts past any sensor", `"p":   [210, null`, `"p":   [1e308, null`, "the p column has a number too large at sample 0"},
		{"a missing column", `"sp":  [210, 180, 205, 0, 100],`, ``, "the ride stream has no sp column"},
		{"another version", `"version": 1`, `"version": 2`, "the ride stream is version 2, and only version 1 can be read"},
		{"a child's weight", `"weightKg": 75`, `"weightKg": 20`, "rider weight must be 30 to 200 kg, not 20"},
		{"a parachute", `"cdA": 0.324`, `"cdA": 1.5`, "drag area (cdA) must be 0.1 to 1 m², not 1.5"},
		{"a perpetual drivetrain", `"eta": 0.97`, `"eta": 1.2`, "drivetrain efficiency (eta) must be 0.8 to 1, not 1.2"},
		{"no samples", `"t":   [0, 1000, 2000, 63000, 64000]`, `"t": []`, "the ride stream has no samples"},
		{"bad event", `[2000, "stop"]`, `[2000]`, "each event must be [ms, kind]"},
	}
	for _, c := range cases {
		doc := strings.Replace(streamJSON, c.from, c.to, 1)
		if doc == streamJSON {
			t.Fatalf("%s: the edit didn't apply", c.name)
		}
		_, err := ParseStream([]byte(doc))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want %q", c.name, err, c.want)
		}
	}
}

func TestParseStreamLimit(t *testing.T) {
	n := MaxSamples + 1
	t0 := make([]string, n)
	for i := range t0 {
		t0[i] = "0"
	}
	doc := `{"version":1,"t":[` + strings.Join(t0, ",") + `]}`
	if _, err := ParseStream([]byte(doc)); err == nil || !strings.Contains(err.Error(), "more than the 172800") {
		t.Fatalf("too long: %v", err)
	}
}

// A column longer than the longest ride is refused before it is held: a small gzip opens into tens
// of millions of values otherwise (64 KB of zeros made a 256 MB column).
func TestStreamRefusesAColumnPastTheLongestRide(t *testing.T) {
	var b strings.Builder
	b.WriteString(`{"version":1,"t":[0`)
	for range MaxSamples {
		b.WriteString(",0")
	}
	b.WriteString(`]}`)
	if _, err := ParseStream([]byte(b.String())); err == nil || !strings.Contains(err.Error(), "48 hours") {
		t.Fatalf("err %v", err)
	}
}

// A stream at the edge of what is taken, every column at once, analyses into numbers that can be
// kept (an analysis with an Inf in it can't be written, and its stream was opened on every view).
func TestStreamAtItsLimitsAnalyses(t *testing.T) {
	const n = 3600
	s := newStream(n)
	for i := range n {
		sign := float64(1 - 2*(i%2))
		s.T[i], s.D[i], s.S[i] = float64(i)*maxSample/n, float64(i)*maxSample/n, maxSample
		s.Alt[i], s.Grade[i], s.Wind[i] = sign*maxSample, sign*maxSample, sign*maxSample
		s.V[i], s.P[i], s.SP[i], s.Cad[i], s.HR[i] = maxSample, maxSample, maxSample, maxSample, maxSample
		s.Crr[i], s.Draft[i], s.Target[i] = maxSample, maxSample, maxSample
	}
	if err := s.validate(); err != nil {
		t.Fatal(err)
	}
	for _, opt := range []Options{{}, {FTP: 250, CP: 260, WPrime: 20000, Recovery: 1.2}} {
		a := Analyze(s, opt)
		if _, err := json.Marshal(a); err != nil {
			t.Fatalf("%+v: %v", opt, err)
		}
		if _, err := json.Marshal(a.Curve); err != nil {
			t.Fatalf("curve: %v", err)
		}
	}
	if b, ok := RecoveryBound(s, 260, 20000); ok && (math.IsNaN(b) || math.IsInf(b, 0)) {
		t.Fatalf("recovery bound %v", b)
	}
}
