package game

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"sort"
	"sync"
	"time"
)

// Directory is every room the API answers for: this process's (Local, nil when it has none) and
// the runners' (asked over HTTP with the runners' key; one that doesn't answer within a second is
// left out).
type Directory struct {
	Local   *Hub
	Runners []string
	Key     string
	Client  *http.Client
}

func (d *Directory) ask(ctx context.Context, runner, path string, body []byte, v any) bool {
	client := d.Client
	if client == nil {
		client = &http.Client{Timeout: time.Second}
	}
	method, in := http.MethodGet, io.Reader(nil)
	if body != nil {
		method, in = http.MethodPost, bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, runner+path, in)
	if err != nil {
		return false
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set(RunnerKeyHeader, d.Key)
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	return res.StatusCode == http.StatusOK && json.NewDecoder(res.Body).Decode(v) == nil
}

// each asks every runner at once (a POST of `body` when there is one).
func (d *Directory) each(path string, body []byte, got func(body []byte)) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	var wg sync.WaitGroup
	var mu sync.Mutex
	for _, runner := range d.Runners {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var raw json.RawMessage
			if d.ask(ctx, runner, path, body, &raw) {
				mu.Lock()
				got(raw)
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
}

// People: everyone riding on every runner, private rooms too.
func (d *Directory) People() int {
	n := 0
	if d.Local != nil {
		n = d.Local.People()
	}
	d.each("/rt/v1/load", nil, func(body []byte) {
		var l Load
		if json.Unmarshal(body, &l) == nil {
			n += l.People
		}
	})
	return n
}

// Lobbies: every runner's routes being ridden, one lobby a route, busiest first.
func (d *Directory) Lobbies() []Lobby {
	byMap := map[string]*Lobby{}
	add := func(list []Lobby) {
		for _, l := range list {
			if m := byMap[l.Map]; m != nil {
				m.Riders += l.Riders
				m.Bots += l.Bots
			} else {
				l := l
				byMap[l.Map] = &l
			}
		}
	}
	if d.Local != nil {
		add(d.Local.Lobbies())
	}
	d.each("/rt/v1/lobbies", nil, func(body []byte) {
		var list []Lobby
		if json.Unmarshal(body, &list) == nil {
			add(list)
		}
	})
	out := make([]Lobby, 0, len(byMap))
	for _, l := range byMap {
		out = append(out, *l)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Riders != out[j].Riders {
			return out[i].Riders > out[j].Riders
		}
		return out[i].Map < out[j].Map
	})
	return out
}

// Riding: where each of these accounts rides, on any runner.
func (d *Directory) Riding(userIDs []string) map[string]Where {
	out := map[string]Where{}
	if d.Local != nil {
		for id, w := range d.Local.Riding(userIDs) {
			out[id] = w
		}
	}
	if len(userIDs) == 0 || len(d.Runners) == 0 {
		return out
	}
	ids, _ := json.Marshal(userIDs)
	d.each("/rt/v1/riding", ids, func(body []byte) {
		var where map[string]Where
		if json.Unmarshal(body, &where) == nil {
			for id, w := range where {
				out[id] = w
			}
		}
	})
	return out
}
