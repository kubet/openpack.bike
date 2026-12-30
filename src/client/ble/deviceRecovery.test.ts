import {afterEach,expect,test} from "bun:test";
import {BleManager} from "./deviceManager";
import {selectedTelemetry,useSensors} from "./state";
import {useSavedSetup} from "./savedSetup";
import {useControllers,controllerPacket} from "./controllers";
import {OBC_SERVICE,OBC_BUTTONS,OBC_APP_INFO} from "./openBikeControl";
import {ZWIFT_ASYNC,ZWIFT_RESPONSE,ZWIFT_WRITE} from "./zwiftProtocol";
// Devices that drop, restore and reconnect as real ones do (the 2026-10-05 review's cases), on fakes
// as deviceManager.test.ts builds them.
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
const managers:BleManager[]=[];
const managerFor=(devices:BluetoothDevice[])=>{const manager=new BleManager();managers.push(manager);const queue=[...devices];Object.defineProperty(navigator,"bluetooth",{configurable:true,value:{requestDevice:async()=>queue.shift(),getDevices:async()=>devices}});return {manager};};
function meter(id="Pedals"){const data=new Characteristic(),feature=new Characteristic();feature.value.setUint32(0,0,true);return {data,device:peripheral(id,new Map([[0x1818,new Map([[0x2a63,data],[0x2a65,feature]])]]))};}
function trainer(id="KICKR"){const data=new Characteristic(),feature=new Characteristic(),control=new Characteristic();feature.value.setUint32(0,(1<<14)|2,true);feature.value.setUint32(4,(1<<13)|8,true);return {data,control,device:peripheral(id,new Map([[0x1826,new Map([[0x2ad2,data],[0x2acc,feature],[0x2ad9,control]])]]))};}
function hrStrap(id="Strap"){const data=new Characteristic();return {data,device:peripheral(id,new Map([[0x180d,new Map([[0x2a37,data]])]]))};}
afterEach(async()=>{
  for(const manager of managers.splice(0))for(const device of manager.list())await manager.disconnect(device.id);
  useSensors.setState({devices:[],readings:{},sources:{power:null,cadence:null,hr:null,control:null},mode:"keyboard",pairing:null,status:"idle",error:null,resistance:"off",controlMode:"off",controlError:null,restoring:false,reconnecting:[],rideActive:false,controlLive:null});

  useSavedSetup.setState({devices:[],sources:{}});useControllers.setState({entries:{}});
});

test("a trainer back from a drop doesn't take the power a meter holds",async()=>{
  const t=trainer(),m=meter(),{manager}=managerFor([t.device,m.device]);
  await manager.requestAndConnect("power");await manager.requestAndConnect("power");
  expect(useSensors.getState().sources.power).toBe("Pedals");
  t.device.gatt!.disconnect();
  await Bun.sleep(1300);
  expect(useSensors.getState().devices.some(d=>d.id==="KICKR")).toBe(true);
  expect(useSensors.getState().sources.power).toBe("Pedals");
  expect(useSavedSetup.getState().sources.power).toBe("Pedals");
});

test("restoring, the trainer's power shows once it's back, while a strap left at home is still tried",async()=>{
  const t=trainer(),h=hrStrap(),first=managerFor([t.device,h.device]);
  await first.manager.requestAndConnect("control");await first.manager.requestAndConnect("hr");
  await first.manager.disconnect(t.device.id);await first.manager.disconnect(h.device.id);
  h.device.gatt!.connect=()=>new Promise((_,reject)=>setTimeout(()=>reject(new Error("Connection attempt failed")),6000));
  const {manager}=managerFor([t.device,h.device]);manager.autoRestore();
  await Bun.sleep(200);
  for(let i=0;i<8;i++){t.data.emit([0x44,0,0,0,180,0,240,0]);await Bun.sleep(250);}
  expect(selectedTelemetry().power).toBeDefined();
},10000);

test("a device whose connect never answers lets go after the time limit: the next one is tried",async()=>{
  const t=trainer(),h=hrStrap(),{manager}=managerFor([t.device,h.device]);manager.connectTimeoutMs=300;
  await manager.requestAndConnect("control");await manager.requestAndConnect("hr");
  let hrAttempts=0;const real=h.device.gatt!.connect;h.device.gatt!.connect=async()=>{hrAttempts++;return real();};
  t.device.gatt!.connect=()=>new Promise(()=>{});
  t.device.gatt!.disconnect();h.device.gatt!.disconnect();
  await Bun.sleep(2500);
  expect(hrAttempts).toBeGreaterThan(0);
  expect(useSensors.getState().devices.some(d=>d.id==="Strap")).toBe(true);
},10000);

test("Reconnect brings back the device that was the source, not the last one paired for the role",async()=>{
  const t=trainer(),m=meter(),{manager}=managerFor([t.device,m.device]);
  await manager.requestAndConnect("power");await manager.requestAndConnect("power");
  await manager.selectSource("power",t.device.id);
  await manager.reconnect("power");
  expect(manager.list().some(s=>s.id===t.device.id)).toBe(true);
  expect(useSensors.getState().sources.control).toBe(t.device.id);
});

test("a bridge's shift held doesn't run the gears away (its release can go missing)",async()=>{
  const data=new Characteristic(),info=new Characteristic();info.onWrite=()=>{};
  const device=peripheral("Bridge",new Map([[OBC_SERVICE,new Map([[OBC_BUTTONS,data],[OBC_APP_INFO,info]])]])),{manager}=managerFor([device]);
  useSensors.setState({gear:12,controlMode:"gears"});
  await manager.requestAndConnect("controller");
  data.emit([1,1,1]);
  await Bun.sleep(1500);
  expect(useSensors.getState().gear).toBeLessThanOrEqual(13);
  data.emit([1,1,0]);
});

test("restoring, a Click listed before the trainer doesn't keep the trainer waiting for its press",async()=>{
  const t=trainer(),notify=new Characteristic(),write=new Characteristic(),resp=new Characteristic();write.onWrite=()=>{};
  const click=peripheral("Zwift Click",new Map([[0xfc82,new Map([[ZWIFT_ASYNC,notify],[ZWIFT_WRITE,write],[ZWIFT_RESPONSE,resp]])]]));
  useSavedSetup.setState({devices:[{id:"Zwift Click",name:"Zwift Click",roles:["controller"]},{id:"KICKR",name:"KICKR",roles:["power","cadence","control"]}] as never,sources:{power:"KICKR",cadence:"KICKR",control:"KICKR"}});
  Object.defineProperty(navigator,"bluetooth",{configurable:true,value:{requestDevice:async()=>{throw new Error("no");},getDevices:async()=>[click,t.device]}});
  const m=new BleManager();managers.push(m);m.autoRestore();
  await Bun.sleep(1500);
  expect(useSensors.getState().devices.some(d=>d.id==="KICKR")).toBe(true);
  expect(useSensors.getState().restoring).toBe(false);
  notify.emit([0x23,8,0xff,0xef,0xff,0xff,15]);await Bun.sleep(300);
},10000);
test("a trainer ridden in another openpack tab isn't sent this tab's targets; once that tab lets go, it is",async()=>{
  // Web Locks as a browser shares them between tabs: one holder, waiters in turn, ifAvailable refused.
  type Hold=(lock:object|null)=>unknown;
  const held=new Set<string>(),waiters=new Map<string,(()=>void)[]>(),queue=(name:string)=>waiters.get(name)??waiters.set(name,[]).get(name)!;
  const locks={request:async(name:string,a:{ifAvailable?:boolean}|Hold,b?:Hold)=>{
    const opts=typeof a==="function"?{}:a,hold=(typeof a==="function"?a:b)!;
    if(held.has(name)){if(opts.ifAvailable)return hold(null);await new Promise<void>(go=>queue(name).push(go));}else held.add(name);
    // (A lock is let go a task after its holder is done, as Chrome does.)
    try{return await hold({name});}finally{await Bun.sleep(0);const next=queue(name).shift();if(next)next();else held.delete(name);}
  }};
  const was=Object.getOwnPropertyDescriptor(navigator,"locks");Object.defineProperty(navigator,"locks",{configurable:true,value:locks});
  try{
    let letGo=()=>{};const other=locks.request("openpack-trainer-control",{},()=>new Promise<void>(done=>{letGo=done;}));
    const b=trainer(),{manager}=managerFor([b.device]);await manager.requestAndConnect("power");b.data.emit([0x44,0,0,0,160,0,100,0]);
    const before=b.control.writes.length;
    await manager.configureControl("erg").catch(()=>{});
    expect(useSensors.getState().resistance).toBe("error");expect(useSensors.getState().controlError).toMatch(/another openpack tab/);
    await Bun.sleep(550);expect(b.control.writes.length).toBe(before);
    // Riding here meanwhile: when the other tab lets go, this ride takes the trainer by itself.
    await manager.beginRide().catch(()=>{});expect(useSensors.getState().resistance).toBe("error");
    letGo();await other;await Bun.sleep(600);
    expect(useSensors.getState().resistance).toBe("on");expect(b.control.writes.some(w=>w[0]===5)).toBe(true);expect(held.size).toBe(1);
    await manager.endRide();await Bun.sleep(5);expect(held.size).toBe(0);
  }finally{if(was)Object.defineProperty(navigator,"locks",was);else delete (navigator as {locks?:unknown}).locks;}
});
// A trainer that drops and doesn't come back in two minutes: the HUD keeps naming it (lost, with
// Reconnect) instead of going quiet, until it's paired again.
test("a device given up on stays named as lost until it's back",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);
  await manager.requestAndConnect("control");
  const gatt=(t.device as unknown as {gatt:{connect():Promise<unknown>}}).gatt,connect=gatt.connect,realNow=Date.now;
  gatt.connect=async()=>{throw new Error("asleep");};
  t.device.gatt!.disconnect();
  Date.now=()=>realNow()+121_000;
  try{await Bun.sleep(1300);}finally{Date.now=realNow;}
  expect(useSensors.getState().reconnecting).toEqual([]);
  expect(useSensors.getState().lost).toEqual([{id:"KICKR",name:"KICKR"}]);
  gatt.connect=connect;
  await manager.requestAndConnect("control",true); // Reconnect (the remembered trainer)
  expect(useSensors.getState().lost).toEqual([]);
});
// Reconnect pressed mid-ride for a strap that's asleep: the power meter, still connected, keeps
// showing its watts while the strap is tried (it was blanked until the loop reached it).
test("reconnecting the saved setup doesn't blank a power meter still connected",async()=>{
  const m=meter(),h=hrStrap(),first=managerFor([h.device,m.device]);
  await first.manager.requestAndConnect("hr");await first.manager.requestAndConnect("power");
  await first.manager.disconnect(h.device.id);
  h.device.gatt!.connect=()=>new Promise((_,reject)=>setTimeout(()=>reject(new Error("Connection attempt failed")),3000));
  const restoring=first.manager.restoreSetup().catch(()=>{});
  await Bun.sleep(100);
  m.data.emit([0,0,54,1]);
  expect(selectedTelemetry().power?.value).toBe(310);
  await restoring;
  expect(useSensors.getState().sources.power).toBe("Pedals");
},10000);

// Lost is by device (an unnamed one's names differ between the drop and the reconnect), and it goes
// when the rider lets the device go or rides on the keyboard, not left up for the session.
test("lost goes by device id, and with the keyboard or the ride's end",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);
  await manager.requestAndConnect("control");
  useSensors.setState({lost:[{id:"KICKR",name:"Your device"}]});
  t.device.gatt!.disconnect(); // dropped, and back in the background a second later
  await Bun.sleep(1300);
  expect(useSensors.getState().devices.some(d=>d.id==="KICKR")).toBe(true);
  expect(useSensors.getState().lost).toEqual([]);
  useSensors.setState({lost:[{id:"gone-trainer",name:"Old trainer"}]});
  await manager.setInputMode("keyboard");
  expect(useSensors.getState().lost).toEqual([]);
  useSensors.setState({lost:[{id:"gone-trainer",name:"Old trainer"}]});
  await manager.endRide();
  expect(useSensors.getState().lost).toEqual([]);
});

// Trainer control through what a ride meets (the 2026-10-11 review's cases): ride time on a clock of
// its own for the control and the readings, real timers left to the reconnects and retries.
const ftms=(rpm:number,watts:number)=>[0x44,0,0,0,(rpm*2)&255,(rpm*2)>>8,watts&255,watts>>8];
const ergSent=(c:Characteristic)=>{const w=c.writes.filter(b=>b[0]===5).at(-1);return w?new DataView(Uint8Array.from(w).buffer).getInt16(1,true):NaN;};
function rideClock(){const real=performance.now.bind(performance),clock={now:real(),restore(){Object.defineProperty(performance,"now",{configurable:true,value:real});}};Object.defineProperty(performance,"now",{configurable:true,value:()=>clock.now});return clock;}
function cadencePod(id="RPM pod"){const data=new Characteristic(),feature=new Characteristic();feature.value.setUint16(0,2,true);return {data,device:peripheral(id,new Map([[0x1816,new Map([[0x2a5b,data],[0x2a5c,feature]])]]))};}
const settle=async(until:()=>boolean,ms=5000)=>{for(let i=0;i<ms/100&&!until();i++)await Bun.sleep(100);};

test("a command the trainer refuses mid-ride: control is asked for again and comes back",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"erg",ergWatts:250});
  const clock=rideClock(),ride=async(s:number)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(90,250));manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(2);}};
  try{
    await manager.beginRide();await ride(4);expect(ergSent(t.control)).toBe(250);
    // One target answered "control not permitted" (code 5).
    let once=true;t.control.onWrite=b=>{const code=b[0]===5&&once?(once=false,5):1;setTimeout(()=>t.control.emit([128,b[0],code]),0);};
    await ride(2);expect(useSensors.getState().resistance).toBe("error");
    await settle(()=>useSensors.getState().resistance==="on");await ride(4);
    expect(useSensors.getState().resistance).toBe("on");expect(ergSent(t.control)).toBe(250);
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150});}
},10000);

test("back from a drop, a trainer still holding the old link's control refuses once: control comes back",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"erg",ergWatts:250});
  const clock=rideClock(),ride=async(s:number)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(90,250));manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(2);}};
  try{
    await manager.beginRide();await ride(4);
    let once=true;t.control.onWrite=b=>{const code=b[0]===0&&once?(once=false,5):1;setTimeout(()=>t.control.emit([128,b[0],code]),0);};
    (t.device as unknown as {gatt:{disconnect():void}}).gatt.disconnect();
    await settle(()=>useSensors.getState().resistance==="on",6000);await ride(4);
    expect(useSensors.getState().resistance).toBe("on");expect(ergSent(t.control)).toBe(250);
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150});}
},12000);

test("a trainer whose control never answers says what to do, not a reconnect that won't come",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"erg",ergWatts:200});t.control.onWrite=()=>{};
  try{
    await manager.beginRide().catch(()=>{});
    expect(useSensors.getState().controlError).toBe("Your trainer isn't answering control. Turn it off and on: it reconnects by itself.");
  }finally{await manager.endRide().catch(()=>{});useSensors.setState({controlPreference:"auto",ergWatts:150});}
},10000);

test("riding by heart rate: the hold goes on across a trainer's drop, and stands still while the ride is held",async()=>{
  const t=trainer(),h=hrStrap(),{manager}=managerFor([t.device,h.device]);
  await manager.requestAndConnect("control");await manager.requestAndConnect("hr");
  useSensors.setState({controlPreference:"erg",ergWatts:150,hrTarget:135});
  const clock=rideClock(),ride=async(s:number,hr:number,held=false,rpm=90)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(rpm,200));h.data.emit([0,hr]);manager.updateEnvironment({grade:0,held},clock.now);await Bun.sleep(1);}};
  try{
    await manager.beginRide();
    // Two minutes under the target: the hold climbs from 150 W.
    await ride(120,110);const climbed=ergSent(t.control);expect(climbed).toBeGreaterThan(190);
    (t.device as unknown as {gatt:{disconnect():void}}).gatt.disconnect();
    await settle(()=>useSensors.getState().resistance==="on");
    await ride(6,110);const back=ergSent(t.control);expect(back).toBeGreaterThanOrEqual(climbed);
    // Two minutes held (the menu up), spinning easy, the heart low: the hold waits.
    await ride(120,100,true,70);await ride(4,135);
    expect(ergSent(t.control)).toBeLessThanOrEqual(back+5);
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150,hrTarget:null});}
},15000);

test("ERG with a cadence pod gone quiet: the trainer's own cadence keeps the load on",async()=>{
  const t=trainer(),c=cadencePod(),{manager}=managerFor([t.device,c.device]);
  await manager.requestAndConnect("power");await manager.requestAndConnect("cadence");
  useSensors.setState({controlPreference:"erg",ergWatts:300});
  const clock=rideClock(),t0=clock.now;let pod=true;
  const ride=async(s:number)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(90,300));
    if(pod){const revs=Math.floor((clock.now-t0)/1000*1.5),at=Math.round(revs/1.5*1024)&0xffff;c.data.emit([2,revs&255,revs>>8,at&255,at>>8]);}
    manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(1);}};
  try{
    await manager.beginRide();await ride(8);expect(ergSent(t.control)).toBe(300);
    pod=false;await ride(8);
    expect(ergSent(t.control)).toBe(300);expect(useSensors.getState().controlLive?.reason).toBe("Holding target");
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150});}
});

test("ERG at 0 W says why: no load asked, or the ride on hold (no HUD status for it), 'pedal' only when pedalling would load it",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"erg",ergWatts:0});
  const clock=rideClock(),ride=async(s:number,held=false,rpm=90)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(rpm,rpm?120:0));manager.updateEnvironment({grade:0,held},clock.now);await Bun.sleep(2);}};
  const reason=()=>useSensors.getState().controlLive?.reason;
  try{
    await manager.beginRide();await ride(2);expect(reason()).toBe("No load");
    await ride(2,false,0);expect(reason()).toBe("No load");
    useSensors.setState({ergWatts:200});await ride(2,true);expect(reason()).toBe("Ride on hold");
    await ride(2,true,0);expect(reason()).toBe("Ride on hold");
    await ride(2,false,0);expect(reason()).toBe("Pedal to apply load");
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150});}
});

test("a trainer that refuses now and then (every 100 s) is asked again each time, not given up on",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"erg",ergWatts:250});
  const realNow=Date.now;let later=0;Date.now=()=>realNow()+later;
  const clock=rideClock(),ride=async(s:number)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(90,250));manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(2);}};
  try{
    await manager.beginRide();await ride(3);
    for(let k=0;k<3;k++){
      let once=true;t.control.onWrite=b=>{const code=b[0]===5&&once?(once=false,4):1;setTimeout(()=>t.control.emit([128,b[0],code]),0);};
      await ride(2);expect(useSensors.getState().resistance).toBe("error");
      await settle(()=>useSensors.getState().resistance==="on",6000);await ride(4);
      expect(useSensors.getState().resistance).toBe("on");expect(ergSent(t.control)).toBe(250);
      later+=100_000;
    }
  }finally{Date.now=realNow;clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150});}
},20000);

test("ERG with no cadence source and a trainer whose cadence reads 0 (no crank sensor): the load stays on",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  const clock=rideClock();
  try{
    t.data.emit(ftms(0,200));await manager.selectSource("cadence",null);
    useSensors.setState({controlPreference:"erg",ergWatts:200});await manager.beginRide();
    for(let i=0;i<16;i++){clock.now+=500;t.data.emit(ftms(0,200));manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(2);}
    expect(ergSent(t.control)).toBe(200);expect(useSensors.getState().controlLive?.reason).toBe("Holding target");
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150});}
});

test("riding by heart rate turned off and on again starts from the rider's watts, not the old hold's",async()=>{
  const t=trainer(),h=hrStrap(),{manager}=managerFor([t.device,h.device]);
  await manager.requestAndConnect("control");await manager.requestAndConnect("hr");
  useSensors.setState({controlPreference:"erg",ergWatts:150,hrTarget:135});
  const clock=rideClock(),ride=async(s:number,hr:number)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(90,200));h.data.emit([0,hr]);manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(1);}};
  try{
    await manager.beginRide();await ride(120,110);expect(ergSent(t.control)).toBeGreaterThan(190);
    await manager.configureControl("off",false);
    useSensors.getState().setControlTuning({hrTarget:null});useSensors.getState().setControlTuning({ergWatts:120});
    await ride(5,110);useSensors.getState().setControlTuning({hrTarget:135});
    await manager.configureControl("erg",false);await ride(12,135);
    expect(ergSent(t.control)).toBeLessThan(130);
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150,hrTarget:null});}
},15000);

/** An FTMS trainer that has lost the app's control (a reset, a drop on its side): every command but
 *  Request Control (0x00) is answered "control not permitted" (code 5) until it is asked again. */
function losesControl(c:Characteristic){
  const s={granted:true,lose(){s.granted=false;}};
  c.onWrite=b=>{if(b[0]===0)s.granted=true;const code=b[0]!==0&&!s.granted?5:1;setTimeout(()=>c.emit([128,b[0],code]),0);};
  return s;
}
test("a trainer that lost control refuses all but Request Control: control is back at the first retry, and the ride ends clean",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"erg",ergWatts:250});
  const clock=rideClock(),ride=async(s:number)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(90,250));manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(2);}};
  const control=losesControl(t.control);
  try{
    await manager.beginRide();await ride(3);
    control.lose();for(let i=0;i<10&&useSensors.getState().resistance==="on";i++)await ride(.5);
    expect(useSensors.getState().resistance).toBe("error");
    const refused=Date.now();await settle(()=>useSensors.getState().resistance==="on",9000);
    expect(Date.now()-refused).toBeLessThan(3000);await ride(4);expect(ergSent(t.control)).toBe(250);
    // Refused again, and the ride ends before the retry: no error left behind.
    control.lose();for(let i=0;i<10&&useSensors.getState().resistance==="on";i++)await ride(.5);
    expect(useSensors.getState().resistance).toBe("error");
    await manager.endRide();await Bun.sleep(1500);
    expect(useSensors.getState().resistance).toBe("off");expect(useSensors.getState().controlError).toBeNull();
  }finally{clock.restore();await manager.endRide().catch(()=>{});useSensors.setState({controlPreference:"auto",ergWatts:150,resistance:"off",controlError:null});}
},20000);

test("ERG on a trainer whose cadence reads 0 (no crank sensor), as a setup has it by default: the load stays on, not eased",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  const clock=rideClock();
  try{
    t.data.emit(ftms(0,200));
    useSensors.setState({controlPreference:"erg",ergWatts:200});await manager.beginRide();
    for(let i=0;i<16;i++){clock.now+=500;t.data.emit(ftms(0,200));manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(2);}
    expect(useSensors.getState().sources.cadence).toBe(t.device.id);
    expect(ergSent(t.control)).toBe(200);expect(useSensors.getState().controlLive?.reason).toBe("Holding target");
    // A real stop: no power, no load.
    for(let i=0;i<4;i++){clock.now+=500;t.data.emit(ftms(0,0));manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(2);}
    expect(ergSent(t.control)).toBe(0);
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150});}
});
test("ERG with a power meter gone quiet and the trainer standing in, its cadence 0 (no crank sensor): the load stays on",async()=>{
  const t=trainer(),m=meter(),{manager}=managerFor([m.device,t.device]);
  await manager.requestAndConnect("power");await manager.requestAndConnect("control");
  const clock=rideClock(),t0=clock.now;let meterOn=true;
  const ride=async(s:number)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(0,300));
    if(meterOn){const revs=Math.floor((clock.now-t0)/1000*1.5),at=Math.round(revs/1.5*1024)&0xffff;m.data.emit([32,0,300&255,300>>8,revs&255,revs>>8,at&255,at>>8]);}
    manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(1);}};
  try{
    await ride(2);await manager.selectSource("cadence",m.device.id);
    useSensors.setState({controlPreference:"erg",ergWatts:300});await manager.beginRide();await ride(6);
    expect(ergSent(t.control)).toBe(300);
    meterOn=false;await ride(8);
    expect(ergSent(t.control)).toBe(300);
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150});}
});
test("a target refused once (code 5, control still held), the ride ends before the retry: the trainer is let go to 0 W",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"erg",ergWatts:250});
  const clock=rideClock(),ride=async(s:number)=>{for(let i=0;i<s*2;i++){clock.now+=500;t.data.emit(ftms(90,250));manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(2);}};
  try{
    await manager.beginRide();await ride(3);
    let once=true;t.control.onWrite=b=>{const code=b[0]===5&&once?(once=false,5):1;setTimeout(()=>t.control.emit([128,b[0],code]),0);};
    for(let i=0;i<10&&useSensors.getState().resistance==="on";i++)await ride(.5);
    await manager.endRide();await Bun.sleep(50);
    expect(ergSent(t.control)).toBe(0);
  }finally{clock.restore();useSensors.setState({controlPreference:"auto",ergWatts:150});}
},10000);
test("ERG, the trainer's own cadence to 0 at a stop, its power a 3 s average: the load goes at once",async()=>{
  const t=trainer(),{manager}=managerFor([t.device]);await manager.requestAndConnect("power");
  useSensors.setState({controlPreference:"erg",ergWatts:250});
  const clock=rideClock(),t0=clock.now,watts:number[]=[];
  try{
    await manager.beginRide();
    for(let ms=250;ms<=10500;ms+=250){clock.now=t0+ms;const rpm=ms<10000?90:0;watts.push(rpm?250:0);if(watts.length>12)watts.shift();
      t.data.emit(ftms(rpm,Math.round(watts.reduce((a,b)=>a+b,0)/watts.length)));manager.updateEnvironment({grade:0},clock.now);await Bun.sleep(1);}
    expect(ergSent(t.control)).toBe(0);
  }finally{clock.restore();await manager.endRide();useSensors.setState({controlPreference:"auto",ergWatts:150});}
});
