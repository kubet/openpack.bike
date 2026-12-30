// Web-Bluetooth controls. Single button per supported sensor kind. Live-updates
// the store with incoming readings + connection status.
//
// Usage: included once in the HUD. The store fields it manages:
//   • myHr, myHrTs   — latest HR + timestamp
//   • bleSensors     — list of currently-connected sensor descriptors
//   • bleStatus      — "idle" | "scanning" | "connecting" | "error"
//   • bleError       — most recent error message
//
// Subscriptions are set up once on mount. The BLE manager is a module-level
// singleton, so re-mounting this component is safe — it just attaches another
// subscriber.

import { useEffect, useState } from "react";
import { useGame } from "../store";
import { bleManager } from "../ble/manager";

export function BleControls() {
  const myHr = useGame((s) => s.myHr);
  const myHrTs = useGame((s) => s.myHrTs);
  const sensors = useGame((s) => s.bleSensors);
  const status = useGame((s) => s.bleStatus);
  const error = useGame((s) => s.bleError);
  const [now, setNow] = useState(performance.now());
  const [lastRaw, setLastRaw] = useState<string>("");

  // Tick every second so "Xs ago" updates.
  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const unsubscribe = bleManager.subscribe((e) => {
      switch (e.t) {
        case "scanning":
          useGame.setState({ bleStatus: "scanning", bleError: null });
          break;
        case "connecting":
          useGame.setState({ bleStatus: "connecting" });
          break;
        case "connected": {
          useGame.setState((s) => ({
            bleStatus: "idle",
            bleError: null,
            bleSensors: [
              ...s.bleSensors.filter((x) => x.id !== e.sensor.id),
              { id: e.sensor.id, name: e.sensor.name, kind: e.sensor.kind },
            ],
          }));
          break;
        }
        case "disconnected": {
          useGame.setState((s) => ({
            bleSensors: s.bleSensors.filter((x) => x.id !== e.id),
            myHr: e.kind === "hr" ? 0 : s.myHr,
          }));
          break;
        }
        case "data": {
          if (e.reading.kind === "hr") {
            useGame.setState({
              myHr: Math.round(e.reading.value),
              myHrTs: e.reading.ts,
            });
          }
          break;
        }
        case "raw": {
          // Verbose by design — gives you proof the sensor is talking and the
          // raw byte stream for any custom decoding.
          const hex = Array.from(e.bytes)
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(" ");
          console.log(`[ble:${e.kind}] ${hex}`);
          setLastRaw(hex);
          break;
        }
        case "error":
          useGame.setState({ bleStatus: "error", bleError: e.message });
          break;
      }
    });
    return unsubscribe;
  }, []);

  const hr = sensors.find((s) => s.kind === "hr");

  async function onConnectHR() {
    try {
      await bleManager.requestAndConnect("hr");
    } catch (err) {
      // User-cancel is silent; real errors surface via subscriber's "error".
      if ((err as Error).name !== "NotFoundError") {
        console.warn("[ble] connect failed:", err);
      }
    }
  }

  async function onDisconnectHR() {
    if (hr) await bleManager.disconnect(hr.id);
  }

  const supported = bleManager.isSupported();
  const ageMs = myHrTs > 0 ? now - myHrTs : Infinity;
  const stale = ageMs > 4000; // no fresh reading in 4s
  const noDataYet = hr && myHrTs === 0;

  return (
    <div className="hud-ble">
      <div className="ble-row">
        <span className="ble-label">HR</span>
        {hr ? (
          <>
            <span
              className="ble-value"
              style={{ color: stale ? "var(--muted)" : hrColor(myHr) }}
            >
              {myHr || "--"}
              <small> bpm</small>
            </span>
            <button className="ble-btn ble-btn-off" onClick={onDisconnectHR} title={hr.name}>
              ⏏
            </button>
          </>
        ) : (
          <button
            className="ble-btn"
            onClick={onConnectHR}
            disabled={!supported || status === "scanning" || status === "connecting"}
            title={
              supported
                ? "Pair a Bluetooth heart-rate monitor"
                : "Web Bluetooth requires Chrome / Edge / Opera / Brave"
            }
          >
            {status === "scanning"
              ? "Scanning…"
              : status === "connecting"
              ? "Connecting…"
              : "+ HR"}
          </button>
        )}
      </div>

      {hr && (
        <div className="ble-meta">
          <div className="ble-device" title={hr.id}>{hr.name}</div>
          {noDataYet && (
            <div className="ble-hint">
              connected — no signal yet.<br />
              <strong>Garmin:</strong> enable “Broadcast HR” or start an activity.<br />
              <strong>Apple Watch:</strong> can't broadcast over BLE — use a chest strap.
            </div>
          )}
          {!noDataYet && (
            <div className="ble-stat">
              {stale
                ? `signal lost (${Math.round(ageMs / 1000)}s ago)`
                : `live · ${Math.round(ageMs)}ms`}
            </div>
          )}
          {lastRaw && (
            <div className="ble-raw" title="Last raw BLE notification (hex)">
              raw: {lastRaw}
            </div>
          )}
        </div>
      )}

      {error && <div className="ble-error">{error}</div>}
    </div>
  );
}

// Heart-rate zone colour — Z1 grey → Z5 red.
// Uses a default 190 BPM "max" which is fine for the visual cue without
// having to ask the user for their age.
function hrColor(bpm: number): string {
  if (bpm < 60) return "#888";
  const pct = bpm / 190;
  if (pct < 0.6) return "#a0a0a8";        // Z1 - grey
  if (pct < 0.7) return "#4dd06b";        // Z2 - green
  if (pct < 0.8) return "#9bd34a";        // Z3 - light green/yellow
  if (pct < 0.9) return "#f0c93a";        // Z4 - yellow
  if (pct < 1.0) return "#f08a3a";        // Z4/5 - orange
  return "#ff5a4a";                       // Z5+ - red
}
