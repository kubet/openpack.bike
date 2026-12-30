# OpenPack for iPhone and iPad

Apple lets no browser on iPhone or iPad use Bluetooth, so trainers can't pair in Safari or
Chrome there. This app is OpenPack (https://openpack.bike) in a web view, plus what Safari
can't give a web page:

- **Bluetooth.** CoreBluetooth behind the page's own Web Bluetooth calls
  (`src/client/native/bluetooth.ts`): the device chooser, saved devices reconnecting at start,
  notifications, reads, writes, drops. The game's pairing code is the same as in Chrome.
- **Google sign-in.** Google refuses sign-ins inside an app's web view, so it runs in the
  system's sign-in sheet and hands the app a code that only the app can redeem (it holds the
  PKCE verifier; backend `googleApp`).
- **Screen on while riding**, and **files** (a ride's .FIT, photos, calendar entries) through the
  share sheet.
- Outside links open in Safari's in-app view; a lost connection shows a Try again screen; if iOS
  ends the page's process, the page loads again.

Everything else is the website, so the app needs no update when the game changes.

| File | What it does |
| --- | --- |
| `App/WebViewController.swift` | the web view, which pages stay in the app, sign-in sheet, share sheet, offline screen |
| `App/Bridge.swift` | the page's requests (`webkit.messageHandlers.openpack`) and events (`window.__openpackNative`) |
| `App/Bluetooth.swift` | CoreBluetooth: scan, connect (15 s limit), GATT, drops |
| `App/Wire.swift` | UUID forms, property names, advertisement fields, PKCE, file names |
| `App/SelfTest.swift` | development checks (Debug builds only) |
| `Tests/check.sh` | `Wire.swift` checks on the Mac |
| `Tests/peripheral.sh` | the Mac as a test heart strap + trainer control point ("OpenPack Test") |

## Install on your iPhone

Xcode 26.2 or newer. Free ("Personal Team") signing works; its apps stop opening after 7 days
(build and install again) and a phone holds at most 3 of them.

1. Xcode needs the iOS platform once: **Xcode → Settings → Components → iOS 26.2** (about 8 GB),
   or `xcodebuild -downloadPlatform iOS`.
2. Connect the iPhone by cable, unlock it, trust the Mac. Developer Mode on (Settings → Privacy &
   Security → Developer Mode).
3. Open `OpenPack.xcodeproj`, select the **OpenPack** target → Signing & Capabilities → your team
   (bundle id: `dev.openpack.local.ios.personal` if `dev.openpack.local.ios` is taken), pick the
   iPhone as run destination, **Run**. Or from the command line:

   ```sh
   xcodebuild -project OpenPack.xcodeproj -scheme OpenPack -configuration Release \
     -destination 'id=<iPhone UDID>' -derivedDataPath .build/dd \
     DEVELOPMENT_TEAM=<team> PRODUCT_BUNDLE_IDENTIFIER=dev.openpack.local.ios.personal \
     -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
   xcrun devicectl device install app --device <iPhone UDID> .build/dd/Build/Products/Release-iphoneos/OpenPack.app
   ```
4. On first pairing, allow Bluetooth.

On the App Store or TestFlight this needs a paid Apple Developer account (and an app icon asset
catalog: Xcode 26's asset compiler needs the iOS platform from step 1, so the icons are plain
PNGs in `App/Icons` for now).

## Develop

- **Another server:** launch with `-OPBaseURL http://<mac-ip>:3000` (Xcode: scheme → Run →
  Arguments). Local addresses are allowed; iOS asks for local-network access once.
- **Inspect the page:** Debug builds are inspectable in Safari → Develop → the phone.
- **Simulator** (no Bluetooth there; everything else works):

  ```sh
  xcodebuild -project OpenPack.xcodeproj -target OpenPack -configuration Debug -sdk iphonesimulator \
    ARCHS=arm64 SYMROOT=.build/sim CODE_SIGNING_ALLOWED=NO build
  xcrun simctl install <sim> .build/sim/Debug-iphonesimulator/OpenPack.app
  xcrun simctl launch --console-pty <sim> dev.openpack.local.ios -OPBaseURL http://localhost:3000
  ```

  `-OPProbe share|signin|link|account` opens one of the app's sheets from the page; with
  `-OPEphemeralSignIn YES` the sign-in skips the system prompt, so `account` runs a whole
  Google sign-in through the game's button (against a stand-in Google on a development server).

## Checks

- `Tests/check.sh`: the bridge's conventions (UUIDs, properties, maker data, RFC 7636 PKCE,
  file names).
- `node bin/e2e-app.mjs` (repo root, in `bun run e2e`): the page's side, in Safari's engine
  with the app simulated: chooser filters, cancel, pairing, ERG commands and answers, heart
  rate, drops and reconnection, saved devices after a reload, riding on the trainer, screen
  on, .FIT to the share sheet, sign-in through the app.
- **On a phone, with real radios:** run `Tests/peripheral.sh 180` on a Mac near the phone, then
  launch a Debug build with the self-test and read its log:

  ```sh
  xcrun devicectl device process launch --console --terminate-existing --device <UDID> \
    dev.openpack.local.ios.personal -OPSelfTest YES
  ```

  It scans, connects to "OpenPack Test", takes heart-rate notifications, reads the trainer's
  features, sends a control command and receives its answer, lets go, and ends with PASS or FAIL.
