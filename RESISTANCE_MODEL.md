# Ride feel: grade, wind, gears and coasting

## Verified hardware path

The user's D500 was tested directly on 2026-09-25, firmware **0.104**.
It advertises FTMS target flags **0xA00C**: target power, resistance level,
indoor-bike simulation and spin-down. Its power range is **0–1500 W**, step **1 W**.

- Request control (`00`) and Start (`07`) both returned success.
- **60 → 120 → 60 W** target commands all returned `80 05 01`; machine-status
  notifications echoed the requested targets. The user confirmed feeling the load change.
- Simulation commands for flat road, **1% grade**, and **1 m/s headwind** all returned
  `80 11 01`; machine-status notifications echoed the complete simulation parameters.
- Zero target power returned success and released the load.
- Pause (`08 02`) returned **Not Supported**. The app therefore prefers acknowledged
  zero target power when an ERG-capable device supports a zero target.

These are control-channel/load-response checks, not an accuracy calibration against
an independent torque meter. Local raw captures are gitignored (`performance/trainer-raw*.jsonl`).

## App behavior

**Automatic** is the initial ride-feel preference. Pairing reads sensors; entering a
ride activates the chosen trainer. With cadence and ERG support, Auto shifts virtual
gears automatically; controllers are optional. Otherwise it uses simulation when
available, or fixed ERG as the final fallback. An explicit **Off** preference
is respected. End-of-ride and keyboard input release trainer load.

Explicit modes also work in setup: a dedicated 500 ms I/O clock updates the trainer
without relying on the WebGL render loop. **Start resistance now** supports a warm-up.
Unchanged targets are re-acknowledged every two seconds so a lost control session
does not remain hidden behind a previously successful command.
The UI distinguishes ready, negotiating, active, stale/coasting and error states,
shows the last acknowledged target, and provides **Release trainer load**.

The selected power source and selected resistance device remain independent.
Measured power drives game physics. No load command is sent merely because a power
source is discovered. Saved device grants restore connections, not a fabricated
active control session.

## Shared force model

`src/shared/ridePhysics.ts` supplies the force and mean-wind functions used by local
prediction, the authoritative server, and the smart-gear load model. Units are SI.

For grade ratio `g` (0.05 means 5%), combined mass `m`, road speed `v`, headwind `w`
(negative for tailwind), air density `rho`, and effective frontal area `CdA`:

```
theta = atan(g)
gravity = m * 9.80665 * sin(theta)
rolling = m * 9.80665 * cos(theta) * Crr
airSpeed = v + w
aero = 0.5 * rho * CdA * airSpeed * abs(airSpeed)
roadForce = gravity + rolling + aero
crankPower = roadForce * v / drivetrainEfficiency
```

Defaults: `rho = 1.225 kg/m³`, `Crr = 0.004` (good road tyres on tarmac: Zwift's pavement value,
FortiusANT's and FE-C's default; it was 0.005, a quarter too much), drivetrain efficiency `0.97`.
**The surface sets Crr** where a real-world route knows it (each control point carries its mapped
street): unpaved ways and tracks are gravel, 0.012; paths and pedestrian streets paving, 0.0055
(Zwift Insider's measured values for road wheels). The room samples it along the route like the
grade (`routeRollings`), the Go room gets it in its environment, the ride's prediction, the trainer
(Follow route sends it as the simulation's rolling resistance; smart gears load it) and the HUD
(a "gravel" chip) read the same samples.
Mass is the rider's weight and the 8 kg bike. **CdA is the rider's own**, from their weight: the
frontal area of a seated cyclist on the hoods, the body's from its mass (Heil 2001: ∝ mass^0.762 at
fixed seat-tube and trunk angles) plus the bike's 0.12 m² (Heil 2002), scaled so a 75 kg rider has
the bike's 0.32 m²: 50 kg ≈ 0.26, 60 ≈ 0.29, 95 ≈ 0.37, 110 ≈ 0.40. Zwift too sizes the frontal area
from the rider (from height and weight; we have no height, so a typical one). A heavier rider pushes
more air, so on the flat watts per drag area count, not raw watts: speed comes out where Zwift's
does (225 W, 75 kg: about 35.8 km/h there; 35.4 here). Keyboard riders are the 75 kg rider. Drafting
reduces the positive aerodynamic load. Strong tailwind can make aerodynamic force assist motion.
The game still limits forward speed to its existing maximum.

Weather's mean wind vector is projected onto the road's horizontal tangent, so the
same wind becomes a headwind or tailwind as the road turns. This is a longitudinal
wind model, not a crosswind/yaw CFD model. Visual gust animation is not applied as
rapid hardware-load oscillation.

## Gearing and freehub behavior

**Automatic shifts like a rider going into a climb, not halfway up it.** It keeps the rider's
effort (their power over the last ~6 s) through a change of road: when the grade changes by more
than 1.2 %, it goes at once to the gear that loads that effort at **85 rpm** on the new grade, as
many gears as it takes, and the trainer target steps with the shift (an automatic shift is felt at
once, like a manual one; a 50 W ramp used to leave a climb's load on the legs for seconds after
shifting down into it). Cadence outside **74–98 rpm** then trims it, a gear at a time after 1.5 s,
two or three towards the effort's gear when far off (under 60 or over 110 rpm). Repeated
notifications, stale power/cadence and stopped pedalling cannot drive shifts; gentle unloaded
pedalling below 35 rpm leaves the gear alone. Gear and hardware limits still apply.

A new Auto session starts, from rest, in the gear for an easy effort (150 W) on the road it is on,
or a ratio near 85 rpm at the current road speed when already moving. Manual +/− and absolute gear
commands take priority for **10 seconds**. Explicit **Smart gears** keeps shifting fully manual.
Auto selection never changes measured watts or commands a speed boost. Over a crest it goes at once
to the effort's gear on the descent, engaged at the crest's speed (left in the climb's gear the
pedals went dead, spun past 110 rpm, and two gears landed at once with a hit), when that gear carries
at least half the effort; on a descent too steep for any gear to carry it, the wheel decides.

Twenty-four virtual ratios, Standard being **Zwift's own**: 0.75, 0.87, 0.99, 1.11, 1.23, 1.38, 1.53,
1.68, 1.86, 2.04, 2.22, 2.40, 2.61, 2.82, 3.03, 3.24, 3.49, 3.74, 3.99, 4.24, 4.54, 4.84, 5.14, 5.49 (the
ratios its trainer protocol sends: qdomyos-zwift's `gearsZwiftRatio`, Makinolo's protocol notes), so a
rider who knows virtual shifting finds the same gears; close 1.0–3.9 (about 6 % a gear) and wide
0.65–6.0 (about 10 %) are evenly stepped. A **2.105 m** virtual wheel rollout. The easiest gear lets
an average rider (85 kg with the bike, 200 W) turn a 10 % climb at a normal cadence.

**The flywheel turns the gears.** Smart gears learn the rider's real gear on the trainer from its
wheel speed against their cadence, while they pedal steadily (the ratio steady within 4 % over 10 s);
from then on the trainer's flywheel speed, scaled by virtual over real ratio, gives the virtual
speed (as FortiusANT's virtual gearbox does, and as Zwift "detects your physical gearing in the
first few seconds of pedaling"): smooth and quick, with no gaps between crank events. A trainer whose
speed doesn't follow the legs (one that makes it from power) never steadies, and cadence goes on
turning the gears. The load is then an ERG target recomputed from the gear, that speed and the road,
which is how Biketerra simulates virtual shifting on trainers without native support ("using ERG
mode… recalculates that target continuously from the gear you have chosen, your cadence and the
gradient"); the rider's real weight is in it, which a simulation-mode grade can't carry (FTMS has no
rider weight: the trainer uses its own).

**Auto gears ride the cadence the rider sets** (Setup → Resistance: 70–100 rpm, 85 by default), as
SRAM's Auto Shift works to an adjustable "pedal speed setpoint"; the band they leave alone runs from
11 under to 13 over it.

The load at the pedals is the road's force through the gear at any cadence: a slow, heavy cadence
on a climb keeps its full resistance (easing it below 35 rpm let a hard climb go slack and bite
again as the legs spun up). Only the first turns from a standstill (under 20 rpm) build into it. A
cadence reading under 15 rpm within 1.2 s of real pedalling is taken as the last real cadence
(a gap between crank events, common at a slow cadence), not a stop that releases the load.

The cadence needed to engage the drivetrain at a given road speed is:

```
requiredRPM = roadSpeed * 60 / (gearRatio * wheelRollout)
```

When the road wheel outruns the cadence/ratio, the freehub overruns and the trainer target falls
to zero. The ride's speed and the crank's cadence are independent signals, a few per cent apart in
steady riding, and gating on their crossover made load → watts → speed → unload: so the legs may
trail the wheel by **15 %** before the freehub lets go, over **4 rpm**, and a climb (2 % and more)
stays engaged. A run-out onto the flat after a descent turns freely (60 km/h on the flat needs
86.5 rpm in top gear; at 70 rpm the pedals were a 540 W wall), and on a descent legs trailing the
wheel feel the road's load at their own speed, small there (down −5 % at 60 km/h in top gear: about
115 W 8 rpm under the wheel, 290 W at it, for an 83 kg rider and bike). Stopped or very low cadence also releases load.
Under the coach's wind, and while keep together's group pulls the rider forward (the room's tow above
zero), the ride's speed is not the legs' and the freehub does not read it: the load is the gear's at
the legs' own speed. (Judging the tow by the legs' share of the road fed on itself: the share is the
load just sent, so the load and 0 W took turns.) Negative
road-load power is clamped to zero: this trainer is not commanded to motor the pedals on a descent.

**There is no 50 km/h cutoff.** At 50 km/h, top gear needs about **72.1 rpm** to engage;
a middle gear (12) needs about **165 rpm**. A rider at 90 rpm can still drive the top gear
on a mild descent, while spinning freely in the middle gear. On a steep enough
descent, gravity can supply the required energy and even top gear needs no positive
trainer target. Tests exercise these distinct cases.

The 15 % slack, the 4 rpm blend, the standstill build-up and command ramps are control-system choices,
not claimed laboratory measurements of a particular freehub. A zero command means
minimum controllable load; hardware bearings/flywheel losses remain.

## Trainer commands

- **Smart gears:** the model produces FTMS target power, respecting the device's
  min/max/step, up to the trainer's own rated maximum (at most 1500 W): a sprint in a big gear
  loads as one (120 rpm in gear 20 on the flat is about 1200 W). FTMS trainers report it (the
  D500: 1500 W); FE-C and older Wahoo trainers don't, and get 600 W. The road is
  taken up to its steepest, **20 %**, with its wind whatever the wind toggle says (the ride's speed
  has the wind in it: without it the legs rode still air while the bike crawled into a gale). A
  change of road eases in at **1 % of grade a write**, as a simulation's grade does; the legs'
  cadence and a shift (manual or automatic) land at once (a 50 W ramp held a sprint back seconds).
  The road is taken as it is when gears begin, when the ride comes back from a pause, after a gap
  in the writes, and on a trainer that shifts by itself (its own flywheel eases it): resumed on a
  10 % climb, the load eased up from the pause's flat while the legs crawled. A held ride (paused,
  loading, the summary) takes no load, as in ERG, and Automatic doesn't shift for it (a pause's flat
  shifted a climb's gear 1 to 16 and loaded 900 W). Coasting/stale input releases immediately.
- **Automatic gears:** chooses the ratio as above and sends the same road-load model as
  Smart gears.
- **Work me out (the coach's wind):** in smart gears, the coach's target watts become a
  headwind or tailwind (within ±25 m/s) that makes the current gear at the rider's own cadence
  (its ~20 s average, 75–100 rpm) cost the target on this road; the live cadence then sets the
  load as on a road (spinning faster costs more), and auto gears keep the cadence comfortable.
- **Follow route:** FTMS simulation receives grade (climbs scaled by Hill feel, descents whole),
  signed headwind, rolling coefficient and aerodynamic coefficient. Grade is capped at ±15%; wind
  at ±20 m/s.
  Grade/wind transitions are ramped and sent at most twice per second.
- **ERG:** holds the user's target, independent of road grade/wind. Controller `+`/`−`
  adjusts that target by 5 W; smart-gear `+`/`−` changes the gear instead.
- **Hill feel** scales a simulation's climbs (Follow route), not the authoritative route, and not
  descents: those reach the trainer whole. **Virtual gears always load the real road.** The game's
  speed comes from measured power on the real road, so a load from a scaled road splits the legs
  from the ride: at half the grade a 9 % climb loaded the trainer like 4.5 % and the rider turned
  90 rpm at a crawl, and a −7.7 % descent at 60 km/h kept half its gravity off and all its air on
  (about 600 W at 94 rpm, where the road gives about 270). An easier gear eases a climb, as on a
  bike; the easiest one turns a 10 % climb at a normal cadence for an average rider. Zwift halves
  descents in simulation so riders don't spin out; here a descent at its own speed is light, as on
  the road, and pedalling faster than it carries you costs what going faster costs. The wind toggle
  is a simulation's too (Follow route). These settings do not grant extra measured watts.

The D500's live-captured simulation bytes are regression fixtures:

```
11 00 00 64 00 32 14  # 1% grade, zero wind, Crr .005, aero coefficient .20 (the D500's own capture)
11 e8 03 00 00 32 14  # flat, 1 m/s headwind, same coefficients
```

## Controller UX

Y opens a ride menu. D-pad movement uses visible element geometry and an explicit
focus highlight; holding an arrow repeats navigation. A selects, B goes back,
and horizontal arrows adjust selects, numeric inputs and sliders.
A/B and directional menu bindings are handled before riding mappings, so remapping
a riding action cannot remove menu navigation or cause a gear change when selecting a menu item.

The menu reaches resistance, controller settings, appearance, route selection and
graphics. Mappings, steering preference and navigation-repeat preference are saved.
An input-only test mode shows buttons without operating the ride or menus; Y ends
that mode. Browser-owned Bluetooth/file/colour choosers can still require a direct
user gesture because of browser permission rules.

## Physical references

- [Steve Gribble: cycling power versus speed](https://www.gribble.org/cycling/power_v_speed.html)
  — gravity, rolling resistance, apparent wind, drivetrain loss and power equations.
- [Sheldon Brown: bicycle gearing calculator](https://www.sheldonbrown.com/gear-calc.html)
  — wheel rollout, gear ratios, speed and cadence relationship.
- [Sheldon Brown: how a freewheel works](https://www.sheldonbrown.com/freewheels.html#how)
  — overrun while coasting and engagement while driving the wheel.
- [Zwift Insider: Crr by surface](https://zwiftinsider.com/crr/) — pavement 0.004, brick 0.0055,
  cobbles 0.0065, gravel 0.012, dirt 0.016 (road wheels).
- [Zwift Insider: height and speed](https://zwiftinsider.com/speed-tests-height/) and
  [Zwift speeds](https://zwiftinsider.com/zwift-speeds/) — frontal area from weight and height; 225 W
  at 75 kg ≈ 35.8 km/h.
- Heil 2001 (PMID 11560092) and Heil 2002 (PMID 12355191) — cyclist frontal area from body mass, and
  the bicycle's ~0.12 m².
- [Makinolo: the Zwift trainer protocol](https://www.makinolo.com/blog/2024/10/20/zwift-trainer-protocol/)
  and [qdomyos-zwift bike.cpp](https://github.com/cagnulein/qdomyos-zwift/blob/master/src/devices/bike.cpp)
  — gear ratio × 10000, rider and bike weight sent to trainers that shift natively; Zwift's 24 ratios.
- [Biketerra: virtual shifting explained](https://biketerra.com/blog/virtual-shifting-explained) —
  simulated shifting by ERG, recalculated from gear, cadence and gradient.
- [FortiusANT usbTrainer.py](https://github.com/WouterJD/FortiusANT/blob/master/pythoncode/usbTrainer.py)
  — the virtual gearbox: virtual speed = trainer wheel speed × reduction, then the road's power.
- [GoldenCheetah BicycleSim.cpp](https://github.com/GoldenCheetah/GoldenCheetah/blob/master/src/Train/BicycleSim.cpp)
  — speed by kinetic energy, wheels' inertia as equivalent mass.
- [Zwift Insider: trainer difficulty](https://zwiftinsider.com/trainer-difficulty/) and
  [on descents](https://zwiftinsider.com/trainer-difficulty-on-descents/) — difficulty scales the grade
  (default 50 %); descents reach the trainer at half.
- [SRAM Eagle Powertrain](https://www.sram.com/en/sram/mountain/collections/eagle-powertrain) — Auto
  Shift to a pedal-speed setpoint.
