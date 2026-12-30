import { expect, test } from "bun:test";
import { Room } from "./room";
import type { MapData } from "@shared/mapFormat";
import { APPEARANCE_PRESETS } from "@shared/appearance";
import { BIKE_APPEARANCE_PRESETS } from "@shared/bikeAppearance";

test("join/roster and cosmetic updates retain distinct appearances without changing physics", () => {
  const room = new Room({ length: 400, controlPoints: [{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }, { x: 100, y: 0, z: 100 }, { x: 0, y: 0, z: 100 }], meta: { weather: "sunny" } } as MapData);
  const messages: Record<string, any[]> = { alice: [], bob: [] };
  const socket = (id: string) => ({ data: { id }, send: (raw: string) => messages[id].push(JSON.parse(raw)) }) as unknown as Parameters<Room["add"]>[0];
  const alice = room.add(socket("alice"), "Alice", APPEARANCE_PRESETS[1].colors);
  const bob = room.add(socket("bob"), "Bob", APPEARANCE_PRESETS[4].colors);
  // The roster also holds pack riders; look up the humans by id.
  expect(room.rosterFor("bob").find(r => r.id === "alice")!.appearance).toEqual(APPEARANCE_PRESETS[1].colors);
  expect(messages.alice.find((msg) => msg.t === "join" && msg.rider.id === "bob").rider.appearance).toEqual(APPEARANCE_PRESETS[4].colors);
  const physics = { s: alice.s, v: alice.v, power: alice.power };
  room.handle(alice, { t: "appearance", appearance: { ...alice.appearance, jersey: "#00ABCD", helmet: "bad" } });
  expect(alice.appearance.jersey).toBe("#00abcd");
  expect(alice.appearance.helmet).toBe(APPEARANCE_PRESETS[1].colors.helmet);
  expect(messages.bob.at(-1)).toEqual({ t: "appearance", id: "alice", appearance: alice.appearance });
  expect(bob.appearance).toEqual(APPEARANCE_PRESETS[4].colors);
  expect({ s: alice.s, v: alice.v, power: alice.power }).toEqual(physics);
  const count = messages.bob.length;
  room.handle(alice, { t: "appearance", appearance: { ...alice.appearance } });
  expect(messages.bob.length).toBe(count);
});

test("bike paint replicates sparsely, preserves kit/stats and reaches late joiners",()=>{
  const room=new Room({length:400,controlPoints:[{x:0,y:0,z:0},{x:100,y:0,z:0},{x:100,y:0,z:100},{x:0,y:0,z:100}],meta:{weather:"sunny"}} as MapData);
  const messages:any[]=[];
  const socket=(id:string)=>({data:{id},send:(s:string)=>messages.push(JSON.parse(s))}) as unknown as Parameters<Room["add"]>[0];
  const a=room.add(socket("a"),"A",APPEARANCE_PRESETS[2].colors,BIKE_APPEARANCE_PRESETS[4].style);
  const physics={s:a.s,v:a.v,power:a.power},kit={...a.appearance};
  room.handle(a,{t:"bikeAppearance",bikeAppearance:BIKE_APPEARANCE_PRESETS[3].style});
  expect(messages.at(-1)).toEqual({t:"bikeAppearance",id:"a",bikeAppearance:BIKE_APPEARANCE_PRESETS[3].style});
  const count=messages.length;room.handle(a,{t:"bikeAppearance",bikeAppearance:BIKE_APPEARANCE_PRESETS[3].style});expect(messages.length).toBe(count);
  room.add(socket("b"),"B");expect(room.rosterFor("b").find(r=>r.id==="a")!.bikeAppearance).toEqual(BIKE_APPEARANCE_PRESETS[3].style);
  expect(a.appearance).toEqual(kit);expect({s:a.s,v:a.v,power:a.power}).toEqual(physics);
});

test("a guest rides a private room alone: not where another person rides, unless back on a seat of theirs", () => {
  const room = new Room({ length: 400, controlPoints: [{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }, { x: 100, y: 0, z: 100 }, { x: 0, y: 0, z: 100 }], meta: { weather: "sunny" } } as MapData);
  room.privateRoom = true;
  const socket = (id: string) => ({ data: { id }, send() {} }) as unknown as Parameters<Room["add"]>[0];
  expect(room.guestMayJoin()).toBe(true);
  const di = room.add(socket("di"), "Di", undefined, undefined, undefined, undefined, undefined, undefined, undefined, "seat-of-di-0123456789");
  expect(room.guestMayJoin()).toBe(false);
  expect(room.guestMayJoin("seat-of-ed-0123456789")).toBe(false);
  room.add(socket("ana"), "Ana");
  room.remove(di.id);
  expect(room.guestMayJoin("seat-of-di-0123456789")).toBe(true);
});
