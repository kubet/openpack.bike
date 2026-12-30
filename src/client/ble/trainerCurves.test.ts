import {expect,test} from "bun:test";
import {TRAINER_CURVES} from "./trainerCurves";

const at30=(id:string)=>TRAINER_CURVES.find(t=>t.id===id)!.watts(30/3.6);
test("each curve gives its published watts at 30 km/h (units converted, pre-refactor coefficients)",()=>{
  const expected:Record<string,number>={"kinetic-fluid":222,"kinetic-cyclone":251,"saris-fluid2":237,"saris-jetfluid-pro":241,"saris-magneto-pro":178,"elite-fluid":360,"elite-power-mag":247,"elite-turbo-muin":452,"elite-crono-fluid":157,
    "elite-arion-mag-0":209,"elite-arion-mag-1":264,"elite-arion-mag-2":387,"tacx-blue-twist":149,"tacx-blue-motion":194,"minoura-v270":109,"blackburn-tech-fluid":164,"lemond-revolution":157,"oneup-usa":304};
  expect(Object.keys(expected).sort()).toEqual(TRAINER_CURVES.map(t=>t.id).sort());
  for(const [id,w] of Object.entries(expected))expect(Math.abs(at30(id)-w)).toBeLessThan(1.5);
});
test("curves rise with speed across a ride's range and hold past the fitted range",()=>{
  for(const t of TRAINER_CURVES){
    for(let kmh=20;kmh<60;kmh+=5)expect(t.watts((kmh+5)/3.6)).toBeGreaterThan(t.watts(kmh/3.6));
    expect(t.watts(80/3.6)).toBe(t.watts(60/3.6));
  }
});
