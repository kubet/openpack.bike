import {afterEach,expect,test} from "bun:test";
import {BleManager,deviceFilters,gearCeiling} from "./deviceManager";
import {FecControl} from "./fecControl";
import {gearRatio,requiredCadence,virtualGearState} from "./virtualGears";
import {hubCommand,HUB_RIDE_ON} from "./zwiftHub";
import {AIR_DENSITY,ROLLING_RESISTANCE} from "@shared/ridePhysics";
import {holdControlForSession,holdStepCadence,selectedTelemetry,sensorReading,useSensors} from "./state";
import {useSavedSetup} from "./savedSetup";
import {OBC_SERVICE,OBC_BUTTONS,OBC_APP_INFO} from "./openBikeControl";
import {controllerInput,useControllers} from "./controllers";
import {connectZwiftController} from "./zwiftController";
import {ZWIFT_SERVICES,ZWIFT_ASYNC,ZWIFT_RESPONSE,ZWIFT_WRITE,RIDE_ON} from "./zwiftProtocol";
import {execFileSync} from "node:child_process";
class Characteristic extends EventTarget {
  value=new DataView(new ArrayBuffer(8));active=false;writes:number[][]=[];delay=0;onWrite?: (bytes:number[])=>void;
  properties={write:true,writeWithoutResponse:false,read:true,notify:true};
  async readValue(){return this.value;}
  async startNotifications(){this.active=true;return this;}
  async stopNotifications(){this.active=false;return this;}
  async writeValueWithResponse(bytes:Uint8Array){this.writes.push([...bytes]);if(this.onWrite)this.onWrite([...bytes]);else setTimeout(()=>this.emit([128,bytes[0],1]),this.delay);}
  emit(bytes:number[]){if(!this.active)return;this.value=new DataView(Uint8Array.from(bytes).buffer);this.dispatchEvent(new Event("characteristicvaluechanged"));}
}
function peripheral(id:string,services:Map<string|number,Map<string|number,Characteristic>>){
  const device=new EventTarget() as EventTarget&{id:string;name:string;gatt:any};device.id=id;device.name=id;
  device.gatt={connected:false,connect:async()=>{device.gatt.connected=true;return device.gatt;},disconnect:()=>{if(!device.gatt.connected)return;device.gatt.connected=false;device.dispatchEvent(new Event("gattserverdisconnected"));},getPrimaryService:async(uuid:string|number)=>{
    const service=services.get(uuid);if(!service)throw new Error("Service absent");return {getCharacteristic:async(key:string|number)=>{const characteristic=service.get(key);if(!characteristic)throw new Error("Characteristic absent");return characteristic;}};
  }};return device as unknown as BluetoothDevice;
}
const managers:BleManager[]=[],bluetooth=Object.getOwnPropertyDescriptor(navigator,"bluetooth");
const managerFor=(devices:BluetoothDevice[])=>{const manager=new BleManager();managers.push(manager);const queue=[...devices],requests:RequestDeviceOptions[]=[];Object.defineProperty(navigator,"bluetooth",{configurable:true,value:{requestDevice:async(options:RequestDeviceOptions)=>{requests.push(options);return queue.shift();},getDevices:async()=>devices}});return {manager,requests};};
test("automatic discovery includes native Zwift advertisements instead of filtering only OpenBikeControl bridges",()=>{
  const advertised=(filters:BluetoothLEScanFilter[],service?:string|number,product?:number)=>filters.some(filter=>
    filter.services?.includes(service!)||filter.manufacturerData?.some(m=>m.companyIdentifier===0x094a&&(m.dataPrefix as Uint8Array)?.[0]===product));
  const automatic=deviceFilters("controller");
  expect(advertised(automatic,ZWIFT_SERVICES[0])).toBe(true);expect(advertised(automatic,0xfc82)).toBe(true);
  expect(advertised(automatic,undefined,0x0b)).toBe(true);expect(advertised(automatic,OBC_SERVICE)).toBe(true);
  expect(advertised(deviceFilters("controller","openbikecontrol"),ZWIFT_SERVICES[0])).toBe(false);
  expect(advertised(deviceFilters("controller","openbikecontrol"),undefined,0x0b)).toBe(false);
  expect(advertised(deviceFilters("controller","zwift"),OBC_SERVICE)).toBe(false);
  expect(advertised(automatic,undefined,0x01)).toBe(false); // Zwift Hub is not a controller.
});
function meter(id="Independent power meter"){const data=new Characteristic(),feature=new Characteristic();feature.value.setUint32(0,0,true);return {data,device:peripheral(id,new Map([[0x1818,new Map([[0x2a63,data],[0x2a65,feature]])]]))};}
function trainer(id="Controllable trainer"){const data=new Characteristic(),feature=new Characteristic(),control=new Characteristic();feature.value.setUint32(0,(1<<14)|2,true);feature.value.setUint32(4,(1<<13)|8,true);return {data,control,device:peripheral(id,new Map([[0x1826,new Map([[0x2ad2,data],[0x2acc,feature],[0x2ad9,control]])]]))};}
afterEach(async()=>{
  for(const manager of managers.splice(0))for(const device of manager.list())await manager.disconnect(device.id);
  useSensors.setState({devices:[],readings:{},sources:{power:null,cadence:null,hr:null,control:null},mode:"keyboard",pairing:null,error:null,resistance:"off",controlMode:"off",controlError:null,gear:12,controlPreference:"auto",rideActive:false,controlLive:null,ergWatts:150,difficulty:1,windEnabled:true});
  useSavedSetup.setState({devices:[],sources:{}});useControllers.setState({entries:{}});
  if(bluetooth)Object.defineProperty(navigator,"bluetooth",bluetooth);else delete (navigator as any).bluetooth;
});
test("capability discovery separates power from resistance and permits two devices of the same kind",async()=>{
  const a=meter(),b=trainer(),c=meter("Second power meter"),{manager,requests}=managerFor([a.device,b.device,c.device]);
  await manager.requestAndConnect("power");await manager.requestAndConnect("control");
  a.data.emit([0,0,54,1]);b.data.emit([0x44,0,0,0,180,0,240,0]);
  expect(selectedTelemetry().power?.value).toBe(310);expect(selectedTelemetry().cadence?.value).toBe(90);
  expect(useSensors.getState().sources.control).toBe(b.device.id);expect(b.control.writes).toEqual([]);
  expect(useSensors.getState().devices.find(d=>d.id===a.device.id)?.capabilities.cadence).toBe(false);
  await manager.setControlMode("route");manager.updateGrade(.08);await Bun.sleep(15);
  expect(b.control.writes.slice(0,3).map(w=>w[0])).toEqual([0,7,17]);expect(b.control.writes.at(-1)?.[0]).toBe(17);
  await manager.requestAndConnect("power");expect(useSensors.getState().sources.power).toBe(c.device.id);expect(manager.list().length).toBe(3);
  await manager.selectSource("power",a.device.id);expect(selectedTelemetry().power?.value).toBe(310);
  await manager.selectSource("cadence",null);b.data.emit([0x44,0,0,0,180,0,240,0]);expect(selectedTelemetry().cadenceConnected).toBe(false);
  expect(JSON.stringify(requests.filter(r=>!JSON.stringify(r).includes('"services":[6182]},{"services":["6e40fec1')))).not.toContain("namePrefix"); // only trainer control matches older Tacx/KICKR by name
  expect(deviceFilters("control")).toContainEqual({namePrefix:"KICKR"});expect(deviceFilters("controller","openbikecontrol")).toEqual([{services:[OBC_SERVICE]}]);
  await expect(manager.selectSource("control",a.device.id)).rejects.toThrow("cannot provide");
});
test("turning control off during ownership negotiation cannot enable it after cancellation",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);b.control.delay=12;
  await manager.requestAndConnect("power");const enabling=manager.setControlMode("route");await Bun.sleep(3);const disabling=manager.setControlMode("off");await Promise.all([enabling,disabling]);
  expect(useSensors.getState().resistance).toBe("off");expect(useSensors.getState().controlMode).toBe("off");
  const count=b.control.writes.length;manager.updateGrade(.15,10000);await Bun.sleep(20);expect(b.control.writes.length).toBe(count);expect(b.control.writes.at(-1)).toEqual([5,0,0]);
});
test("stale selected power clears load, disconnect does not switch power to another trainer, and saved source choices restore",async()=>{
  const a=meter(),b=trainer(),{manager}=managerFor([a.device,b.device]);await manager.requestAndConnect("power");await manager.requestAndConnect("control");
  a.data.emit([0,0,240,0]);await manager.setControlMode("route");manager.updateGrade(.1);await Bun.sleep(10);manager.updateGrade(.1,performance.now()+5000);await Bun.sleep(10);
  expect(b.control.writes.at(-1)?.slice(3,5)).toEqual([0,0]);
  await manager.disconnect(a.device.id);expect(selectedTelemetry().power).toBeUndefined();expect(useSensors.getState().sources.power).toBeNull();
  await manager.disconnect(b.device.id);await manager.restoreSetup();expect(useSensors.getState().sources.power).toBe(a.device.id);expect(useSensors.getState().sources.control).toBe(b.device.id);expect(useSensors.getState().controlMode).toBe("off");
});
test("OpenBikeControl notifications, app capabilities and disconnect cleanup go through the real manager",async()=>{
  const data=new Characteristic(),info=new Characteristic();info.onWrite=()=>{};
  const device=peripheral("OBC bridge",new Map([[OBC_SERVICE,new Map([[OBC_BUTTONS,data],[OBC_APP_INFO,info]])]])),{manager}=managerFor([device]);
  await manager.requestAndConnect("controller");expect(info.writes[0][0]).toBe(4);
  data.emit([1,1,1,24,1]);expect(useSensors.getState().gear).toBe(13);expect(controllerInput().steer).toBe(-1);
  data.emit([1,26,51]);expect(useSensors.getState().gear).toBe(13);expect(controllerInput()).toEqual({steer:-1,brake:.5});
  data.emit([1,24]);expect(controllerInput().steer).toBe(-1);
  device.gatt!.disconnect();expect(controllerInput()).toEqual({steer:0,brake:0});expect(useSensors.getState().devices).toEqual([]);
});
test("partial saved reconnection retains the missing power choice instead of substituting trainer watts",async()=>{
  const a=meter(),b=trainer(),{manager}=managerFor([a.device,b.device]);await manager.requestAndConnect("power");await manager.requestAndConnect("control");
  await manager.disconnect(a.device.id);await manager.disconnect(b.device.id);
  a.device.gatt!.connect=async()=>{throw new Error("Meter asleep");};
  await expect(manager.restoreSetup()).rejects.toThrow("Meter asleep");b.data.emit([0x44,0,0,0,180,0,240,0]);
  expect(useSensors.getState().sources.power).toBeNull();expect(selectedTelemetry().power).toBeUndefined();expect(useSensors.getState().sources.control).toBe(b.device.id);
  expect(useSavedSetup.getState().sources.power).toBe(a.device.id);expect(useSensors.getState().restoring).toBe(false);
});
test("a new visit reconnects the saved setup by itself, once, and never asks the chooser",async()=>{
  const a=meter(),first=managerFor([a.device]);await first.manager.requestAndConnect("power");await first.manager.disconnect(a.device.id);
  // The next visit: a fresh manager, the same saved setup and browser grants.
  const {manager,requests}=managerFor([a.device]);let connects=0;const connect=a.device.gatt!.connect;a.device.gatt!.connect=async()=>{connects++;return connect();};
  manager.autoRestore();manager.autoRestore();
  for(let i=0;i<50&&!useSensors.getState().devices.length;i++)await Bun.sleep(2);
  expect(useSensors.getState().sources.power).toBe(a.device.id);expect(connects).toBe(1);expect(requests).toHaveLength(0);
  // Nothing saved: nothing tried.
  useSavedSetup.setState({devices:[],sources:{}});const fresh=managerFor([]);let asked=0;Object.defineProperty(navigator,"bluetooth",{configurable:true,value:{getDevices:async()=>{asked++;return [];}}});
  fresh.manager.autoRestore();await Bun.sleep(5);expect(asked).toBe(0);
});
test("a missing GATT characteristic is surfaced rather than mistaken for chooser cancellation",async()=>{
  const device=peripheral("Incomplete bridge",new Map()),{manager}=managerFor([device]);
  (device.gatt as any).getPrimaryService=async()=>({getCharacteristic:async()=>{throw new DOMException("Controller measurement is missing","NotFoundError");}});
  await expect(manager.requestAndConnect("controller")).rejects.toThrow("measurement is missing");
  expect(useSensors.getState().error).toContain("measurement is missing");expect(device.gatt?.connected).toBe(false);
});
test("documented plaintext handshake and unsupported vendor response clean up correctly",async()=>{
  const data=new Characteristic(),response=new Characteristic(),write=new Characteristic();
  const device=peripheral("Controller",new Map([[ZWIFT_SERVICES[0],new Map([[ZWIFT_ASYNC,data],[ZWIFT_RESPONSE,response],[ZWIFT_WRITE,write]])]]));
  write.onWrite=()=>response.emit([...RIDE_ON]);let lost=0;
  const sensor=await connectZwiftController(device,()=>lost++);data.emit([0x37,8,0,16,1]);await Bun.sleep(1);expect(useSensors.getState().gear).toBe(13);
  data.emit([0x23,8,0xfe,0xff,0xff,0xff,15]);await Bun.sleep(1);const heartbeatAt=performance.now();data.emit([0x19,16,0]);await Bun.sleep(1);expect(useControllers.getState().entries[device.id].seenAt).toBeGreaterThanOrEqual(heartbeatAt);
  await sensor.disconnect();
  data.emit([0x37,8,1,16,0]);await Bun.sleep(1);expect(useSensors.getState().gear).toBe(13);expect(lost).toBe(0);
  write.onWrite=()=>response.emit([...RIDE_ON,2,0]);await expect(connectZwiftController(device,()=>lost++)).rejects.toThrow("vendor authorization");expect(device.gatt?.connected).toBe(false);
});
test("legacy encrypted controller performs the real key exchange before decoding an authenticated button packet",async()=>{
  const data=new Characteristic(),response=new Characteristic(),write=new Characteristic();
  const device=peripheral("Encrypted Play",new Map([[ZWIFT_SERVICES[0],new Map([[ZWIFT_ASYNC,data],[ZWIFT_RESPONSE,response],[ZWIFT_WRITE,write]])]]));
  write.onWrite=bytes=>{
    if(bytes.length!==72)return;
    const script=`const c=require('node:crypto');const local=Buffer.from(JSON.parse(process.argv[1]));const remote=c.createECDH('prime256v1');remote.generateKeys();const pub=remote.getPublicKey().subarray(1);const secret=remote.computeSecret(Buffer.concat([Buffer.from([4]),local]));const key=Buffer.from(c.hkdfSync('sha256',secret,Buffer.concat([pub,local]),Buffer.alloc(0),36));const counter=Buffer.alloc(4);const nonce=Buffer.concat([key.subarray(32),counter]);const plain=Buffer.from([7,8,0,48,0]);const cipher=c.createCipheriv('aes-256-ccm',key.subarray(0,32),nonce,{authTagLength:4});cipher.setAAD(Buffer.alloc(0),{plaintextLength:plain.length});const frame=Buffer.concat([counter,cipher.update(plain),cipher.final(),cipher.getAuthTag()]);process.stdout.write(JSON.stringify({key:[...pub],frame:[...frame]}));`;
    const answer=JSON.parse(execFileSync("node",["-e",script,JSON.stringify(bytes.slice(8))],{encoding:"utf8"}));response.emit([...RIDE_ON,0,9,...answer.key]);data.emit(answer.frame);
  };
  const sensor=await connectZwiftController(device,()=>{});expect(sensor.protocol).toContain("encrypted");expect(useSensors.getState().gear).toBe(13);expect(write.writes.map(w=>w.length)).toEqual([6,72]);await sensor.disconnect();
});
test("automatic control starts with cadence alone, enables auto gears and unloads on spin-out/end",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  b.data.emit([0x44,0,0,0,180,0,240,0]);expect(b.control.writes.length).toBe(0);
  await manager.beginRide();expect(useSensors.getState().controlMode).toBe("gears");
  manager.updateEnvironment({grade:0,headwindMps:3,speedMps:5});await Bun.sleep(12);
  expect(b.control.writes.at(-1)?.[0]).toBe(5);expect(useSensors.getState().controlLive?.appliedTarget).toBeGreaterThan(0);
  manager.updateEnvironment({grade:-.05,speedMps:50/3.6},performance.now()+600);await Bun.sleep(12);
  expect(b.control.writes.at(-1)).toEqual([5,0,0]);expect(useSensors.getState().controlLive?.coasting).toBe(true);
  await manager.endRide();expect(useSensors.getState().resistance).toBe("off");expect(useSensors.getState().rideActive).toBe(false);
});
test("Auto shifts drive acknowledged trainer load, manual gears stay manual, and stale cadence unloads",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  await manager.beginRide();const start=performance.now();let tick=0;
  // This test keeps its own clock (500 ms a step): the manager's real-time keep-alive would write
  // between its steps, at real times its steps have long passed.
  (manager as unknown as {stopControlTimer():void}).stopControlTimer();
  // A ride updates every frame, so an update that lands while the trainer has yet to acknowledge
  // the last write is simply skipped; one update per step here has to wait for the acknowledgement.
  const acknowledged=async()=>{for(let i=0;i<1000&&(manager as unknown as {controlling:boolean}).controlling;i++)await Bun.sleep(2);expect((manager as unknown as {controlling:boolean}).controlling).toBe(false);};
  const update=async(rpm:number,cadenceAge=0)=>{
    const now=start+tick++*500;
    useSensors.setState({readings:{[b.device.id]:{power:{value:180,ts:now},cadence:{value:rpm,ts:now-cadenceAge}}}});
    await acknowledged();manager.updateEnvironment({grade:0,speedMps:25/3.6},now);await Bun.sleep(5);await acknowledged();
  };
  await update(85);const initial=useSensors.getState().gear;
  for(let i=0;i<10;i++)await update(130);
  expect(useSensors.getState().gear).toBeGreaterThan(initial);
  expect(useSensors.getState().controlLive?.reason).toBe("Auto gears");
  expect(useSensors.getState().controlLive?.appliedTarget).toBeGreaterThan(100);
  const gear=useSensors.getState().gear;await update(130,4000);
  expect(useSensors.getState().gear).toBe(gear);expect(b.control.writes.at(-1)).toEqual([5,0,0]);
  await manager.configureControl("gears");manager.setGear(7);
  for(let i=0;i<10;i++)await update(150);
  expect(useSensors.getState().gear).toBe(7);expect(useSensors.getState().controlLive?.reason).toBe("Smart gears");
  // One reading of 0 rpm right after pedalling is a gap between crank events: the load stays; a
  // second later it is a stop, and the load goes.
  await update(0);expect(b.control.writes.at(-1)).not.toEqual([5,0,0]);
  for(let i=0;i<3;i++)await update(0);expect(b.control.writes.at(-1)).toEqual([5,0,0]);
});
// A workout step held to a cadence (a torque block's 50 rpm, chased): auto gears hold it, not the
// rider's 85 (they shifted the block back up to 76 rpm in 20 s); the workout over, the rider's again.
// The legs turn as the gear asks at 25 km/h.
test("Auto gears ride a workout step's own cadence",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  await manager.beginRide();const start=performance.now();let tick=0;
  (manager as unknown as {stopControlTimer():void}).stopControlTimer();
  const acknowledged=async()=>{for(let i=0;i<1000&&(manager as unknown as {controlling:boolean}).controlling;i++)await Bun.sleep(2);};
  const speed=25/3.6;let big=1;
  for(let g=1;g<=24;g++)if(Math.abs(requiredCadence(speed,g)-50)<Math.abs(requiredCadence(speed,big)-50))big=g;
  const update=async()=>{
    const now=start+tick++*500,rpm=requiredCadence(speed,useSensors.getState().gear);
    useSensors.setState({readings:{[b.device.id]:{power:{value:230,ts:now},cadence:{value:rpm,ts:now}}}});
    await acknowledged();manager.updateEnvironment({grade:0,speedMps:speed},now);await Bun.sleep(2);await acknowledged();
  };
  useSensors.setState({gear:big});holdControlForSession(true);holdStepCadence(50);
  for(let i=0;i<60;i++)await update();
  expect(useSensors.getState().gear).toBe(big);
  holdControlForSession(false);
  for(let i=0;i<60;i++)await update();
  expect(useSensors.getState().gear).toBeLessThan(big);
});
test("Auto falls back to simulation without cadence and returns to auto gears when cadence is selected",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  await manager.selectSource("cadence",null);await manager.beginRide();expect(useSensors.getState().controlMode).toBe("route");
  await manager.selectSource("cadence",b.device.id);expect(useSensors.getState().controlMode).toBe("gears");
  await manager.selectSource("cadence",null);expect(useSensors.getState().controlMode).toBe("route");
});
test("explicit ERG setup mode sends load without a mounted game/render loop",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");b.data.emit([0x44,0,0,0,160,0,100,0]);
  await manager.configureControl("erg");await Bun.sleep(550);
  expect(useSensors.getState().rideActive).toBe(false);expect(b.control.writes.some(w=>w[0]===5&&w[1]>0)).toBe(true);
  expect(useSensors.getState().controlLive?.ackAt).not.toBeNull();await manager.configureControl("off");
});
test("smart gears keep sending positive climbing load through 2.5, 2.9 and 3.2 percent",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  b.data.emit([0x44,0,0,0,170,0,240,0]); // 85 rpm: inside the old freehub cut-out band.
  await manager.setControlMode("gears");const now=performance.now();
  for(const [i,grade] of [.025,.029,.032].entries()){
    manager.updateEnvironment({grade,speedMps:i===1?8:7.25},now+i*600);await Bun.sleep(12);
    const live=useSensors.getState().controlLive!;
    expect(live.coasting).toBe(false);expect(live.target).toBeGreaterThan(200);
    const packet=b.control.writes.at(-1)!;expect(packet[0]).toBe(5);
    expect(new DataView(Uint8Array.from(packet).buffer).getInt16(1,true)).toBeGreaterThan(0);
  }
});
test("smart gears load the real road whatever the hill feel: a −7.7 % descent at its own speed near nothing, a 9 % climb its full force",async()=>{
  const ride=async(grade:number,speedMps:number,gear:number)=>{
    const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
    useSensors.getState().setControlTuning({difficulty:.5});
    b.data.emit([0x44,0,0,0,170,0,240,0]); // 85 rpm
    manager.updateEnvironment({grade,speedMps,massKg:92,cdA:.3457,headwindMps:0});
    await manager.setControlMode("gears");manager.setGear(gear);await Bun.sleep(15);
    manager.updateEnvironment({grade},performance.now()+600);await Bun.sleep(15);
    useSensors.getState().setControlTuning({difficulty:1});
    return useSensors.getState().controlLive!.target;
  };
  // 60 km/h down −7.7 %, top gear at 85 rpm (16.4 m/s): gravity and air cancel, as on the road. (At
  // half the grade it was about 360 W: half the gravity off, all the air on.)
  expect(await ride(-.077,16.5,24)).toBeLessThan(30);
  // Up 9 % in the easiest gear at 85 rpm (8 km/h): the climb's whole force, about 196 W (at half
  // the grade, 104 W: the legs turning 85 rpm while the ride crawled at half that speed).
  expect(await ride(.09,2.2,1)).toBeGreaterThan(180);
});
test("smart gears: a change of road eases in (1 % of grade a write), a sprint's cadence and the wind load at once, up to the trainer's own ceiling",async()=>{
  // A trainer like the D500: target power 0-1500 W (FTMS supported power range: min, max, step).
  const data=new Characteristic(),feature=new Characteristic(),control=new Characteristic(),range=new Characteristic();
  feature.value.setUint32(0,(1<<14)|2,true);feature.value.setUint32(4,(1<<13)|8,true);
  range.value.setInt16(0,0,true);range.value.setInt16(2,1500,true);range.value.setUint16(4,1,true);
  const b={data,control,device:peripheral("D500-like trainer",new Map([[0x1826,new Map([[0x2ad2,data],[0x2acc,feature],[0x2ad9,control],[0x2ad8,range]])]]))};
  const {manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.getState().setControlTuning({windEnabled:false});
  b.data.emit([0x44,0,0,0,180,0,250,0]); // 90 rpm
  manager.updateEnvironment({grade:0,speedMps:11,massKg:83,cdA:.32,headwindMps:0});
  await manager.setControlMode("gears");manager.setGear(20);await Bun.sleep(15);
  const t0=performance.now(),target=()=>useSensors.getState().controlLive!.target;
  manager.updateEnvironment({grade:0},t0+600);await Bun.sleep(15);
  const flat=target();
  // The wind toggle off: virtual gears still load the road's headwind (the ride's speed has it).
  b.data.emit([0x44,0,0,0,180,0,250,0]);manager.updateEnvironment({headwindMps:6},t0+1200);await Bun.sleep(15);
  const windy=target();
  expect(windy).toBeGreaterThan(flat+60);expect(useSensors.getState().controlLive!.headwind).toBe(6); // and the readout says so
  // An 8 % wall from the flat: eased in, a per cent a write.
  b.data.emit([0x44,0,0,0,180,0,250,0]);manager.updateEnvironment({grade:.08,headwindMps:0},t0+1800);await Bun.sleep(15);
  expect(useSensors.getState().controlLive!.target).toBeLessThan(flat+200);
  // A sprint: 130 rpm in gear 20 on the flat (about 1500 W): at once, past the app's 600 W, within
  // the trainer's own 1500 W.
  b.data.emit([0x44,0,0,0,4,1,200,0]); // 130 rpm
  manager.updateEnvironment({grade:0},t0+2400);await Bun.sleep(15);
  manager.updateEnvironment({grade:0},t0+3000);await Bun.sleep(15);
  const sprint=target(),sent=new DataView(Uint8Array.from(b.control.writes.at(-1)!).buffer).getInt16(1,true);
  expect(sprint).toBeGreaterThan(700);
  expect(sent).toBeGreaterThan(700);
  useSensors.getState().setControlTuning({windEnabled:true});
});
test("smart gears on hold (a pause, the summary) take no load and Auto stays put; back on the climb, its load at once",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"auto"});
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  try{
    const live=()=>useSensors.getState().controlLive!;
    const ride=async(env:Record<string,number|boolean>,writes:number)=>{for(let i=0;i<writes;i++){now+=600;b.data.emit([0x44,0,0,0,170,0,200,0]);manager.updateEnvironment(env,now);await Bun.sleep(15);}};
    manager.updateEnvironment({grade:.1,speedMps:2.5,massKg:83,cdA:.32,headwindMps:0,held:false},now);
    await manager.setControlMode("gears");await Bun.sleep(15);
    await ride({grade:.1,held:false},3);
    const climbing=live().target,gear=useSensors.getState().gear;
    expect(climbing).toBeGreaterThan(80);
    // Paused, the legs still turning, on a held ride's flat: no load, and no shift for that flat
    // (it went to gear 16 and 900 W, then resumed in gear 16 on the climb).
    await ride({grade:0,headwindMps:0,held:true},4);
    expect(live().target).toBe(0);expect(useSensors.getState().gear).toBe(gear);
    // Back on the 10 % climb: its load on the first write, not eased up from the flat.
    await ride({grade:.1,held:false},1);
    expect(live().target).toBeGreaterThan(climbing*.8);
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});}
});
test("smart gears begun again start from the road they're on, not the last session's",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  try{
    const env={speedMps:3,massKg:83,cdA:.32,headwindMps:0,held:false};
    const ride=async(grade:number,writes:number)=>{for(let i=0;i<writes;i++){now+=600;b.data.emit([0x44,0,0,0,170,0,200,0]);manager.updateEnvironment({...env,grade},now);await Bun.sleep(15);}};
    useSensors.setState({controlPreference:"gears"});
    await manager.setControlMode("gears");manager.setGear(10);await Bun.sleep(15);
    await ride(.15,16);
    // Release load, then smart gears again a moment later on the flat: the flat's load (it began from
    // the climb's 15 %: 791 W where the flat takes 66).
    await manager.setControlMode("off");now+=300;manager.updateEnvironment({...env,grade:0},now);
    await manager.setControlMode("gears");manager.setGear(10);await Bun.sleep(15);
    await ride(0,1);
    const flat=virtualGearState(85,10,0,{...env,spread:undefined}).watts;
    expect(Math.abs(useSensors.getState().controlLive!.target-flat)).toBeLessThan(flat*.1+5);
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});}
});
test("the gears' ceiling is the trainer's own rated maximum (to 1500 W), 600 W when it doesn't say",()=>{
  expect(gearCeiling({})).toBe(600);
  expect(gearCeiling({ratedMaxW:1500})).toBe(1500);
  expect(gearCeiling({ratedMaxW:2200})).toBe(1500);
  expect(gearCeiling({ratedMaxW:950})).toBe(950);
  // FE-C (Tacx) doesn't say: its 2000 W is a guard, not the trainer's (a Vortex makes about 950).
  expect(gearCeiling(new FecControl({} as BluetoothRemoteGATTCharacteristic))).toBe(600);
});
test("route control transmits headwind changes even on a constant grade",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");b.data.emit([0x44,0,0,0,160,0,100,0]);
  await manager.setControlMode("route");manager.updateEnvironment({grade:0,headwindMps:3});await Bun.sleep(12);
  let command=b.control.writes.at(-1)!;expect(command[0]).toBe(0x11);expect(new DataView(Uint8Array.from(command).buffer).getInt16(1,true)).toBe(1500);
  manager.updateEnvironment({headwindMps:3},performance.now()+600);await Bun.sleep(12);
  command=b.control.writes.at(-1)!;expect(new DataView(Uint8Array.from(command).buffer).getInt16(1,true)).toBe(3000);
  const count=b.control.writes.length;
  manager.updateEnvironment({headwindMps:3},performance.now()+1200);await Bun.sleep(5);expect(b.control.writes.length).toBe(count);
  manager.updateEnvironment({headwindMps:3},performance.now()+3000);await Bun.sleep(12);expect(b.control.writes.length).toBe(count+1);
});
test("route control sends descents at their full grade (half kept the air on, half the gravity off); hill feel softens climbs only",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");b.data.emit([0x44,0,0,0,160,0,100,0]);
  useSensors.getState().setControlTuning({difficulty:.5});
  await manager.setControlMode("route");manager.updateEnvironment({grade:-.08,headwindMps:0});await Bun.sleep(12);
  // The target (the trainer ramps toward it 1.5% a write).
  expect(useSensors.getState().controlLive?.target).toBeCloseTo(-.08,6);
  expect(useSensors.getState().controlLive?.reason).toContain("Descent");
  manager.updateEnvironment({grade:.06},performance.now()+600);await Bun.sleep(12);
  expect(useSensors.getState().controlLive?.target).toBeCloseTo(.03,6);
  useSensors.getState().setControlTuning({difficulty:1});
});
test("route control sends the air as ρ·CdA (FE-C's wind coefficient, which FTMS shares), less the draft",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");b.data.emit([0x44,0,0,0,160,0,100,0]);
  await manager.setControlMode("route");manager.updateEnvironment({grade:0,headwindMps:0,cdA:.35,draftReduction:0});await Bun.sleep(12);
  const cw=()=>b.control.writes.filter(w=>w[0]===0x11).at(-1)![6];
  expect(cw()).toBe(43);                                   // 1.225 × 0.35 = 0.43 kg/m
  // A draft change goes with the next refresh (every 2 s, or sooner with a grade or wind change).
  manager.updateEnvironment({draftReduction:.4},performance.now()+2600);await Bun.sleep(12);
  expect(cw()).toBe(26);                                   // 40% of the air taken off by the wheel ahead
});
test("Reconnect replaces a still-connected control session so a rejected session can recover",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  const old=manager.list()[0].control;b.control.onWrite=bytes=>b.control.emit([128,bytes[0],5]);
  await expect(manager.setControlMode("route")).rejects.toThrow("held by another app");
  b.control.onWrite=undefined;await manager.reconnect("control");expect(manager.list()[0].control).not.toBe(old);
  await manager.setControlMode("route");expect(useSensors.getState().resistance).toBe("on");
});
test("a trainer that drops mid-ride reconnects by itself, and power reads nothing meanwhile",async()=>{
  const t=trainer("Dropping trainer"),{manager}=managerFor([t.device]);
  await manager.requestAndConnect("control");
  t.data.emit([0x44,0,0,0,180,0,240,0]);
  expect(selectedTelemetry().power?.value).toBe(240);
  // Out of range: the link goes without the app asking.
  const gatt=(t.device as unknown as {gatt:{connected:boolean}}).gatt;gatt.connected=false;t.device.dispatchEvent(new Event("gattserverdisconnected"));
  expect(useSensors.getState().reconnecting).toEqual(["Dropping trainer"]);
  expect(selectedTelemetry().power).toBeUndefined();
  await Bun.sleep(1300);
  expect(useSensors.getState().reconnecting).toEqual([]);
  expect(useSensors.getState().sources.power).toBe(t.device.id);
  t.data.emit([0x44,0,0,0,180,0,250,0]);
  expect(selectedTelemetry().power?.value).toBe(250);
});
test("a shift in smart gears is felt at once, as a full step, not 50 W at a time",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  b.data.emit([0x44,0,0,0,180,0,200,0]); // 90 rpm
  await manager.setControlMode("gears");manager.setGear(8);
  const now=performance.now();manager.updateEnvironment({grade:.04,speedMps:6},now);await Bun.sleep(15);
  const watts=(w:number[])=>new DataView(Uint8Array.from(w).buffer).getInt16(1,true);
  const before=watts(b.control.writes.at(-1)!),writes=b.control.writes.length;
  // Five gears harder, straight away: no waiting for the next half-second write, no ramp.
  for(let i=0;i<5;i++)manager.shift(1);
  await Bun.sleep(15);
  expect(b.control.writes.length).toBeGreaterThan(writes);
  const after=watts(b.control.writes.at(-1)!);
  expect(after-before).toBeGreaterThan(60);
  expect(useSensors.getState().gear).toBe(13);
});
test("the coach's wind sets the smart-gear load: at the rider's cadence the trainer gets the coach's watts, not the road's",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  b.data.emit([0x44,0,0,0,176,0,200,0]); // 88 rpm, the coach's cadence to begin with
  await manager.setControlMode("gears");manager.setCoachWatts(180);await Bun.sleep(12);
  const watts=(w:number[])=>new DataView(Uint8Array.from(w).buffer).getInt16(1,true),now=performance.now();
  // A strong road headwind: the road through this gear would ask far more than the coach.
  const road=virtualGearState(88,useSensors.getState().gear,0,{speedMps:8,headwindMps:6}).watts;
  for(let i=0;i<6;i++){manager.updateEnvironment({grade:0,speedMps:8,headwindMps:6},now+i*600);await Bun.sleep(12);}
  expect(road).toBeGreaterThan(260);
  expect(Math.abs(watts(b.control.writes.at(-1)!)-180)).toBeLessThan(6);
  expect(useSensors.getState().controlLive?.reason).toBe("Coach's wind");
});
test("the coach's wind holds its watts in any gear whatever the ride's speed; a rider the group pulls along keeps the load of their own legs",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"gears"});
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  try{
    const ride=async(env:Record<string,number|boolean>,writes:number)=>{for(let i=0;i<writes;i++){now+=600;b.data.emit([0x44,0,0,0,180,0,250,0]);manager.updateEnvironment(env,now);await Bun.sleep(15);}};
    await manager.setControlMode("gears");manager.setGear(10);await Bun.sleep(15);
    // 90 rpm in gear 10 is 6.4 m/s; the ride goes 11 (the real road under the coach's watts): the
    // coach's 250 W, not 0 ("Freewheel · shift up").
    manager.setCoachWatts(250);
    await ride({grade:0,speedMps:11,massKg:83,cdA:.32,headwindMps:0,held:false,towed:false},6);
    expect(Math.abs(useSensors.getState().controlLive!.target-250)).toBeLessThan(10);
    // No coach, pulled along by the group 20 % past the gear: the legs' own load.
    manager.setCoachWatts(null);
    await ride({grade:0,speedMps:7.7,massKg:83,cdA:.32,headwindMps:0,held:false,towed:true},3);
    expect(useSensors.getState().controlLive!.target).toBeGreaterThan(50);
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});}
});
test("the coach's watts at 110 rpm are its watts (its wind was set for 100 rpm at most: 250 W cost 322)",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"gears"});
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  try{
    await manager.setControlMode("gears");manager.setGear(14);await Bun.sleep(15);manager.setCoachWatts(250);
    // A minute at 110 rpm (220 = 2 × rpm) on the road the coach's watts give.
    for(let i=0;i<100;i++){now+=600;b.data.emit([0x44,0,0,0,220,0,250,0]);manager.updateEnvironment({grade:0,speedMps:11,massKg:83,cdA:.32,headwindMps:0,held:false,towed:false},now);await Bun.sleep(3);}
    expect(Math.abs(useSensors.getState().controlLive!.target-250)).toBeLessThan(15);
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});manager.setCoachWatts(null);}
});
test("a coach session starts from the rider's own cadence (Setup's 105 rpm): its first seconds cost the coach's watts, not 88 rpm's",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"gears",autoCadence:105});
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  try{
    await manager.setControlMode("gears");manager.setGear(14);await Bun.sleep(15);manager.setCoachWatts(250);
    // 10 s at 105 rpm (210 = 2 × rpm) on the road the coach's watts give.
    for(let i=0;i<16;i++){now+=600;b.data.emit([0x44,0,0,0,210,0,250,0]);manager.updateEnvironment({grade:0,speedMps:11,massKg:83,cdA:.32,headwindMps:0,held:false,towed:false},now);await Bun.sleep(3);}
    expect(Math.abs(useSensors.getState().controlLive!.target-250)).toBeLessThan(15);
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});manager.setCoachWatts(null);useSensors.setState({autoCadence:85});}
});
/** The coach's load each 0.6 s of a Work me out session (250 W, gear 14) at these cadences. */
async function coachLoads(rpms:number[],autoCadence:number){
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"gears",autoCadence});
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  const loads:number[]=[];
  try{
    await manager.setControlMode("gears");manager.setGear(14);await Bun.sleep(15);manager.setCoachWatts(250);
    for(const rpm of rpms){now+=600;b.data.emit([0x44,0,0,0,(rpm*2)&255,(rpm*2)>>8,250,0]);manager.updateEnvironment({grade:0,speedMps:11,massKg:83,cdA:.32,headwindMps:0,held:false,towed:false},now);await Bun.sleep(2);loads.push(useSensors.getState().controlLive!.target);}
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});manager.setCoachWatts(null);useSensors.setState({autoCadence:85});}
  return loads;
}
const meanOf=(a:number[])=>a.reduce((x,y)=>x+y,0)/a.length;
test("a coach session started from a stop (a spin-up to 105 rpm): its first 10 s cost the coach's watts, not its first 64 rpm's",async()=>{
  const loads=await coachLoads([0,0,25,45,64,82,96,...Array(60).fill(105)],105);
  expect(meanOf(loads.slice(4,21))).toBeLessThan(250*1.15);
});
test("a coach session whose first readings are high (125, 118, then 90): it rides at the coach's watts after them",async()=>{
  const loads=await coachLoads([125,118,...Array(60).fill(90)],90);
  expect(meanOf(loads.slice(10,50))).toBeGreaterThan(250*.85);
});
test("a trainer that also speaks Zwift's protocol shifts by itself: smart gears send it the road and the gear, ERG stays FTMS",async()=>{
  // A Zwift Hub: FTMS (ERG and simulation) and Zwift's service.
  const data=new Characteristic(),feature=new Characteristic(),control=new Characteristic(),zwift=new Characteristic();
  feature.value.setUint32(0,(1<<14)|2,true);feature.value.setUint32(4,(1<<13)|8,true);
  const b={data,control,device:peripheral("Zwift Hub",new Map<string|number,Map<string|number,Characteristic>>([[0x1826,new Map([[0x2ad2,data],[0x2acc,feature],[0x2ad9,control]])],[ZWIFT_SERVICES[0],new Map([[ZWIFT_WRITE,zwift],[ZWIFT_ASYNC,new Characteristic()]])]]))};
  const {manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  expect(useSensors.getState().devices[0].protocol).toBe("FTMS · Zwift gears");
  useSensors.setState({controlPreference:"gears"});
  b.data.emit([0x44,0,0,0,176,0,200,0]); // 88 rpm, 200 W
  await manager.setControlMode("gears");manager.setGear(12);await Bun.sleep(15);
  const hex=(w:number[])=>w.map(x=>x.toString(16).padStart(2,"0")).join(" "),now=performance.now();
  manager.updateEnvironment({grade:.05,speedMps:6,headwindMps:2,massKg:83},now+600);await Bun.sleep(15);
  const sent=zwift.writes.map(hex);
  expect(sent.slice(0,2)).toEqual([hex([...HUB_RIDE_ON]),"41 08 05"]);
  expect(sent).toContain(hex([...hubCommand({physical:{gearRatio:gearRatio(12),bikeKg:8,riderKg:75}})]));
  expect(sent).toContain(hex([...hubCommand({simulation:{windMps:2,grade:.05,cwa:AIR_DENSITY*.32,crr:ROLLING_RESISTANCE}})]));
  // No ERG target over FTMS while the trainer shifts by itself; the status shows the road sent.
  expect(b.control.writes.some(w=>w[0]===5)).toBe(false);
  expect(useSensors.getState().controlLive).toMatchObject({unit:"%",target:.05});
  expect(useSensors.getState().controlLive!.reason).toEndWith("· the trainer shifts");
  // A shift: the new gear at once, and its query.
  manager.shift(1);await Bun.sleep(15);
  expect(zwift.writes.slice(-2).map(hex)).toEqual([hex([...hubCommand({physical:{gearRatio:gearRatio(13)}})]),"00 08 88 04"]);
  // ERG: over FTMS, as on any trainer; Zwift's session left alone.
  const zwiftWrites=zwift.writes.length;
  useSensors.setState({controlPreference:"erg"});await manager.setControlMode("erg");manager.updateEnvironment({grade:.05},now+1800);await Bun.sleep(15);
  expect(b.control.writes.some(w=>w[0]===5)).toBe(true);
  expect(zwift.writes.length).toBe(zwiftWrites);
});
test("ERG eases off when cadence collapses, instead of grinding the rider to a stop, and comes back",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.getState().setControlTuning({ergWatts:250});
  await manager.setControlMode("erg");
  const watts=()=>new DataView(Uint8Array.from(b.control.writes.at(-1)!).buffer).getInt16(1,true);
  // One clock for readings and control: 15 s of riding in a moment.
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  try{
    const ride=async(rpm:number,seconds:number)=>{for(let i=0;i<seconds*2;i++){now+=500;b.data.emit([0x44,0,0,0,rpm*2,0,200,0]);manager.updateEnvironment({grade:0},now);await Bun.sleep(2);}};
    await ride(85,4);expect(watts()).toBe(250);
    await ride(42,4);expect(watts()).toBeLessThanOrEqual(140);
    expect(useSensors.getState().controlLive?.reason).toContain("spin back up");
    await ride(88,7);expect(watts()).toBe(250);
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});}
});
test("ERG holds a torque step at its own 50 rpm, and eases off only well under it",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.getState().setControlTuning({ergWatts:250});
  await manager.setControlMode("erg");holdControlForSession(true);holdStepCadence(50);
  const watts=()=>new DataView(Uint8Array.from(b.control.writes.at(-1)!).buffer).getInt16(1,true);
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  try{
    const ride=async(rpm:number,seconds:number)=>{for(let i=0;i<seconds*2;i++){now+=500;b.data.emit([0x44,0,0,0,rpm*2,0,200,0]);manager.updateEnvironment({grade:0},now);await Bun.sleep(2);}};
    await ride(50,6);expect(watts()).toBe(250);
    await ride(34,4);expect(watts()).toBeLessThanOrEqual(140);
    await ride(52,7);expect(watts()).toBe(250);
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});holdControlForSession(false);}
});
test("a torque block starting with the legs gone to 30 rpm is eased at once; so is a plain ERG ride after one",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.getState().setControlTuning({ergWatts:300});
  await manager.setControlMode("erg");
  const watts=()=>new DataView(Uint8Array.from(b.control.writes.at(-1)!).buffer).getInt16(1,true);
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  try{
    const ride=async(rpm:number,seconds:number)=>{for(let i=0;i<seconds*2;i++){now+=500;b.data.emit([0x44,0,0,0,rpm*2,0,200,0]);manager.updateEnvironment({grade:0},now);await Bun.sleep(2);}};
    await ride(85,4);expect(watts()).toBe(300);
    holdControlForSession(true);holdStepCadence(50);await ride(30,5);expect(watts()).toBeLessThanOrEqual(160);
    // Ended mid-block (a ride's end, the mode left), then a plain ERG ride whose legs go: eased as ever.
    holdControlForSession(false);await manager.setControlMode("off");await manager.setControlMode("erg");
    await ride(85,4);await ride(30,5);expect(watts()).toBeLessThanOrEqual(160);
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});holdControlForSession(false);}
});
test("ERG after a torque block: the recovery at the rider's own cadence keeps its watts (10 s to find it)",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");
  useSensors.getState().setControlTuning({ergWatts:250});
  await manager.setControlMode("erg");holdControlForSession(true);holdStepCadence(50);
  const watts=()=>new DataView(Uint8Array.from(b.control.writes.at(-1)!).buffer).getInt16(1,true);
  const real=performance.now.bind(performance);let now=real();
  Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
  try{
    const ride=async(rpm:number,seconds:number)=>{for(let i=0;i<seconds*2;i++){now+=500;b.data.emit([0x44,0,0,0,rpm*2,0,200,0]);manager.updateEnvironment({grade:0},now);await Bun.sleep(2);}};
    await ride(50,12);expect(watts()).toBe(250);
    holdStepCadence(null);useSensors.getState().setControlTuning({ergWatts:140});
    await ride(55,6);await ride(65,20);expect(watts()).toBe(140);
  }finally{Object.defineProperty(performance,"now",{configurable:true,value:real});holdControlForSession(false);}
});
test("power match: with a pedal power meter as the ride's power, ERG sends the trainer the target in its own watts",async()=>{
  const a=meter("Pedals"),b=trainer("Trainer"),{manager}=managerFor([a.device,b.device]);
  await manager.requestAndConnect("power");await manager.requestAndConnect("control");
  useSensors.getState().setControlTuning({ergWatts:200});await manager.setControlMode("erg");
  // On a climb (only a trainer that shifts by itself, sent the road, has nothing to match).
  const t0=performance.now()+100;manager.updateEnvironment({grade:.05},t0-600);
  for(let i=0;i<=44;i++){
    const now=t0+i*500;
    sensorReading(a.device.id,{kind:"power",value:210,ts:now});sensorReading(b.device.id,{kind:"power",value:200,ts:now});sensorReading(b.device.id,{kind:"cadence",value:90,ts:now});
    manager.controlTick(now);await Bun.sleep(1);
  }
  const last=b.control.writes.filter(w=>w[0]===5).at(-1)!;
  expect(last[1]|(last[2]<<8)).toBe(190); // 200 on the pedals is 190 on a trainer reading 200/210 of them
  const live=useSensors.getState().controlLive!;
  expect(live.match).toMatchObject({active:true,learning:false,meter:"Pedals"});expect(live.appliedTarget).toBeCloseTo(200,0);
  // The trainer as the ride's power: nothing to match (next control tick; one may be mid-write).
  await manager.selectSource("power",b.device.id);
  for(let k=0;k<5&&useSensors.getState().controlLive?.match;k++){manager.updateEnvironment({},t0+23_000+k*600);await Bun.sleep(5);}
  expect(useSensors.getState().controlLive!.match).toBeUndefined();
});
test("spin-down: a trainer that offers it walks the rider through speed-up, coast and done, and load writes wait",async()=>{
  const data=new Characteristic(),feature=new Characteristic(),control=new Characteristic(),status=new Characteristic();
  feature.value.setUint32(0,(1<<14)|2,true);feature.value.setUint32(4,(1<<13)|8|(1<<15),true);
  control.onWrite=bytes=>setTimeout(()=>control.emit(bytes[0]===0x13?[128,0x13,1,0xa0,0x0f,0x28,0x23]:[128,bytes[0],1]),0);
  const device=peripheral("Spin-down trainer",new Map([[0x1826,new Map([[0x2ad2,data],[0x2acc,feature],[0x2ad9,control],[0x2ada,status]])]])),{manager}=managerFor([device]);
  await manager.requestAndConnect("control");
  expect(useSensors.getState().devices[0].calibrates).toBe(true);
  await manager.setControlMode("route");const before=control.writes.length;
  await manager.calibrate();
  expect(useSensors.getState().calibration).toEqual({step:"speed-up",low:40,high:90});
  const during=control.writes.length;manager.updateGrade(.05,performance.now()+10_000);await Bun.sleep(5);
  expect(control.writes.length).toBe(during); // the trainer is calibrating: no load writes
  expect(control.writes.slice(before).map(w=>w[0])).toEqual([0x13]);
  status.emit([0x14,4]);expect(useSensors.getState().calibration?.step).toBe("coast");
  status.emit([0x14,2]);expect(useSensors.getState().calibration).toEqual({step:"done"});
  manager.updateGrade(.05,performance.now()+20_000);await Bun.sleep(5);expect(control.writes.at(-1)?.[0]).toBe(0x11);
  useSensors.setState({calibration:null});
});
test("a basic trainer: a speed sensor paired for power gives the trainer curve's watts, marked estimated",async()=>{
  const {useBasicTrainer}=await import("./basicTrainer");
  expect(deviceFilters("power")).not.toContainEqual({services:[0x1816]});
  useBasicTrainer.getState().set({trainer:"kinetic-fluid",tyreMm:2105});
  expect(deviceFilters("power")).toContainEqual({services:[0x1816]});
  const data=new Characteristic(),feature=new Characteristic();feature.value.setUint16(0,1,true);
  const device=peripheral("Speed sensor",new Map([[0x1816,new Map([[0x2a5b,data],[0x2a5c,feature]])]])),{manager}=managerFor([device]);
  await manager.requestAndConnect("power");
  const info=useSensors.getState().devices[0];
  expect(info).toMatchObject({estimated:true,capabilities:{power:true}});expect(info.protocol).toContain("estimated power");
  expect(useSensors.getState().sources.power).toBe(device.id);
  const wheel=(revs:number,time:number)=>{const b=new Uint8Array(7),v=new DataView(b.buffer);b[0]=1;v.setUint32(1,revs,true);v.setUint16(5,time,true);data.emit([...b]);};
  wheel(100,0);wheel(104,1035); // four turns of a 2105 mm tyre in 1.01 s: 30 km/h
  expect(selectedTelemetry().power?.value).toBe(222);expect(selectedTelemetry().powerDevice?.estimated).toBe(true);
  useBasicTrainer.getState().set({trainer:null});
});
test("riding by heart rate: ERG's watts rise slowly toward a heart below its target, and the reason says so",async()=>{
  const b=trainer("Trainer"),{manager}=managerFor([b.device]);
  await manager.requestAndConnect("control");
  useSensors.getState().setControlTuning({ergWatts:150,hrTarget:135});await manager.setControlMode("erg");
  const t0=performance.now()+100;
  for(let i=0;i<=24;i++){
    const now=t0+i*500;
    sensorReading(b.device.id,{kind:"power",value:150,ts:now});sensorReading(b.device.id,{kind:"cadence",value:90,ts:now});sensorReading(b.device.id,{kind:"hr",value:115,ts:now});
    manager.controlTick(now);await Bun.sleep(1);
  }
  const last=b.control.writes.filter(w=>w[0]===5).at(-1)!;
  expect(last[1]|(last[2]<<8)).toBeGreaterThanOrEqual(154);expect(last[1]|(last[2]<<8)).toBeLessThanOrEqual(156); // +0.5 W a second for 10 s
  expect(useSensors.getState().controlLive!.reason).toBe("Holding 135 bpm · now 115");
  useSensors.getState().setControlTuning({hrTarget:null});
});
// A held ride (the menu up mid-interval, the summary after End ride) takes no power: ERG lets the
// trainer go too, and takes the target back when the ride goes on.
test("ERG lets go while the ride is held, and holds the target again after",async()=>{
  const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");b.data.emit([0x44,0,0,0,160,0,100,0]);
  await manager.configureControl("erg");await Bun.sleep(550);
  expect(b.control.writes.some(w=>w[0]===5&&w[1]>0)).toBe(true);
  b.data.emit([0x44,0,0,0,160,0,100,0]);manager.updateEnvironment({held:true},performance.now()+600);await Bun.sleep(12);
  expect(b.control.writes.at(-1)).toEqual([5,0,0]);
  b.data.emit([0x44,0,0,0,160,0,100,0]);manager.updateEnvironment({held:false},performance.now()+1200);await Bun.sleep(12);
  const last=b.control.writes.at(-1)!;expect(last[0]===5&&(last[1]>0||last[2]>0)).toBe(true);
  await manager.configureControl("off");
});
// A smart trainer (FTMS) that also has a speed sensor, with a basic trainer once chosen: a gap in
// its power is a gap, never the basic trainer's curve recorded as its measured watts.
test("a smart trainer's speed sensor never stands in for its power",async()=>{
  const {useBasicTrainer}=await import("./basicTrainer");
  useBasicTrainer.getState().set({trainer:"kinetic-fluid",tyreMm:2105});
  const b=trainer("Smart trainer"),ftmsFeature=new Characteristic(),wheelData=new Characteristic(),cscFeature=new Characteristic();cscFeature.value.setUint16(0,1,true);
  ftmsFeature.value.setUint32(0,(1<<14)|2,true);ftmsFeature.value.setUint32(4,(1<<13)|8,true);
  const device=peripheral("Smart trainer",new Map([[0x1826,new Map([[0x2ad2,b.data],[0x2acc,ftmsFeature],[0x2ad9,b.control]])],[0x1816,new Map([[0x2a5b,wheelData],[0x2a5c,cscFeature]])]]));
  const {manager}=managerFor([device]);
  await manager.requestAndConnect("power");
  const wheel=(revs:number,time:number)=>{const x=new Uint8Array(7),v=new DataView(x.buffer);x[0]=1;v.setUint32(1,revs,true);v.setUint16(5,time,true);wheelData.emit([...x]);};
  wheel(100,0);wheel(104,1035);
  expect(selectedTelemetry().power?.value).not.toBe(222);
  expect(useSensors.getState().devices[0]?.estimated).toBeFalsy();
  useBasicTrainer.getState().set({trainer:null});
});
// A trainer whose features say heart rate (it relays a strap) without one paired to it: no heart
// rate role until a reading comes (it showed "— bpm" all ride); with one, the role is its.
test("a trainer takes the heart-rate role from its first reading, not from its feature bit",async()=>{
  const data=new Characteristic(),feature=new Characteristic(),control=new Characteristic();
  feature.value.setUint32(0,(1<<14)|(1<<10)|2,true);feature.value.setUint32(4,(1<<13)|8,true);
  const device=peripheral("HR-relay trainer",new Map([[0x1826,new Map([[0x2ad2,data],[0x2acc,feature],[0x2ad9,control]])]])),{manager}=managerFor([device]);
  await manager.requestAndConnect("power");
  expect(useSensors.getState().sources.hr).toBeNull();
  data.emit([0x44,0x02,0,0,160,0,100,0,142]); // power, cadence and heart rate 142
  expect(useSensors.getState().sources.hr).toBe(device.id);
});
// Pedals for power, a trainer for the load, in ERG: the pedals drop for a while (reconnecting). The
// trainer's own fresh watts keep its load on (it went slack); power shown stays the pedals'.
test("ERG holds on the trainer's own readings while a separate power meter reconnects",async()=>{
  const a=meter(),b=trainer(),{manager}=managerFor([a.device,b.device]);
  await manager.requestAndConnect("power");await manager.requestAndConnect("control");
  a.data.emit([0,0,54,1]);b.data.emit([0x44,0,0,0,180,0,240,0]);
  expect(useSensors.getState().sources.power).toBe(a.device.id);
  await manager.configureControl("erg");await Bun.sleep(550);
  expect(b.control.writes.at(-1)?.[0]).toBe(5);expect(b.control.writes.at(-1)).not.toEqual([5,0,0]);
  // The pedals go quiet; the trainer keeps reporting.
  for(let i=0;i<8;i++){b.data.emit([0x44,0,0,0,180,0,240,0]);await Bun.sleep(500);}
  expect(selectedTelemetry().power?.value).toBe(310); // still the pedals' last (stale) reading, not the trainer's
  manager.updateEnvironment({grade:0});await Bun.sleep(12);
  expect(b.control.writes.at(-1)).not.toEqual([5,0,0]);
  await manager.configureControl("off");
},10000);
