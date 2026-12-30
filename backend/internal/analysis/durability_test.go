package analysis

import "testing"

func TestDurability(t *testing.T) {
	// A 75 kg rider (10 kJ/kg is 750 kJ, 20 is 1500): 5 min at 320 W, 200 W to 750 kJ, 5 min at
	// 300 W, 200 W to 1500 kJ, then 5 min at 280 W and 20 at 250 W.
	p := append(append(append(append(append(repeat(320, 300), repeat(200, 3270)...), repeat(300, 300)...), repeat(200, 3300)...), repeat(280, 300)...), repeat(250, 1200)...)
	a := Analyze(powered(p), Options{})
	got := map[[2]int]float64{}
	for _, d := range a.Durability {
		got[[2]int{d.After, d.S}] = d.W
	}
	// Each 5-minute effort is the best from its threshold; the best 20 minutes, at the end (the
	// 280 W five and 15 at 250 W), counts from every threshold.
	want := map[[2]int]float64{{0, 300}: 320, {10, 300}: 300, {20, 300}: 280, {0, 1200}: 257.5, {10, 1200}: 257.5, {20, 1200}: 257.5}
	if len(got) != len(want) {
		t.Fatalf("points %+v", a.Durability)
	}
	for k, w := range want {
		if !near(got[k], w, .05) {
			t.Fatalf("after %d kJ/kg, %d s: %v W, want %v (%+v)", k[0], k[1], got[k], w, a.Durability)
		}
	}
	// A short ride reaches no threshold; keyboard watts have none at all; no weight, none.
	short := Analyze(powered(repeat(250, 1800)), Options{}).Durability
	if len(short) != 2 || short[0].After != 0 || short[1].After != 0 {
		t.Fatalf("an hour's half at 250 W: %+v", short)
	}
	kb := powered(repeat(250, 1800))
	kb.Src = string(make([]byte, 1800))
	for i := range kb.Src {
		kb.Src = kb.Src[:i] + "k" + kb.Src[i+1:]
	}
	if d := Analyze(kb, Options{}).Durability; len(d) != 0 {
		t.Fatalf("keyboard: %+v", d)
	}
	light := powered(repeat(250, 1800))
	light.Meta.WeightKg = 0
	if d := Analyze(light, Options{}).Durability; len(d) != 0 {
		t.Fatalf("no weight: %+v", d)
	}
}

func TestBestDurability(t *testing.T) {
	prof := BestDurability([]RideDurability{
		{Ride: "a", At: 1, Points: []DurabilityPoint{{0, 300, 320}, {10, 300, 290}, {0, 1200, 270}}},
		{Ride: "b", At: 2, Points: []DurabilityPoint{{0, 300, 310}, {10, 300, 296}, {20, 300, 280}, {10, 1200, 255}}},
		{Ride: "c", At: 3, Points: []DurabilityPoint{{0, 300, 300}, {10, 300, 296}}},
	})
	want := []DurabilityBest{{0, 300, 320, "a", 1}, {0, 1200, 270, "a", 1}, {10, 300, 296, "b", 2}, {10, 1200, 255, "b", 2}, {20, 300, 280, "b", 2}}
	if len(prof.Best) != len(want) {
		t.Fatalf("best %+v", prof.Best)
	}
	for i, w := range want {
		if prof.Best[i] != w {
			t.Fatalf("best[%d] %+v, want %+v", i, prof.Best[i], w)
		}
	}
	if prof.Reached[10] != 3 || prof.Reached[20] != 1 || len(prof.Reached) != 2 {
		t.Fatalf("reached %v", prof.Reached)
	}
}
