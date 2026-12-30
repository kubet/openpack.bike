package api

import (
	_ "embed"
	"encoding/json"
	"slices"
)

// catalogJSON: the built-in routes and the modes each offers ("race", "group", "workout", "coach"),
// as bin/blueprints.ts writes them from src/shared/catalogRoutes.ts.
//
//go:embed catalog.json
var catalogJSON []byte

var catalog = func() map[string][]string {
	var c map[string][]string
	if err := json.Unmarshal(catalogJSON, &c); err != nil {
		panic("catalog.json: " + err.Error())
	}
	return c
}()

// offers: the built-in route is in the list of that kind of ride (a scheduled race on a group
// ride's 167 km, or on a map no list has, is not one the game offers).
func offers(route, mode string) bool {
	return slices.Contains(catalog[route], mode)
}
