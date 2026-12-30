# OpenPack controller module

`src/client/ble/controllerModule.ts` selects locally implemented transports.
`click2Controller.ts` owns Click 2 activation, subscriptions, keepalive, packet
validation and cleanup. There is no dependency on an external controller app.

## Click 2 wire behavior

- Service: `0000fc82-0000-1000-8000-00805f9b34fb`.
- Notify/write/response: `00000002`, `00000003`, `00000004` with the suffix
  `-19ca-4651-86e5-fa29dcdd09d1`.
- Activation writes: `52 69 64 65 4f 6e 02 03`, `00 08 00`, `00 08 10`, 100 ms apart.
- Keepalive: `00 08 10` every five seconds while connected.
- Prefer write-without-response when the characteristic advertises it.
- Button state: type `23`, protobuf field 1 containing an active-low uint32 bitmap.
  Plus is bit 12; minus is bit 8; arrows and A/B/Y/Z occupy bits 0–7.
- Both radios may report the same physical press. Suppress cross-device duplicates
  within 75 ms; preserve release/repress transitions from the same device.
- A startup acknowledgement alone is insufficient. Pairing requires a valid button-state packet.
- Vendor packets beginning `FF 05 00 FA 05`, `FF 05 00 EA 05`, and `FF 03` are
  recorded as diagnostics. They do not, by themselves, establish a stopped or
  unauthorized session. Treating them as fatal was a bug confirmed by live capture.
- Subscribe to optional `00000100`/`00000101`/`00000102` notification channels when
  available, matching the verified physical capture. No extra initialization writes
  or vendor-authorization responses are sent on those channels.
- Device-info response field 10 identifies the arrow pod (`0x0B`) or letter pod
  (`0x0A`), so the UI can distinguish devices that share the same advertised name.
- Allow up to 45 seconds for the first actual button-state packet. Missing input
  is reported as missing input, not diagnosed as an authorization failure.

Independent public wire references, consulted as protocol facts rather than copied
application implementations:

- https://github.com/prioneto/ClickShift (MIT): activation/keepalive and recorded packet fixtures.
- https://github.com/cmdl-dev/Zwift-Click-V2-Universal-PC-Controller (MIT): matching activation sequence.

OpenPack's driver and integration are original TypeScript. Existing cryptographic
primitives and protocol-specification notices retain their respective attribution.

## Verification

Unit tests cover recorded plus/minus/letter packets, the complete startup exchange,
write mode, recurring keepalive, cleanup, missing button data, nonfatal vendor
statuses, pod identification and duplicate relays. Browser tests use simulated
peripherals, including the vendor-status prefixes that exposed the bug.

### Physical capture — 2026-09-25

Directly connected to the user's arrow/minus pod (product `0x0B`), firmware `1.2.0`,
hardware `B.0`. The capture kept the GATT session open after vendor-status messages
and used the normal activation/keepalive sequence above.

- **308 valid button-state packets**, including **104 pressed-state packets**.
- All four arrows and minus were observed.
- All 104 pressed-state packets arrived after the vendor statuses previously treated as fatal.
- **65 pressed-state packets arrived more than 60 seconds after activation**.
- Last valid button state: **123.938 seconds after activation**.
- Capture finished and disconnected cleanly after 150 seconds of active observation.

The production decoder replay verified these findings for this hardware and
firmware session, not all Click 2 firmware. Raw captures stay local.
