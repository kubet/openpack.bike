package game

import (
	"compress/gzip"
	"encoding/json"
	"os"
	"testing"
)

// TestHonestyMatchesTheTypeScriptCheck runs the TypeScript check's cases (bin/room-trace.ts writes
// them): the same verdict and the same words for each flag.
func TestHonestyMatchesTheTypeScriptCheck(t *testing.T) {
	f, err := os.Open("testdata/honesty.json.gz")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name    string `json:"name"`
		Samples []struct {
			T float64  `json:"t"`
			P *float64 `json:"p"`
			C *float64 `json:"c"`
		} `json:"samples"`
		WeightKg      float64 `json:"weightKg"`
		WeightChanged bool    `json:"weightChanged"`
		Want          struct {
			Measured bool `json:"measured"`
			Verified bool `json:"verified"`
			Flags    []struct{ Rule, Detail string }
		} `json:"want"`
	}
	if err := json.NewDecoder(z).Decode(&cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		samples := make([]EffortSample, len(c.Samples))
		for i, s := range c.Samples {
			samples[i] = EffortSample{T: s.T, P: s.P, C: s.C}
		}
		got := CheckEffort(samples, c.WeightKg, c.WeightChanged, minMeasuredS)
		if got.Measured != c.Want.Measured || got.Verified != c.Want.Verified || len(got.Flags) != len(c.Want.Flags) {
			t.Errorf("%s: got %+v, want %+v", c.Name, got, c.Want)
			continue
		}
		for i, f := range got.Flags {
			if f.Rule != c.Want.Flags[i].Rule || f.Detail != c.Want.Flags[i].Detail {
				t.Errorf("%s flag %d: got %q %q, want %q %q", c.Name, i, f.Rule, f.Detail, c.Want.Flags[i].Rule, c.Want.Flags[i].Detail)
			}
		}
	}
}
