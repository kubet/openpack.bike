package analysis

import (
	"math"
	"strings"
)

// testMeta is a 75 kg rider on an 8 kg bike with the game's air and drivetrain.
var testMeta = Meta{WeightKg: 75, BikeKg: 8, CdA: 0.324, Eta: 0.97, Rho: 1.225, FTP: 250, HRMax: 190,
	Map: "test_loop", RouteLength: 4000, Closed: true}

// newStream is n samples a second apart on the flat at 8 m/s, with no power, cadence or heart rate.
func newStream(n int) Stream {
	s := Stream{Version: 1, Meta: testMeta, Src: strings.Repeat("t", n)}
	for _, c := range s.columns() {
		*c.col = make(Column, n)
	}
	for i := range n {
		s.T[i], s.D[i], s.V[i] = float64(i)*1000, 8*float64(i), 8
		s.S[i], s.Alt[i], s.Crr[i] = math.Mod(s.D[i], 4000), 100, 0.004
		s.P[i], s.Cad[i], s.HR[i], s.Target[i] = math.NaN(), math.NaN(), math.NaN(), math.NaN()
	}
	return s
}

// powered is newStream with this measured power each second (NaN: a dropout, ridden on keyboard).
func powered(p []float64) Stream {
	s := newStream(len(p))
	src := []byte(s.Src)
	for i, x := range p {
		s.P[i] = x
		if math.IsNaN(x) {
			src[i] = 'k'
		} else {
			s.SP[i] = x
		}
	}
	s.Src = string(src)
	return s
}

func repeat(x float64, n int) []float64 {
	out := make([]float64, n)
	for i := range out {
		out[i] = x
	}
	return out
}

// simTruth is what the simulated physics actually did, in J.
type simTruth struct {
	pedal, aero, draftSaved, rolling, gravity, kinetic float64
}

// simulate rides the game's physics for the given seconds, integrated at 10 Hz over rolling hills,
// a gusting headwind, three surfaces, on-and-off drafting and varying power; it samples at 1 Hz
// like the client (speed, distance, altitude, grade, wind and surface at the sample instant; power
// and draft the mean of the second before it). drafting false keeps the draft at 0.
func simulate(seconds int, drafting bool) (Stream, simTruth) {
	const sub = 10
	m, eta := testMeta.WeightKg+testMeta.BikeKg, testMeta.Eta
	k := 0.5 * testMeta.Rho * testMeta.CdA
	grade := func(d float64) float64 { return 0.05*math.Sin(d/700) + 0.02*math.Sin(d/170+1) }
	wind := func(t float64) float64 { return 2 + 1.5*math.Sin(t/90) + 0.5*math.Sin(t/11) }
	crr := func(d float64) float64 { return []float64{0.004, 0.0055, 0.012}[int(d/1500)%3] }
	draft := func(t float64) float64 {
		if !drafting || int(t/120)%2 == 0 {
			return 0
		}
		return 35 + 15*math.Sin(t/7)
	}
	power := func(t float64) float64 { return 230 + 90*math.Sin(t/45) + 40*math.Sin(t/6.3) }

	n := seconds + 1
	s := Stream{Version: 1, Meta: testMeta, Src: strings.Repeat("t", n)}
	for _, c := range s.columns() {
		*c.col = make(Column, 0, n)
	}
	var truth simTruth
	v, d, alt := 7.0, 0.0, 150.0
	pMean, drMean := power(0), draft(0)
	for sec := 0; ; sec++ {
		t := float64(sec)
		s.T = append(s.T, t*1000)
		s.D = append(s.D, d)
		s.S = append(s.S, math.Mod(d, 4000))
		s.Alt = append(s.Alt, alt)
		s.V = append(s.V, v)
		s.P = append(s.P, pMean)
		s.SP = append(s.SP, pMean)
		s.Cad = append(s.Cad, 85+5*math.Sin(t/30))
		s.HR = append(s.HR, 110+0.12*pMean+t/600)
		s.Grade = append(s.Grade, grade(d))
		s.Wind = append(s.Wind, wind(t))
		s.Crr = append(s.Crr, crr(d))
		s.Draft = append(s.Draft, drMean)
		s.Target = append(s.Target, math.NaN())
		if sec == seconds {
			break
		}
		pMean, drMean = 0, 0
		for j := range sub {
			tt, dt := t+float64(j)/sub, 1.0/sub
			p, w, dr, g, c := power(tt), wind(tt), draft(tt), grade(d), crr(d)
			cos := 1 / math.Sqrt(1+g*g)
			aero := k * (v + w) * math.Abs(v+w)
			drag := aero
			if aero > 0 {
				drag = math.Max(0, aero-dr/math.Max(0.5, v))
			}
			force := p*eta/math.Max(v, 0.5) - m*gravity*cos*(g+c) - drag
			next := v + force/m*dt
			dd := (v + next) / 2 * dt
			truth.pedal += p * dt
			truth.aero += drag * dd
			truth.draftSaved += (aero - drag) * dd
			truth.rolling += m * gravity * cos * c * dd
			truth.gravity += m * gravity * g * cos * dd
			truth.kinetic += 0.5 * m * (next*next - v*v)
			alt += g * cos * dd
			d += dd
			v = next
			pMean += p / sub
			drMean += dr / sub
		}
	}
	return s, truth
}

func near(got, want, tol float64) bool { return math.Abs(got-want) <= tol }
