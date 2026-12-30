import {expect,test} from "bun:test";
import {BuildingKind,RoofShape,type WorldBuilding} from "@shared/routeWorld";
import {buildingBlocksRide} from "./buildingClearance";
const building=(ring:number[]):WorldBuilding=>({ring,height:12,kind:BuildingKind.Block,roof:RoofShape.Flat,seed:1});
const ride=(x:number,z:number)=>({x,y:0,z:0,d:Math.abs(z),half:2});
test("final route clearance catches long wall crossings and balcony intrusion",()=>{
  expect(buildingBlocksRide(building([-80,-8,80,-8,80,8,-80,8]),ride)).toBe(true);
  expect(buildingBlocksRide(building([-10,3,10,3,10,15,-10,15]),ride)).toBe(true);
  expect(buildingBlocksRide(building([-10,5,10,5,10,15,-10,15]),ride)).toBe(false);
});
