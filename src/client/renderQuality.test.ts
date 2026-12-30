import {expect,test} from "bun:test";
import {resolutionDecision,resolutionState,resolutionStep} from "./renderQuality";
test("resolution fallback reacts to sustained GPU pressure without chasing CPU stalls",()=>{
  expect(resolutionStep(1.5,16.67,3)).toBe(1.5);
  expect(resolutionStep(1.5,18.5,4)).toBe(1.375);
  // Heavier overload: a bigger step, never more than a quarter at once.
  expect(resolutionStep(1.5,23,4)).toBe(1.25);
  expect(resolutionStep(1.5,40,6)).toBe(1.25);
  expect(resolutionStep(1.125,40,6)).toBe(1);
  expect(resolutionStep(1.5,30,24)).toBe(1.5);
  expect(resolutionStep(1,25,4)).toBe(1);
});

test("Auto steps back up after calm, and each failed try waits twice as long", () => {
  const state = resolutionState(), windows = (scale: number, median: number, seconds: number) => { for (let t = 0; t < seconds; t += 1.5) { const next = resolutionDecision(state, scale, 1.5, median, 3, 1.5); if (next !== scale) return next; } return scale; };
  // Overloaded: down a step. Calm (vsync, 16.7 ms): back up an eighth after 20 s, not before.
  expect(resolutionDecision(state, 1.5, 1.5, 23, 4, 1.5)).toBe(1.25);
  expect(windows(1.25, 16.7, 18)).toBe(1.25);
  expect(windows(1.25, 16.7, 3)).toBe(1.375);
  // The try overloads at once: undone, and the next waits 40 s.
  expect(resolutionDecision(state, 1.375, 1.5, 19, 4, 1.5)).toBe(1.25);
  expect(windows(1.25, 16.7, 39)).toBe(1.25);
  expect(windows(1.25, 16.7, 3)).toBe(1.375);
  // It holds past its trial: the wait is 20 s again, up to the maximum and no further.
  expect(windows(1.375, 16.7, 7.5)).toBe(1.375);
  expect(windows(1.375, 16.7, 15)).toBe(1.5);
  expect(windows(1.5, 16.7, 60)).toBe(1.5);
  // A hitch-free median with spikes in the window never counts as overload (the window's median).
  expect(resolutionDecision(resolutionState(), 1.5, 1.5, 16.7, 3, 1.5)).toBe(1.5);
});

test("Auto picks Light on weak GPUs, little memory or phones, and names why", async () => {
  const { weakReason, gpuName, frameCap } = await import("./renderQuality");
  const pc = (renderer: string, memoryGb = 8, cores = 8) => weakReason({ renderer, memoryGb, cores, coarse: false });
  expect(pc("ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("Intel UHD Graphics 620");
  expect(pc("ANGLE (Intel, Intel(R) HD Graphics 520 Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("Intel HD Graphics 520");
  expect(pc("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)")).not.toBeNull();
  expect(pc("Mali-G52 MC2")).toBe("Mali-G52 MC2");
  expect(pc("Adreno (TM) 610")).not.toBeNull();
  // Capable parts keep the full look.
  expect(pc("ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)")).toBeNull();
  expect(pc("ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBeNull();
  expect(pc("ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBeNull();
  expect(pc("Adreno (TM) 740")).toBeNull();
  expect(pc("Apple GPU")).toBeNull();
  // Memory and cores, when the browser says; phones.
  expect(pc("Apple GPU", 4)).toBe("4 GB of memory");
  expect(pc("Apple GPU", 8, 2)).toBe("2 processor cores");
  expect(weakReason({ renderer: "Apple GPU", coarse: true })).toBe("a phone or tablet");
  expect(weakReason({ renderer: "", coarse: false })).toBeNull();
  expect(gpuName("ANGLE (NVIDIA, NVIDIA GeForce GTX 1050 Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("NVIDIA GeForce GTX 1050");
  // Light always holds 30; Auto on a weak device or a low battery; Sharp never.
  expect(frameCap("fast", false, false)).toBe(30);
  expect(frameCap("auto", true, false)).toBe(30);
  expect(frameCap("auto", false, true)).toBe(30);
  expect(frameCap("auto", false, false)).toBeNull();
  expect(frameCap("sharp", true, true)).toBeNull();
});
