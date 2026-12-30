#!/bin/bash
# Runs "OpenPack Test" (TestPeripheral.swift) on this Mac for the app's on-phone self-test.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/.build"
xcrun swiftc -swift-version 5 -O "$ROOT/Tests/TestPeripheral.swift" -framework CoreBluetooth -o "$ROOT/.build/test-peripheral"
"$ROOT/.build/test-peripheral" "${1:-120}"
