package analysis

import (
	"math"
	"slices"
	"time"
)

// Backtest replays a rider's rides in order: each ride against the model fitted on the rides of the
// `window` before it (never the ride itself or anything after it), at the durations the companion
// would predict. Riders don't go all-out on most rides, so a best under the model says little; a
// best over the interval's top does (the model was too low, or the rider improved): how often that
// happens is the honest test of the intervals (about 2.5 % if they are right and nobody improved).
type BacktestPoint struct {
	S         int
	Predicted float64
	Half      float64 // the 95 % interval's half-width
	Observed  float64
}

// BacktestDurations are the predictions scored: the efforts the model is fitted on (3-20 minutes).
var BacktestDurations = []int{180, 300, 720, 1200}

func Backtest(rides map[string]RideCurve, window time.Duration) []BacktestPoint {
	ids := make([]string, 0, len(rides))
	for id := range rides {
		ids = append(ids, id)
	}
	slices.SortFunc(ids, func(a, b string) int { return rides[a].At.Compare(rides[b].At) })
	var out []BacktestPoint
	for i, id := range ids {
		r := rides[id]
		before := map[string]RideCurve{}
		for _, other := range ids[:i] {
			if o := rides[other]; o.At.Before(r.At) && !o.At.Before(r.At.Add(-window)) {
				before[other] = o
			}
		}
		m := FitModel(FitCurve(before))
		for _, s := range BacktestDurations {
			obs, found := bestAt(r.Curve, s)
			w, half, ok := m.Predict(s)
			if found && ok {
				out = append(out, BacktestPoint{S: s, Predicted: w, Half: half, Observed: obs})
			}
		}
	}
	return out
}

// bestAt is a ride's best for `s` seconds: its curve's point at that duration, or the nearest within
// 3 % (past 10 minutes the curve steps about 2 %).
func bestAt(c []MaxPoint, s int) (float64, bool) {
	best, gap := 0.0, math.Inf(1)
	for _, p := range c {
		if d := math.Abs(float64(p.S-s)) / float64(s); d <= .03 && d < gap {
			best, gap = p.W, d
		}
	}
	return best, gap <= .03
}

// BacktestSummary adds up a backtest by duration: how many predictions, how often the ride's best
// went past the interval's top, how close rides came to the model (the ratio's median and 90th
// percentile), and for the rides that were all-out (within NearMaximal of the model) how many the
// interval held: for those, a 95 % interval should hold about 95 %.
type BacktestSummary struct {
	S       int     `json:"s"`
	N       int     `json:"n"`
	Over    float64 `json:"overShare"`
	Median  float64 `json:"medianRatio"`
	P90     float64 `json:"p90Ratio"`
	HalfPct float64 `json:"halfPct"` // the interval's half-width, as a share of the prediction (median)
	NearN   int     `json:"nearN"`
	Held    float64 `json:"heldShare"`
}

// NearMaximal: a ride's best within 5 % of the model counts as an all-out effort.
const NearMaximal = .95

func SummarizeBacktest(ps []BacktestPoint) []BacktestSummary {
	var out []BacktestSummary
	for _, s := range BacktestDurations {
		var ratios, halves []float64
		over, near, held := 0, 0, 0
		for _, p := range ps {
			if p.S != s {
				continue
			}
			ratios = append(ratios, p.Observed/p.Predicted)
			halves = append(halves, p.Half/p.Predicted)
			if p.Observed > p.Predicted+p.Half {
				over++
			}
			if p.Observed >= NearMaximal*p.Predicted {
				near++
				if p.Observed >= p.Predicted-p.Half && p.Observed <= p.Predicted+p.Half {
					held++
				}
			}
		}
		if len(ratios) == 0 {
			continue
		}
		slices.Sort(ratios)
		slices.Sort(halves)
		q := func(xs []float64, f float64) float64 { return round(xs[int(f*float64(len(xs)-1))], 3) }
		sum := BacktestSummary{S: s, N: len(ratios), Over: round(float64(over)/float64(len(ratios)), 3), Median: q(ratios, .5), P90: q(ratios, .9), HalfPct: round(q(halves, .5)*100, 1), NearN: near}
		if near > 0 {
			sum.Held = round(float64(held)/float64(near), 3)
		}
		out = append(out, sum)
	}
	return out
}
