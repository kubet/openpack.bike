package api

import (
	"regexp"
	"time"
)

// zoneName is a time zone's name as browsers give it (Europe/Belgrade, America/Argentina/Salta).
var zoneName = regexp.MustCompile(`^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$`)

// riderZone is the rider's time zone: by its name when this server knows it (a ride's day and a
// month's edges each in summer or winter time as they were), else the offset they sent (minutes
// east of UTC, today's), else UTC.
func riderZone(name string, offsetMinutes int) *time.Location {
	if zoneName.MatchString(name) {
		if loc, err := time.LoadLocation(name); err == nil {
			return loc
		}
	}
	if offsetMinutes < -14*60 || offsetMinutes > 14*60 {
		offsetMinutes = 0
	}
	return time.FixedZone("", offsetMinutes*60)
}
