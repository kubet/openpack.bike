import {afterEach,expect,test} from "bun:test";
import {createECDH,hkdfSync} from "node:crypto";
import {execFileSync} from "node:child_process";
import {decodeControllerPacket,protobufFields} from "./zwiftProtocol";
import {ZapCipher,createZapHandshake} from "./zwiftCrypto";
import {OpenBikeState,OBC_ACTIONS,openBikeAppInfo} from "./openBikeControl";
import {controllerPacket,controllerHeartbeat,controllerInput,controllerDisconnected,onControllerAction,onControllerButton,fixedMenuBinding,heldControllerActions,useControllers,DEFAULT_MAPPING} from "./controllers";
import {gamepadPacket} from "./gamepad";
import {virtualGearPower} from "./virtualGears";
const bytes=(...v:number[])=>Uint8Array.from(v);
afterEach(()=>useControllers.setState({entries:{},mapping:{...DEFAULT_MAPPING},lastAction:"",testing:false,steering:true,repeatNavigation:true}));
test("documented Click and Play wire fixtures preserve active-low buttons and analog magnitude",()=>{
  expect(decodeControllerPacket(bytes(0x37,8,1,16,1))?.buttons).toEqual([]);
  expect(decodeControllerPacket(bytes(0x37,8,0,16,1))?.buttons).toEqual(["plus"]);
  expect(decodeControllerPacket(bytes(0x37,8,1,16,0))?.buttons).toEqual(["minus"]);
  const play=decodeControllerPacket(bytes(7,8,0,16,1,24,1,32,0,40,1,48,1,56,1,64,0xbe,1,72,0xc8,1))!;
  expect(play.buttons).toEqual(["a"]);expect(play.steer).toBe(.95);expect(play.brake).toBe(0);
  expect(decodeControllerPacket(bytes(7,8,0,48,0,64,199,1))).toMatchObject({buttons:["shift-up"],steer:0,brake:1});
  expect(decodeControllerPacket(bytes(7,8,1,56,0,64,200,1))).toMatchObject({buttons:["menu"],steer:0,brake:1});
  const left=decodeControllerPacket(bytes(7,8,1,16,0,64,0x6b))!;expect(left.buttons).toEqual(["up"]);expect(left.steer).toBe(-.54);
  expect(decodeControllerPacket(bytes(0x23,8,0xfe,0xff,0xff,0xff,0x0f))?.buttons).toEqual(["left"]);
  expect(()=>protobufFields(bytes(8,0xff,0xff,0xff,0xff,0xff,1))).toThrow();
  expect(()=>decodeControllerPacket(bytes(0x37,8))).toThrow();expect(()=>protobufFields(bytes(18,50,0))).toThrow();
});
test("OpenBikeControl preserves delta state, releases only changed buttons, and maps brake percent/flat gear correctly",()=>{
  const state=new OpenBikeState();
  expect(state.update(bytes(1,24,1))?.buttons).toEqual(["obc-24"]);
  const both=state.update(bytes(1,1,1,26,51))!;expect(both.buttons).toContain("obc-24");expect(both.values?.["obc-26"]).toBe(.5);
  expect(state.update(bytes(1,1,0))?.buttons).not.toContain("obc-1");
  expect(state.update(bytes(1,3,2))?.gear).toBe(1);expect(state.update(bytes(1,3,255))?.gear).toBe(24);expect(state.update(bytes(1,3,1))?.gear).toBeUndefined();
  for(const value of [101,201,255])expect(state.update(bytes(1,26,value))?.values?.["obc-26"]).toBe(1);
  expect(()=>state.update(bytes(1,24))).toThrow();expect(state.update(bytes(99))).toBeNull();
  const info=openBikeAppInfo();expect(info[0]).toBe(4);expect(info[1]).toBe(1);expect(new TextDecoder().decode(info.slice(3,11))).toBe("openpack");
  expect([...info.slice(18)]).toEqual([...Object.keys(OBC_ACTIONS).map(Number),3]);
});
test("controller edges do not repeat, idle heartbeats preserve holds, stale/disconnected inputs release, and OBC change-only holds persist",()=>{
  const actions:string[]=[],off=onControllerAction(a=>actions.push(a));
  const packet={model:"Click" as const,buttons:["plus","left"],steer:0,brake:0};
  controllerPacket("a",packet,100);controllerPacket("a",packet,200);expect(actions).toEqual(["shift-up","steer-left"]);
  expect(controllerInput(200).steer).toBe(-1);controllerHeartbeat("a",2500);expect(controllerInput(4000).steer).toBe(-1);expect(controllerInput(5101).steer).toBe(0);
  controllerDisconnected("a");
  const state=new OpenBikeState();controllerPacket("b",state.update(bytes(1,24,1,26,51))!,100,Infinity);
  expect(controllerInput(100000)).toEqual({steer:-1,brake:.5});controllerPacket("b",state.update(bytes(1,24,0))!,100001,Infinity);
  expect(controllerInput(100002).steer).toBe(0);controllerDisconnected("b");expect(controllerInput(100003).brake).toBe(0);off();
});
function encrypt(key:Uint8Array,prefix:Uint8Array,counter:number,plain:Uint8Array){
  // Bun's crypto backend omits CCM. Use Node/OpenSSL as the independent oracle,
  // not the SJCL implementation under test.
  const script=`const {createCipheriv}=require('node:crypto');const [key,prefix,count,plain]=JSON.parse(process.argv[1]);const c=Buffer.alloc(4);c.writeUInt32LE(count);const p=Buffer.from(plain);const cipher=createCipheriv('aes-256-ccm',Buffer.from(key),Buffer.concat([Buffer.from(prefix),c]),{authTagLength:4});cipher.setAAD(Buffer.alloc(0),{plaintextLength:p.length});process.stdout.write(Buffer.concat([c,cipher.update(p),cipher.final(),cipher.getAuthTag()]));`;
  return execFileSync("node",["-e",script,JSON.stringify([[...key],[...prefix],counter,[...plain]])]);
}
test("AES-CCM interoperates with independent OpenSSL, rejects tampering/replays, and only commits authenticated counters",()=>{
  const key=Uint8Array.from({length:32},(_,i)=>i),prefix=bytes(1,2,3,4),plain=bytes(7,8,0,32,0),cipher=new ZapCipher(key,prefix);
  const frame=encrypt(key,prefix,40,plain);expect([...cipher.decrypt(frame)]).toEqual([...plain]);expect(()=>cipher.decrypt(frame)).toThrow("Repeated");
  const tampered=encrypt(key,prefix,1000,plain);tampered[4]^=1;expect(()=>cipher.decrypt(tampered)).toThrow();
  expect([...cipher.decrypt(encrypt(key,prefix,41,plain))]).toEqual([...plain]);expect(()=>cipher.decrypt(encrypt(key,prefix,1,plain))).toThrow("Repeated");
});
test("P-256/HKDF handshake agrees with an independent controller implementation",async()=>{
  const local=await createZapHandshake(),remote=createECDH("prime256v1");remote.generateKeys();
  const publicKey=remote.getPublicKey().subarray(1),secret=remote.computeSecret(Buffer.concat([bytes(4),local.publicKey]));
  const derived=new Uint8Array(hkdfSync("sha256",secret,Buffer.concat([publicKey,local.publicKey]),Buffer.alloc(0),36));
  const cipher=await local.finish(publicKey),frame=encrypt(derived.slice(0,32),derived.slice(32),0,bytes(0x15));
  expect([...cipher.decrypt(frame)]).toEqual([0x15]);await expect(local.finish(bytes(1))).rejects.toThrow("public key");
});
test("standard gamepad axes have a deadzone and virtual gears remain bounded under low cadence and climbs",()=>{
  const buttons=Array.from({length:16},()=>({pressed:false,touched:false,value:0}));buttons[5].pressed=true;buttons[6].value=.4;
  expect(gamepadPacket({buttons,axes:[.1]})).toMatchObject({buttons:["shift-up"],steer:0,brake:.4});
  expect(gamepadPacket({buttons,axes:[-1]}).steer).toBe(-1);
  expect(virtualGearPower(0,24,.15)).toBe(0);expect(virtualGearPower(14,24,.15)).toBe(0);
  expect(virtualGearPower(90,20,0)).toBeGreaterThan(virtualGearPower(90,5,0));
  for(const rpm of [0,20,90,220])for(const gear of [1,12,24])for(const slope of [-.15,0,.15]){const watts=virtualGearPower(rpm,gear,slope);expect(watts).toBeGreaterThanOrEqual(0);expect(watts).toBeLessThanOrEqual(600);}
});
test("input-only testing cannot shift, steer or activate menu actions; Y exits the test",()=>{
  const actions:string[]=[],off=onControllerAction(a=>actions.push(a));useControllers.getState().setTesting(true);
  controllerPacket("tester",{model:"Click",buttons:["plus","left","b"],steer:0,brake:0},100);
  expect(actions).toEqual([]);expect(controllerInput(101)).toEqual({steer:0,brake:0});
  controllerPacket("tester",{model:"Click",buttons:["y","plus"],steer:0,brake:0},110);
  expect(useControllers.getState().testing).toBe(false);expect(actions).toEqual([]);
  controllerPacket("tester",{model:"Click",buttons:[],steer:0,brake:0},120);
  controllerPacket("tester",{model:"Click",buttons:["plus"],steer:0,brake:0},130);expect(actions).toEqual(["shift-up"]);off();
});
test("menu bindings remain available before custom riding actions",()=>{
  const actions:string[]=[],menu:string[]=[],off=onControllerAction(a=>actions.push(a));
  useControllers.getState().setMapping("a","shift-up");useControllers.getState().setMapping("right","none");
  const intercept=onControllerButton(button=>{const binding=fixedMenuBinding(button);if(!binding)return false;menu.push(binding);return true;});
  controllerPacket("menu-test",{model:"Click 2",buttons:["a","right"],steer:0,brake:0},100);
  expect(menu).toEqual(["confirm","steer-right"]);expect(actions).toEqual([]);expect(heldControllerActions(101,true).has("steer-right")).toBe(true);
  intercept();off();controllerDisconnected("menu-test");
});
