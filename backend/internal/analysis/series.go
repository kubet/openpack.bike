package analysis

import "math"

// Series is chart data against ride distance: at most 600 buckets of equal distance (empty ones left
// out), each the mean of its samples, except WBal, the lowest. All arrays have the same length;
// null means no data in that bucket.
type Series struct {
	D     []Num `json:"d"`
	Alt   []Num `json:"alt"`
	P     []Num `json:"p"` // measured or estimated power
	HR    []Num `json:"hr"`
	V     []Num `json:"v"`
	WBal  []Num `json:"wbal"`
	Draft []Num `json:"draft"` // watts drafting saved
}

// bucket gathers one chart point's samples: sums, counts and the lowest W′ balance.
type bucket struct {
	n, np, nhr              int
	d, alt, v, draft, p, hr float64
	wbal                    float64
}

func (r *ride) series(bal []float64) Series {
	nb := min(maxSeriesPoints, r.n)
	d0, width := r.D[0], (r.D[r.n-1]-r.D[0])/float64(nb)
	bs := make([]bucket, nb)
	for i := range bs {
		bs[i].wbal = math.NaN()
	}
	for i := range r.n {
		k := 0
		if width > 0 {
			k = min(nb-1, int((r.D[i]-d0)/width))
		}
		b := &bs[k]
		b.n++
		b.d += r.D[i] - d0
		b.alt += r.Alt[i]
		b.v += r.V[i]
		b.draft += r.Draft[i]
		if x := r.power[i]; !math.IsNaN(x) {
			b.p += x
			b.np++
		}
		if x := r.HR[i]; !math.IsNaN(x) {
			b.hr += x
			b.nhr++
		}
		if bal != nil && !(bal[i] >= b.wbal) {
			b.wbal = bal[i]
		}
	}
	var s Series
	mean := func(sum float64, n int) Num {
		if n == 0 {
			return Num(math.NaN())
		}
		return Num(sum / float64(n))
	}
	for _, b := range bs {
		if b.n == 0 {
			continue
		}
		s.D = append(s.D, Num(round(b.d/float64(b.n), 0)))
		s.Alt = append(s.Alt, Num(round(b.alt/float64(b.n), 1)))
		s.P = append(s.P, Num(math.Round(float64(mean(b.p, b.np)))))
		s.HR = append(s.HR, Num(math.Round(float64(mean(b.hr, b.nhr)))))
		s.V = append(s.V, mean(b.v, b.n))
		s.WBal = append(s.WBal, Num(math.Round(b.wbal)))
		s.Draft = append(s.Draft, Num(round(b.draft/float64(b.n), 1)))
	}
	return s
}
