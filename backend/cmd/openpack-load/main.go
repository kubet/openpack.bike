// openpack-load rides simulated people into a rooms runner over real WebSockets, as the game server
// bridges them, to measure what one runner holds: each rider says hello, then sends its input 20
// times a second (a trainer's watts and cadence) and reads everything the room sends.
//
//	go run ./cmd/openpack-load -riders 200 -rooms 10 -seconds 30
//
// It reports what each rider received (bytes, snapshots, the longest gap between two), the riders
// the runner turned away or dropped, and the runner's own load (/rt/v1/load) at the end.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

type result struct {
	bytes, snaps int64
	maxGap       time.Duration
	refused      string
	dropped      bool
}

func main() {
	url := flag.String("url", "ws://127.0.0.1:8787/rt/v1", "the runner's rooms endpoint")
	mapName := flag.String("map", "desert_oval", "route")
	riders := flag.Int("riders", 100, "simulated people")
	rooms := flag.Int("rooms", 1, "rooms they ride in: 1 is the route's public room, more are private rooms")
	seconds := flag.Int("seconds", 20, "how long each rides once all are in")
	ramp := flag.Duration("ramp", 5*time.Millisecond, "time between two joins")
	pack := flag.String("pack", "off", "the pack the first rider of a room asks for (off, easy, steady, strong)")
	version := flag.Int("v", 2, "protocol version the riders speak (1: JSON snapshots, 2: binary)")
	flag.Parse()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var wg sync.WaitGroup
	var joined atomic.Int64
	results := make([]result, *riders)
	all := time.Duration(*riders)**ramp + time.Duration(*seconds)*time.Second
	end := time.Now().Add(all)
	codes := make([]string, *rooms)
	for i := range codes {
		codes[i] = fmt.Sprintf("load%06d%02d", rand.IntN(1000000), i)
	}
	for i := 0; i < *riders; i++ {
		wg.Add(1)
		room := ""
		if *rooms > 1 {
			room = codes[i%*rooms]
		}
		go func(i int, room string) {
			defer wg.Done()
			results[i] = ride(ctx, *url, i, *mapName, room, *pack, *version, end, &joined)
		}(i, room)
		time.Sleep(*ramp)
	}
	// The runner's own report while everyone rides (two seconds before the end).
	report := make(chan string, 1)
	go func() {
		// Read once everyone is in (the runner reports rates since its last report), then near the end.
		time.Sleep(time.Until(end) - time.Duration(*seconds)*time.Second + time.Second)
		runnerLoad(*url)
		time.Sleep(time.Until(end) - 2*time.Second)
		load, err := runnerLoad(*url)
		if err != nil {
			load = err.Error()
		}
		report <- load
	}()
	wg.Wait()

	var bytes, snaps int64
	var gaps []time.Duration
	refused := map[string]int{}
	dropped := 0
	for _, r := range results {
		if r.refused != "" {
			refused[r.refused]++
			continue
		}
		if r.dropped {
			dropped++
		}
		bytes += r.bytes
		snaps += r.snaps
		gaps = append(gaps, r.maxGap)
	}
	n := len(gaps)
	fmt.Printf("riders %d in %d room(s), protocol v%d, %d s each once all in\n", *riders, *rooms, *version, *seconds)
	fmt.Printf("joined %d · refused %v · dropped mid-ride %d\n", joined.Load(), refused, dropped)
	if n > 0 {
		sort.Slice(gaps, func(a, b int) bool { return gaps[a] < gaps[b] })
		secs := all.Seconds()
		fmt.Printf("per rider: %.1f KB/s down, %.1f snapshots/s; longest snapshot gap p50 %v, p99 %v, max %v\n",
			float64(bytes)/float64(n)/secs/1000, float64(snaps)/float64(n)/secs, gaps[n/2], gaps[min(n-1, n*99/100)], gaps[n-1])
		fmt.Printf("all riders: %.2f MB/s down from the runner\n", float64(bytes)/secs/1e6)
	}
	fmt.Printf("runner: %s\n", <-report)
}

// ride is one person: hello, input at 20 Hz until `end`, everything read and counted.
func ride(ctx context.Context, url string, i int, mapName, room, pack string, version int, end time.Time, joined *atomic.Int64) (res result) {
	dctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	c, _, err := websocket.Dial(dctx, url, nil)
	cancel()
	if err != nil {
		res.refused = "dial: " + strings.SplitN(err.Error(), ":", 2)[0]
		return
	}
	defer c.CloseNow()
	c.SetReadLimit(4 << 20)
	hello := map[string]any{"t": "hello", "v": version, "id": fmt.Sprintf("load-%d-%d", os.Getpid(), i), "name": fmt.Sprintf("Load %d", i), "map": mapName, "pack": pack, "weightKg": 60 + rand.Float64()*30, "ftp": 200 + rand.Float64()*100}
	if room != "" {
		hello["room"] = room
	}
	b, _ := json.Marshal(hello)
	if c.Write(ctx, websocket.MessageText, b) != nil {
		res.refused = "hello"
		return
	}
	rctx, stop := context.WithDeadline(ctx, end)
	defer stop()
	welcomed, reading := make(chan struct{}), make(chan struct{})
	// The counts are whole once the reader has stopped.
	defer func() { c.CloseNow(); <-reading }()
	go func() {
		defer close(reading)
		var last time.Time
		for {
			_, data, err := c.Read(rctx)
			if err != nil {
				if rctx.Err() == nil && res.refused == "" {
					res.dropped = true
				}
				return
			}
			res.bytes += int64(len(data))
			kind := messageKind(data)
			if len(data) > 0 && data[0] == 1 {
				kind = "snap" // binary (protocol v2)
			}
			switch kind {
			case "welcome":
				joined.Add(1)
				close(welcomed)
			case "err":
				var m struct{ Msg string }
				json.Unmarshal(data, &m)
				res.refused = m.Msg
				stop()
				return
			case "snap":
				now := time.Now()
				if !last.IsZero() && now.Sub(last) > res.maxGap {
					res.maxGap = now.Sub(last)
				}
				last = now
				res.snaps++
			}
		}
	}()
	select {
	case <-welcomed:
	case <-rctx.Done():
		return
	}
	t := time.NewTicker(50 * time.Millisecond)
	defer t.Stop()
	seq := 0
	power := 150 + rand.Float64()*150
	for {
		select {
		case <-rctx.Done():
			c.Close(websocket.StatusNormalClosure, "")
			return
		case <-t.C:
			seq++
			power += (rand.Float64() - .5) * 10
			msg := fmt.Sprintf(`{"t":"input","pedal":1,"brake":0,"seq":%d,"trainer":{"power":%.0f,"cadence":%.0f}}`, seq, power, 85+rand.Float64()*10)
			if c.Write(rctx, websocket.MessageText, []byte(msg)) != nil {
				return
			}
		}
	}
}

// messageKind reads a message's "t" without decoding the rest (near the start: the room writes
// some messages with their keys sorted, after an id).
func messageKind(data []byte) string {
	i := strings.Index(string(data[:min(len(data), 160)]), `"t":"`)
	if i < 0 {
		return ""
	}
	rest := data[i+5:]
	j := strings.IndexByte(string(rest[:min(len(rest), 16)]), '"')
	if j < 0 {
		return ""
	}
	return string(rest[:j])
}

// runnerLoad is the runner's own report, from its load endpoint beside the rooms'.
func runnerLoad(wsURL string) (string, error) {
	u := strings.Replace(strings.Replace(wsURL, "ws://", "http://", 1), "wss://", "https://", 1) + "/load"
	res, err := http.Get(u)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	return strings.TrimSpace(string(b)), err
}
