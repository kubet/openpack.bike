#!/bin/bash
# The app's bridge conventions (App/Wire.swift), checked on the Mac.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/.build"
xcrun swiftc -swift-version 5 -parse-as-library -Onone "$ROOT/App/Wire.swift" "$ROOT/Tests/WireChecks.swift" -framework CoreBluetooth -o "$ROOT/.build/wire-checks"
"$ROOT/.build/wire-checks"
