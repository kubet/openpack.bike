package game

import "math"

// Route badges: a catalog route ridden whole (a full lap of a loop, or start to finish) on
// measured power, by a signed-in person. Measured here, by the room's own physics, as official
// segment times are: the rider's metres on a trainer or power meter since the last line crossed
// must cover the route (a jump, the keyboard and a dropped signal count none). The browser keeps
// its own (routeBadges.ts); the account's go to the badge list and its XP (progress.go).

// badgeShare, badgeSlackM, badgeLongShare: the route ridden on measured power since the last line,
// for its badge, all but a few metres (a resync, the first push off, a few seconds of a dropped
// signal): a tenth of a short loop, 250 m up to 50 km (a long route's tenth was 16.7 km to skip by
// joining a friend up the road), then half a percent (a 20 s dropout halfway round a 167 km day,
// 5 h 33 ridden, cost its badge). As routeBadges.ts.
const (
	badgeShare     = .9
	badgeSlackM    = 250.0
	badgeLongShare = .005
)

// badgeSlack: what a lap of `length` m may leave uncounted.
func badgeSlack(length float64) float64 {
	return math.Min(length*(1-badgeShare), math.Max(badgeSlackM, length*badgeLongShare))
}

// RouteDone: a catalog route ridden whole by a signed-in person.
type RouteDone struct {
	Map, UserID     string
	LengthM, ClimbM float64
	At              int64
}

// lineCrossed: x crossed the line (a loop's lap, or a point-to-point route's finish).
func (r *Room) lineCrossed(x *Rider) {
	ridden := x.measuredM - x.measuredAt
	x.measuredAt = x.measuredM
	if r.Routes == nil || r.env.Catalog == nil || x.conn == nil || x.UserID == "" || x.pack != nil || x.pacer != nil {
		return
	}
	if ridden < r.env.Length-badgeSlack(r.env.Length) {
		return
	}
	r.Routes(RouteDone{Map: r.env.Map, UserID: x.UserID, LengthM: r.env.Length, ClimbM: r.env.Catalog.Climb, At: r.now()})
	// The rider hears it: the game shows the badge the account has (routeBadge), not its own count.
	x.conn.Send(encode(map[string]string{"t": "routeBadge"}))
}
