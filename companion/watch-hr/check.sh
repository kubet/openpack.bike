#!/bin/bash
set -euo pipefail
ROOT="$(dirname "$0")"
mkdir -p "$ROOT/.build"
xcrun clang -fobjc-arc -fmodules -Wall -Wextra -Werror -c \
  "$ROOT/Watch/HeartBluetoothFactory.m" -o "$ROOT/.build/HeartBluetoothFactory.o"
xcrun swiftc -swift-version 5 -parse-as-library -Onone \
  -import-objc-header "$ROOT/Watch/HeartBluetoothFactory.h" \
  "$ROOT/Shared/HeartWire.swift" "$ROOT/Tests/HeartWireChecks.swift" "$ROOT/.build/HeartBluetoothFactory.o" \
  -framework Foundation -framework CoreBluetooth -o "$ROOT/.build/check-heart-rate"
"$ROOT/.build/check-heart-rate" | bun "$ROOT/Tests/check-heart-rate.ts"
