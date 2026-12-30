// Package analysis turns a recorded ride into post-ride numbers: power and heart-rate summaries,
// the power curve, W′ balance, where the rider's energy went, climbs and chart series; and, across
// rides, the best power curve, a critical-power model and training load.
//
// It reads ride stream v1, the per-second record the client uploads after a ride, and uses only
// the standard library.
package analysis

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
)

// StreamVersion is the ride stream format this package reads. MaxSamples is 48 hours at one
// sample a second.
const (
	StreamVersion = 1
	MaxSamples    = 172800
	maxEvents     = 10000
	defaultRho    = 1.225 // air density at sea level, the game's
)

// Meta is the rider and bike the ride was simulated with. FTP and HRMax are 0 when unknown (null or
// absent in the JSON).
type Meta struct {
	WeightKg    float64 `json:"weightKg"`
	BikeKg      float64 `json:"bikeKg"`
	CdA         float64 `json:"cdA"` // drag area, m²
	Eta         float64 `json:"eta"` // drivetrain efficiency
	Rho         float64 `json:"rho"` // air density, kg/m³; 0 reads as 1.225
	FTP         float64 `json:"ftp"`
	HRMax       float64 `json:"hrMax"`
	Map         string  `json:"map"`
	RouteLength float64 `json:"routeLength"`
	Closed      bool    `json:"closed"`
	Estimated   bool    `json:"estimated"`
	// The workout or Work me out session ridden (its id, e.g. coach-hard-45), for the companion's pick.
	Session string `json:"session,omitempty"`
}

// Column is one value per sample. A JSON null (no reading that second) is NaN here, and NaN is
// written back as null.
type Column []float64

// Event is a moment in the ride, such as a "stop" or "start", at ms since the first sample. In
// JSON it is the pair [ms, kind].
type Event struct {
	AtMs float64
	Kind string
}

// Stream is ride stream v1: one value per sample in every column, about one sample a second.
type Stream struct {
	Version int     `json:"version"`
	Meta    Meta    `json:"meta"`
	T       Column  `json:"t"`   // ms since the first sample; jumps over pauses
	D       Column  `json:"d"`   // ride distance (m), never going back
	S       Column  `json:"s"`   // route station (m); back to 0 each lap on a closed route
	Alt     Column  `json:"alt"` // altitude (m)
	V       Column  `json:"v"`   // speed at the sample (m/s)
	P       Column  `json:"p"`   // measured or wheel-speed power, mean over the previous second (W); NaN: none
	SP      Column  `json:"sp"`  // the power the physics used (W): measured, or the keyboard's
	Cad     Column  `json:"c"`   // cadence (rpm); NaN: none
	HR      Column  `json:"hr"`  // heart rate (bpm); NaN: none
	Grade   Column  `json:"g"`   // road grade, rise over run
	Wind    Column  `json:"w"`   // headwind (m/s); negative is a tailwind
	Crr     Column  `json:"cr"`  // rolling resistance coefficient of the surface
	Draft   Column  `json:"dr"`  // watts drafting saved (mean over the second)
	Target  Column  `json:"tg"`  // the trainer's target watts; NaN: none
	Src     string  `json:"src"` // per sample: t measured power, e estimated from wheel speed, k keyboard
	Events  []Event `json:"ev"`
}

// ParseStream reads a decompressed ride stream and checks it can be analysed. Columns that may
// hold nulls (p, c, hr, tg) may also be left out, and then read as all null.
func ParseStream(data []byte) (Stream, error) {
	var s Stream
	if err := json.Unmarshal(data, &s); err != nil {
		var syntax *json.SyntaxError
		if errors.As(err, &syntax) {
			return Stream{}, fmt.Errorf("the ride stream is not valid JSON (%v)", err)
		}
		return Stream{}, fmt.Errorf("the ride stream can't be read: %v", err)
	}
	if err := s.validate(); err != nil {
		return Stream{}, err
	}
	return s, nil
}

// maxSample: no reading, road or ride comes near it (a broken sensor's 16 bits are 65535), and
// the analysis's sums of its powers stay finite under it; 1e308 watts made an analysis of +Inf
// that could never be kept.
const maxSample = 1e12

type namedColumn struct {
	name     string
	col      *Column
	nullable bool // a sample may have no reading
	signed   bool // values may be negative
}

func (s *Stream) columns() []namedColumn {
	return []namedColumn{
		{"t", &s.T, false, true}, {"d", &s.D, false, false}, {"s", &s.S, false, false},
		{"alt", &s.Alt, false, true}, {"v", &s.V, false, false}, {"p", &s.P, true, false},
		{"sp", &s.SP, false, false}, {"c", &s.Cad, true, false}, {"hr", &s.HR, true, false},
		{"g", &s.Grade, false, true}, {"w", &s.Wind, false, true}, {"cr", &s.Crr, false, false},
		{"dr", &s.Draft, false, false}, {"tg", &s.Target, true, false},
	}
}

func (s *Stream) validate() error {
	if s.Version != StreamVersion {
		return fmt.Errorf("the ride stream is version %d, and only version %d can be read", s.Version, StreamVersion)
	}
	n := len(s.T)
	if n == 0 {
		return errors.New("the ride stream has no samples")
	}
	if n > MaxSamples {
		return fmt.Errorf("the ride stream has %d samples, more than the %d (48 hours) allowed", n, MaxSamples)
	}
	for _, c := range s.columns() {
		switch {
		case *c.col == nil && c.nullable:
			*c.col = nulls(n)
		case *c.col == nil:
			return fmt.Errorf("the ride stream has no %s column", c.name)
		}
		if len(*c.col) != n {
			return fmt.Errorf("the %s column has %d samples, but t has %d", c.name, len(*c.col), n)
		}
		for i, x := range *c.col {
			switch {
			case math.IsNaN(x) && !c.nullable:
				return fmt.Errorf("the %s column has no value at sample %d", c.name, i)
			case math.Abs(x) > maxSample: // (Inf too)
				return fmt.Errorf("the %s column has a number too large at sample %d", c.name, i)
			case x < 0 && !c.signed:
				return fmt.Errorf("the %s column has a negative value at sample %d", c.name, i)
			}
		}
	}
	if len(s.Src) != n {
		return fmt.Errorf("src has %d sources, but t has %d samples", len(s.Src), n)
	}
	for i := range n {
		if c := s.Src[i]; c != 't' && c != 'e' && c != 'k' {
			return fmt.Errorf("src has an unknown source %q at sample %d (t, e or k)", rune(c), i)
		}
		if i > 0 && s.T[i] <= s.T[i-1] {
			return fmt.Errorf("time does not move forward at sample %d", i)
		}
		if i > 0 && s.D[i] < s.D[i-1] {
			return fmt.Errorf("distance goes backwards at sample %d", i)
		}
	}
	if len(s.Events) > maxEvents {
		return fmt.Errorf("the ride stream has %d events, more than the %d allowed", len(s.Events), maxEvents)
	}
	return s.Meta.validate()
}

func (m *Meta) validate() error {
	switch {
	case !(m.WeightKg >= 30 && m.WeightKg <= 200):
		return fmt.Errorf("rider weight must be 30 to 200 kg, not %g", m.WeightKg)
	case !(m.BikeKg >= 0 && m.BikeKg <= 50):
		return fmt.Errorf("bike weight must be 0 to 50 kg, not %g", m.BikeKg)
	case !(m.CdA >= 0.1 && m.CdA <= 1):
		return fmt.Errorf("drag area (cdA) must be 0.1 to 1 m², not %g", m.CdA)
	case !(m.Eta >= 0.8 && m.Eta <= 1):
		return fmt.Errorf("drivetrain efficiency (eta) must be 0.8 to 1, not %g", m.Eta)
	case m.Rho != 0 && !(m.Rho >= 0.5 && m.Rho <= 1.5):
		return fmt.Errorf("air density (rho) must be 0.5 to 1.5 kg/m³, not %g", m.Rho)
	case !(m.FTP >= 0 && m.FTP <= 1000):
		return fmt.Errorf("FTP must be 0 (unknown) to 1000 W, not %g", m.FTP)
	case !(m.HRMax >= 0 && m.HRMax <= 250):
		return fmt.Errorf("maximum heart rate must be 0 (unknown) to 250 bpm, not %g", m.HRMax)
	}
	if m.Rho == 0 {
		m.Rho = defaultRho
	}
	return nil
}

func nulls(n int) Column {
	c := make(Column, n)
	for i := range c {
		c[i] = math.NaN()
	}
	return c
}

var errColumn = errors.New("a column must be an array of numbers and nulls")

// UnmarshalJSON reads an array of numbers and nulls without allocating per value (a stream has up
// to 172,800 values a column). A number too large to hold is kept as ±Inf for validate to name.
func (c *Column) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if string(b) == "null" {
		*c = nil
		return nil
	}
	if len(b) < 2 || b[0] != '[' {
		return errColumn
	}
	// A column longer than the longest ride is refused before it is held (a small gzip can open into
	// tens of millions of values).
	n := bytes.Count(b, []byte{','}) + 1
	if n > MaxSamples {
		return fmt.Errorf("the ride stream has %d samples, more than the %d (48 hours) allowed", n, MaxSamples)
	}
	out := make(Column, 0, n)
	for i := skipSpace(b, 1); ; {
		if b[i] == ']' && len(out) == 0 {
			break
		}
		j := i
		for j < len(b) && b[j] != ',' && b[j] != ']' && !isSpace(b[j]) {
			j++
		}
		if tok := b[i:j]; string(tok) == "null" {
			out = append(out, math.NaN())
		} else {
			x, err := strconv.ParseFloat(string(tok), 64)
			if err != nil && !errors.Is(err, strconv.ErrRange) {
				return errColumn
			}
			out = append(out, x)
		}
		if j = skipSpace(b, j); j >= len(b) {
			return errColumn
		}
		if b[j] == ']' {
			break
		}
		if b[j] != ',' {
			return errColumn
		}
		i = skipSpace(b, j+1)
	}
	*c = out
	return nil
}

// MarshalJSON writes NaN as null.
func (c Column) MarshalJSON() ([]byte, error) {
	if c == nil {
		return []byte("null"), nil
	}
	b := make([]byte, 0, 8*len(c)+2)
	b = append(b, '[')
	for i, x := range c {
		if i > 0 {
			b = append(b, ',')
		}
		if math.IsNaN(x) || math.IsInf(x, 0) {
			b = append(b, "null"...)
		} else {
			b = strconv.AppendFloat(b, x, 'g', -1, 64)
		}
	}
	return append(b, ']'), nil
}

func isSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\n' || c == '\r' }

func skipSpace(b []byte, i int) int {
	for i < len(b) && isSpace(b[i]) {
		i++
	}
	return i
}

func (e *Event) UnmarshalJSON(b []byte) error {
	var pair []json.RawMessage
	if json.Unmarshal(b, &pair) != nil || len(pair) != 2 ||
		json.Unmarshal(pair[0], &e.AtMs) != nil || json.Unmarshal(pair[1], &e.Kind) != nil {
		return errors.New("each event must be [ms, kind]")
	}
	return nil
}

func (e Event) MarshalJSON() ([]byte, error) { return json.Marshal([]any{e.AtMs, e.Kind}) }
