// Power history graph — shows last 30 seconds of power output.

import { useRef, useEffect } from "react";
import { useGame } from "../store";

const HISTORY_SEC = 30;
const UPDATE_HZ = 10;
const MAX_POINTS = HISTORY_SEC * UPDATE_HZ;

export function PowerGraph() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const historyRef = useRef<number[]>(new Array(MAX_POINTS).fill(0));
  const idxRef = useRef(0);

  const myPower = useGame((s) => s.myPower);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = 200;
    canvas.height = 60;

    const interval = setInterval(() => {
      historyRef.current[idxRef.current] = myPower;
      idxRef.current = (idxRef.current + 1) % MAX_POINTS;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      // Clear
      ctx.clearRect(0, 0, 200, 60);

      // Background
      ctx.fillStyle = "rgba(14, 17, 23, 0.5)";
      ctx.fillRect(0, 0, 200, 60);

      // Draw power zones as horizontal bands
      const maxPower = 400;
      const zones = [
        { y: 0.55, color: "rgba(149, 165, 166, 0.15)" },
        { y: 0.75, color: "rgba(52, 152, 219, 0.15)" },
        { y: 0.90, color: "rgba(46, 204, 113, 0.15)" },
        { y: 1.05, color: "rgba(241, 196, 15, 0.15)" },
        { y: 1.20, color: "rgba(230, 126, 34, 0.15)" },
      ];

      for (const zone of zones) {
        const y = 60 - (zone.y * 220 / maxPower) * 60;
        ctx.fillStyle = zone.color;
        ctx.fillRect(0, y, 200, 60 - y);
      }

      // Draw line
      ctx.beginPath();
      ctx.strokeStyle = "#f0c93a";
      ctx.lineWidth = 2;

      const history = historyRef.current;
      const currentIdx = idxRef.current;

      for (let i = 0; i < MAX_POINTS; i++) {
        const dataIdx = (currentIdx + i) % MAX_POINTS;
        const x = (i / MAX_POINTS) * 200;
        const power = history[dataIdx];
        const y = 60 - (power / maxPower) * 60;

        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }

      ctx.stroke();

      // Current power dot
      const lastIdx = (currentIdx - 1 + MAX_POINTS) % MAX_POINTS;
      const lastPower = history[lastIdx];
      const lastY = 60 - (lastPower / maxPower) * 60;
      ctx.beginPath();
      ctx.arc(199, lastY, 3, 0, Math.PI * 2);
      ctx.fillStyle = "#f0c93a";
      ctx.fill();
    }, 1000 / UPDATE_HZ);

    return () => clearInterval(interval);
  }, [myPower]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: "absolute",
        bottom: "120px",
        left: "24px",
        width: "200px",
        height: "60px",
        borderRadius: "8px",
        border: "1px solid #1f242c",
      }}
    />
  );
}
