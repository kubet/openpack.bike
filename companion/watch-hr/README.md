# Watch HR

A minimal, standalone watchOS 26+ app: **Start**, live BPM, **Stop**. HealthKit
collects wrist heart rate during an indoor-cycling workout session. The Watch
publishes the Bluetooth SIG **Heart Rate Service** itself:

- Advertised name: **OpenPack HR**
- Service: **`180D`**
- Measurement: **`2A37`**, notify
- Payload: **`00 BPM`** (uint8; no fabricated contact, energy or RR fields)

Pair it through the game's ordinary **Heart → Pair heart rate** chooser. The
transport is Watch → Bluetooth → the receiving app. It has no phone app, custom
receiver, HTTP polling, account in the riding app, or server-side HR endpoint.

## Install on the Watch

1. Open [`WatchHR.xcodeproj`](WatchHR.xcodeproj) in **Xcode 26.2 or newer**.
2. In **WatchHR → Signing & Capabilities**, select a development team with a valid
   Xcode login and leave **Automatically manage signing** enabled. If necessary,
   use your own unique bundle identifier. The project does not hard-code a team.
3. Connect the Watch's paired iPhone to the Mac over USB, unlock it, and accept its
   **Trust** prompt. Enable Developer Mode on the iPhone if it is not already on.
   Keep Bluetooth and Wi-Fi enabled on the Mac, iPhone and Watch.
4. Unlock the Watch and initiate development pairing in Xcode. Accept **Trust** on
   the Watch. Then enable **Watch Settings → Privacy & Security → Developer Mode**
   and complete its restart/confirmation. Apple documents that the switch can be
   hidden until developer pairing starts. Wait for Xcode to show the Watch's actual
   watchOS version.
5. Select the **physical Watch** as the run destination, then **Run**. Xcode must
   register that Watch and include it in the app's HealthKit-enabled development
   provisioning profile. A generic signed build alone does not register a device.
6. Open **Watch HR**, tap **Start**, and grant the requested Heart Rate, Workout
   and Bluetooth permissions. Wear the Watch snugly and wait for a measurement.
7. In OpenPack, open **Configure → Heart → Pair heart rate**, choose **OpenPack HR**,
   and confirm the BPM changes. Tap **Stop** on the Watch when finished.

The temporary workout is discarded when stopped, rather than saved as a duplicate
ride. Notifications use actual, timestamp-checked HealthKit measurements; a new
subscriber can receive the latest fresh sample. The Watch blanks old readings
after 15 seconds; the receiving game's normal HR timeout remains 5 seconds.
There is no synthetic one-second replay to make missing measurements look fresh.

### Dismissed Trust prompt / missing Watch Developer Mode

If the iPhone connects but the Watch returns `0xE8000095` ("The device rejected the
pairing attempt"), a reported recovery is **iPhone Settings → Developer → Clear
Trusted Computers**. This is the top-level Developer settings page, separate from
the Developer Mode switch under Privacy & Security. Clear it, disconnect/reconnect
the USB cable, and accept fresh Trust prompts on the iPhone and Watch. This clears
computer-trust records, so other development computers may need to be trusted again.

This is supported by [a matching missing-Developer-Mode report](https://github.com/LoopKit/Loop/issues/2165#issuecomment-4871609522)
and a [Watch/Xcode pairing guide](https://bmarkk.tech/blog/apple-dev/aw-connectivity-fix).
It is a troubleshooting step, not a guaranteed fix.
[Apple's Developer Mode instructions](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)
explain the hidden toggle and on-device confirmation. The iPhone is used for
developer setup; the riding app's HR transport remains direct Watch Bluetooth.

## Physical verification

Simulator and host checks cannot establish over-the-air `180D` advertisement, HR
notifications, wrist-down/background continuity, Stop or reconnect. Test these on a
paired physical Watch. If Xcode shows an empty watchOS version, check pairing before
changing the deployment target.

## Native compatibility boundary

The watchOS 26.2 SDK exposes `CBPeripheralManager()` but explicitly marks the typed
`CBMutableService` and `CBMutableCharacteristic` initializers unavailable on watchOS.
[`HeartBluetoothFactory.m`](Watch/HeartBluetoothFactory.m) isolates this boundary:
it checks and invokes the documented initializer selectors through the Objective-C
runtime, preserving `init` ownership. It returns a normal primary service and a
dynamic notify characteristic, or a visible error. SDK headers are not modified.

This is an **experimental watchOS runtime-compatibility path**, not a claim of
documented Apple peripheral support or App Store approval. The Watch reports service
publication/advertising failures and ends its workout if broadcasting is unavailable.
Physical confirmation remains necessary even though both native builds pass.

`WKBackgroundModes=workout-processing` keeps the HealthKit workout running;
`UIBackgroundModes=bluetooth-peripheral` declares the Bluetooth service's background
use. Wrist-down behavior must be included in the physical test.

## Development checks

From the repository root on macOS:

```sh
bun run test:watch
xcodebuild -project companion/watch-hr/WatchHR.xcodeproj -scheme WatchHR \
  -sdk watchsimulator -destination 'generic/platform=watchOS Simulator' \
  -derivedDataPath companion/watch-hr/.build/DerivedData CODE_SIGNING_ALLOWED=NO build
xcodebuild -project companion/watch-hr/WatchHR.xcodeproj -scheme WatchHR \
  -sdk watchos -destination 'generic/platform=watchOS' \
  -derivedDataPath companion/watch-hr/.build/DeviceBuild CODE_SIGNING_ALLOWED=NO build
```

To sign/register from the command line once the physical destination is available:

```sh
xcodebuild -project companion/watch-hr/WatchHR.xcodeproj -scheme WatchHR \
  -configuration Debug -sdk watchos -destination "platform=watchOS,id=$WATCH_UDID" \
  -derivedDataPath companion/watch-hr/.build/SignedDeviceBuild \
  DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
xcrun devicectl device install app --device "$WATCH_UDID" \
  companion/watch-hr/.build/SignedDeviceBuild/Build/Products/Debug-watchos/WatchHR.app
```

`Tests/` is a host-side check executable, not an app component or a riding receiver.
All build products and provisioning material remain in ignored `.build/` directories.
