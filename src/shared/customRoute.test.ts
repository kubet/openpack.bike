import {expect,test} from "bun:test";
import {buildCustomRoute,DEFAULT_CUSTOM_ROUTE} from "./customRoute";
import {createRouteCurve} from "./routeCurve";
test("custom routes are deterministic, distance-scaled, closed and grade-bounded",()=>{
  const a=buildCustomRoute({...DEFAULT_CUSTOM_ROUTE,distanceKm:12}),b=buildCustomRoute({...DEFAULT_CUSTOM_ROUTE,distanceKm:12});
  expect(a).toEqual(b);expect(a.length).toBeCloseTo(12000,0);expect(a.closed).toBe(true);
  const curve=createRouteCurve(a.controlPoints,true);expect(curve.getPointAt(0).distanceTo(curve.getPointAt(1))).toBeLessThan(.001);
  for(let i=0;i<500;i++){const t=curve.getTangentAt(i/500);expect(Math.abs(t.y/Math.hypot(t.x,t.z))).toBeLessThan(.18);}
  expect(buildCustomRoute({...DEFAULT_CUSTOM_ROUTE,hilliness:0}).controlPoints.every(p=>p.y===a.controlPoints[0].y)).toBe(false);
  const flat=buildCustomRoute({...DEFAULT_CUSTOM_ROUTE,hilliness:0});expect(new Set(flat.controlPoints.map(p=>p.y)).size).toBe(1);
});
test("invalid generator options are rejected at the server boundary",()=>{
  expect(()=>buildCustomRoute({...DEFAULT_CUSTOM_ROUTE,distanceKm:Infinity})).toThrow();
  expect(()=>buildCustomRoute({...DEFAULT_CUSTOM_ROUTE,world:"__proto__"})).toThrow();
  expect(()=>buildCustomRoute({...DEFAULT_CUSTOM_ROUTE,distanceKm:300})).toThrow();
});
