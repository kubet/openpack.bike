package api

import (
	"context"
	"testing"
	"time"

	"openpack/backend/internal/plans"
	"openpack/backend/internal/store"
)

func TestSegmentBoardsKeepEachRidersBestByCategoryAndDay(t *testing.T) {
	e := newEnv(t, plans.Plan{})
	ana, ben, cy := e.rider(), e.rider(), e.rider()
	a, b, c := ana.signIn("ana@example.com", "Ana"), ben.signIn("ben@example.com", "Ben"), cy.signIn("cy@example.com", "Cy")
	ctx, now := context.Background(), time.Now().UnixMilli()
	for _, x := range []struct {
		user, cat string
		ms        float64
		at        int64
	}{
		{a.ID, "trainer", 61200, now - 3*86_400_000}, // Ana's best, three days ago
		{a.ID, "trainer", 64000, now - 3_600_000},
		{b.ID, "trainer", 62500, now - 7_200_000},
		{c.ID, "trainer", 70000, now - 600_000},
		{c.ID, "kb", 58000, now - 600_000}, // the keyboard's own board
	} {
		if err := e.store.AddSegmentEffort(ctx, x.user, "desert_oval", "sprint", x.cat, x.ms, x.at, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	type row struct {
		Rank int
		Name string
		Ms   float64
		You  bool
	}
	var board struct {
		Rows   []row
		Riders int
		You    *row
	}
	if code := ben.do("GET", "/api/v1/segments/board?map=desert_oval&segment=sprint&cat=trainer&period=all", nil, &board); code != 200 {
		t.Fatalf("board: %d", code)
	}
	if board.Riders != 3 || len(board.Rows) != 3 || board.Rows[0].Name != "Ana" || board.Rows[0].Ms != 61200 || board.Rows[1].Name != "Ben" || !board.Rows[1].You || board.Rows[2].Rank != 3 {
		t.Fatalf("all time: %+v", board)
	}
	if board.You == nil || board.You.Rank != 2 {
		t.Fatalf("Ben's own place: %+v", board.You)
	}
	// The last 24 hours: Ana's best that day is 64.0 s, behind Ben.
	if code := ana.do("GET", "/api/v1/segments/board?map=desert_oval&segment=sprint&cat=trainer&period=day", nil, &board); code != 200 || board.Rows[0].Name != "Ben" || board.Rows[1].Ms != 64000 || board.You.Rank != 2 {
		t.Fatalf("day: %d %+v", code, board)
	}
	// Signed out: the board, no "you"; the keyboard's board is its own.
	guest := e.rider()
	board.You = nil
	if code := guest.do("GET", "/api/v1/segments/board?map=desert_oval&segment=sprint&cat=kb&period=all", nil, &board); code != 200 || len(board.Rows) != 1 || board.Rows[0].Name != "Cy" || board.You != nil {
		t.Fatalf("keyboard: %d %+v", code, board)
	}
	if code := guest.do("GET", "/api/v1/segments/board?map=desert_oval&segment=sprint&cat=ebike&period=all", nil, nil); code != 400 {
		t.Fatalf("a category it doesn't have: %d", code)
	}
}

// Segment Lab: the solo board counts efforts ridden mostly out of a draft (ones kept before power
// and drafting were, not at all); a rider's own efforts come back newest first with their power.
func TestSoloBoardsAndYourEfforts(t *testing.T) {
	e := newEnv(t, plans.Plan{})
	ana, ben := e.rider(), e.rider()
	a, b := ana.signIn("ana@example.com", "Ana"), ben.signIn("ben@example.com", "Ben")
	ctx, now := context.Background(), time.Now().UnixMilli()
	w := func(v float64) *float64 { return &v }
	add := func(user string, ms float64, at int64, avg, draft *float64) {
		if err := e.store.AddSegmentEffort(ctx, user, "desert_oval", "sprint", "trainer", ms, at, avg, draft); err != nil {
			t.Fatal(err)
		}
	}
	add(a.ID, 58000, now-3_600_000, w(410), w(62)) // Ana's fastest: towed most of the way
	add(a.ID, 61000, now-600_000, w(395), w(4))    // her best alone
	add(b.ID, 60000, now-7_200_000, nil, nil)      // Ben's, kept before drafting was
	var board struct {
		Rows []struct {
			Name string
			Ms   float64
		}
	}
	if code := ben.do("GET", "/api/v1/segments/board?map=desert_oval&segment=sprint&cat=trainer&period=all", nil, &board); code != 200 || len(board.Rows) != 2 || board.Rows[0].Ms != 58000 {
		t.Fatalf("all: %d %+v", code, board)
	}
	if code := ben.do("GET", "/api/v1/segments/board?map=desert_oval&segment=sprint&cat=trainer&period=all&solo=1", nil, &board); code != 200 || len(board.Rows) != 1 || board.Rows[0].Ms != 61000 {
		t.Fatalf("solo: %d %+v", code, board)
	}
	var mine struct{ Efforts []store.MyEffort }
	if code := ana.do("GET", "/api/v1/me/segments?map=desert_oval", nil, &mine); code != 200 || len(mine.Efforts) != 2 || mine.Efforts[0].Ms != 61000 || *mine.Efforts[0].AvgW != 395 || *mine.Efforts[1].DraftPct != 62 {
		t.Fatalf("Ana's efforts: %d %+v", code, mine)
	}
	if code := e.rider().do("GET", "/api/v1/me/segments?map=desert_oval", nil, nil); code != 401 {
		t.Fatalf("signed out: %d", code)
	}
}
