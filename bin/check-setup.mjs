// Device setup end to end with simulated Bluetooth peripherals and gamepads (node bin/check-setup.mjs,
// or all suites: bun run e2e). A failed assertion ends the run as a failed check; the report goes to
// .test-artifacts/results/setup.json, screenshots to performance/.
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {base,chromium,GPU_ARGS,suite} from './e2e-lib.mjs';
const out=fileURLToPath(new URL('../performance/',import.meta.url)),{check,end}=suite('setup');
const browser=await (await chromium()).launch({headless:true,args:GPU_ARGS});
const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],checks=[],pass=label=>{checks.push(label);check(label,true);};
page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(20000);
await page.addInitScript(()=>{
  // A returning rider: the first-ride setup has its own check (e2e-free-ride).
  localStorage.setItem('op:onboarded','1');
  const OBC='d273f680-d548-419d-b9d1-fa0472345229',ZWIFT='00000001-19ca-4651-86e5-fa29dcdd09d1',requests=[],writes=[];
  class Char extends EventTarget{
    value=new DataView(new ArrayBuffer(8));started=false;properties={read:true,notify:true,indicate:true,write:true};
    constructor(id){super();this.id=id;}async startNotifications(){this.started=true;return this;}async stopNotifications(){this.started=false;return this;}async readValue(){return this.value;}
    async writeValueWithResponse(bytes){const data=[...bytes];writes.push({id:this.id,data});if(this.onWrite)this.onWrite(data);else setTimeout(()=>this.emit([128,data[0],1]),0);}
    emit(bytes){if(!this.started)return;this.value=new DataView(Uint8Array.from(bytes).buffer);this.dispatchEvent(new Event('characteristicvaluechanged'));}
  }
  class Device extends EventTarget{
    constructor(id,name,services){super();this.id=id;this.name=name;this.gatt={connected:false,connect:async()=>{this.gatt.connected=true;return this.gatt;},disconnect:()=>{if(!this.gatt.connected)return;this.gatt.connected=false;this.dispatchEvent(new Event('gattserverdisconnected'));},getPrimaryService:async id=>{const chars=services.get(id);if(!chars)throw new Error('Service absent');return {getCharacteristic:async key=>{const c=chars.get(key);if(!c)throw new Error('Characteristic absent');return c;}};}};}
  }
  const power=new Char('power'),pFeature=new Char('power-feature'),bike=new Char('bike'),feature=new Char('feature'),control=new Char('control'),hr=new Char('hr'),buttons=new Char('obc'),appInfo=new Char('app-info'),click=new Char('click'),response=new Char('response'),command=new Char('command');
  feature.value.setUint32(0,(1<<14)|2,true);feature.value.setUint32(4,(1<<13)|8,true);appInfo.onWrite=()=>{};command.onWrite=()=>{response.emit([82,105,100,101,79,110]);click.emit([0x37,8,1,16,1]);};
  const meter=new Device('meter','Independent power meter',new Map([[0x1818,new Map([[0x2a63,power],[0x2a65,pFeature]])]]));
  const trainer=new Device('trainer','Indoor trainer',new Map([[0x1826,new Map([[0x2ad2,bike],[0x2acc,feature],[0x2ad9,control]])]]));
  const heart=new Device('heart','Heart strap',new Map([[0x180d,new Map([[0x2a37,hr]])]]));
  const bridge=new Device('bridge','Local controller',new Map([[OBC,new Map([['d273f681-d548-419d-b9d1-fa0472345229',buttons],['d273f683-d548-419d-b9d1-fa0472345229',appInfo]])]]));
  const direct=new Device('click','Click controller',new Map([[ZWIFT,new Map([['00000002-19ca-4651-86e5-fa29dcdd09d1',click],['00000003-19ca-4651-86e5-fa29dcdd09d1',command],['00000004-19ca-4651-86e5-fa29dcdd09d1',response]])]]));
  const v2notify=new Char('v2-notify'),v2response=new Char('v2-response'),v2write=new Char('v2-write');v2write.onWrite=bytes=>{if(bytes.length===8){v2response.emit([82,105,100,101,79,110,2,3]);v2notify.emit([255,5,0,250,5,24,10,0]);v2notify.emit([255,5,0,234,5,24,10,0]);}else if(bytes[2]===16)v2notify.emit([0x23,8,255,255,255,255,15]);};
  const click2=new Device('click2','Zwift Click 2',new Map([[0xfc82,new Map([['00000002-19ca-4651-86e5-fa29dcdd09d1',v2notify],['00000003-19ca-4651-86e5-fa29dcdd09d1',v2write],['00000004-19ca-4651-86e5-fa29dcdd09d1',v2response]])]]));
  const v2RightNotify=new Char('v2-right-notify'),v2RightResponse=new Char('v2-right-response'),v2RightWrite=new Char('v2-right-write');v2RightWrite.onWrite=bytes=>{if(bytes.length===8)v2RightResponse.emit(bytes);else if(bytes[2]===16)v2RightNotify.emit([0x23,8,255,255,255,255,15]);};
  const click2Right=new Device('click2-right','Zwift Click 2 right',new Map([[0xfc82,new Map([['00000002-19ca-4651-86e5-fa29dcdd09d1',v2RightNotify],['00000003-19ca-4651-86e5-fa29dcdd09d1',v2RightWrite],['00000004-19ca-4651-86e5-fa29dcdd09d1',v2RightResponse]])]]));
  const test={requests,writes,meter,trainer,heart,bridge,direct,buttons,click,click2,click2Right,v2notify,v2RightNotify,nextController:null,power:310,cadence:90,bpm:147,stream:true,cancelNext:false,pads:[],
    send(){if(!test.stream)return;const p=new Uint8Array(4);new DataView(p.buffer).setInt16(2,test.power,true);if(meter.gatt.connected)power.emit(p);const b=new Uint8Array(8),v=new DataView(b.buffer);v.setUint16(0,0x44,true);v.setUint16(4,test.cadence*2,true);v.setInt16(6,240,true);if(trainer.gatt.connected)bike.emit(b);if(heart.gatt.connected)hr.emit([0,test.bpm]);},
    press(id){buttons.emit([1,id,1]);buttons.emit([1,id,0]);},
  };
  Object.defineProperty(navigator,'bluetooth',{configurable:true,value:{getDevices:async()=>[meter,trainer,heart,bridge,direct,click2,click2Right],requestDevice:async options=>{
    requests.push(options);if(test.cancelNext){test.cancelNext=false;throw new DOMException('Cancelled','NotFoundError');}
    const services=options.filters?.flatMap(f=>f.services??[])??[];
    if(test.nextController==='click2'||test.nextController==='click2-right'){
      const selected=test.nextController==='click2'?click2:click2Right;
      test.nextController=null;
      // Fixture has only manufacturer data in its advertisement. Its FC82
      // service is discovered after connection, not advertised to the chooser.
      if(!options.acceptAllDevices&&!options.filters?.some(f=>f.manufacturerData?.some(m=>m.companyIdentifier===0x094a&&m.dataPrefix?.[0]===0x0b)))throw new Error('Click 2 was excluded by the chooser filters');
      return selected;
    }
    if(test.nextController==='direct'){test.nextController=null;if(!options.acceptAllDevices&&!services.includes(ZWIFT))throw new Error('Native controller excluded by the chooser');return direct;}
    return options.acceptAllDevices?direct:services.includes(OBC)?bridge:services.includes(ZWIFT)?direct:services.includes(0x180d)?heart:services.includes(0x1818)?meter:trainer;
  }}});
  Object.defineProperty(navigator,'getGamepads',{configurable:true,value:()=>test.pads});window.__devices=test;window.__documentIdentity=String(Math.random());setInterval(()=>test.send(),250);
});
const tab=name=>page.getByRole('navigation',{name:'Device roles'}).getByRole('button',{name,exact:true});
/** The trainer's settings in a ride: Menu → Setup → Resistance. */
/** Out of the menu, back on its first tab (the menu reopens on the tab it was left on). */
const resumeRide=async()=>{await page.getByRole('dialog',{name:'Ride menu'}).waitFor();await page.getByRole('tab',{name:'Ride',exact:true}).click();await page.locator('.ride-menu-resume').click();};
const openResistance=async()=>{await page.keyboard.press('Escape');await page.getByRole('dialog',{name:'Ride menu'}).waitFor();await page.getByRole('tab',{name:'Setup'}).click();await page.getByRole('button',{name:/^Resistance/}).click();await page.getByLabel('Resistance mode',{exact:true}).waitFor();};
const pair=name=>page.getByRole('button',{name:new RegExp(`Pair ${name}$`)}).click();
const ready=async()=>{await page.waitForFunction(()=>!!window.__openpackProfile,null,{timeout:90000});await page.waitForSelector('.op-loading',{state:'detached',timeout:90000});};
const setRange=async(label,value)=>page.getByLabel(label,{exact:true}).evaluate((el,value)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,String(value));el.dispatchEvent(new Event('input',{bubbles:true}));},value);
try{
  await page.goto(base);await page.getByRole('region',{name:'Ride devices'}).waitFor();await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(800);
  assert.doesNotMatch(await page.getByRole('region',{name:'Ride devices'}).innerText(),/D500|Van Rysel|Connect before/);assert((await page.getByRole('region',{name:'Ride devices'}).boundingBox()).height<150);
  await page.screenshot({path:`${out}/setup-landing-desktop.png`});
  await page.getByRole('button',{name:'Configure',exact:false}).click();await page.getByRole('dialog',{name:'Ride setup'}).waitFor();assert(await page.evaluate(()=>document.getElementById('root').inert));
  await page.screenshot({path:`${out}/setup-empty-desktop.png`});await page.keyboard.press('Escape');assert.equal(await page.locator('[role=dialog]').count(),0);assert.equal(await page.evaluate(()=>document.getElementById('root').inert),false);pass('compact neutral overview; modal traps focus and Escape restores it');
  await page.getByRole('button',{name:/^Power:.*Manage$/}).click();await page.evaluate(()=>window.__devices.cancelNext=true);await pair('power');await page.waitForTimeout(50);await pair('power');await page.locator('[data-device-id="meter"]').waitFor();
  await tab('Heart').click();await pair('heart rate');await page.locator('[data-device-id="heart"]').waitFor();
  await tab('Resistance').click();await pair('trainer control');await page.locator('[data-device-id="trainer"]').waitFor();assert.equal(await page.evaluate(()=>window.__devices.writes.filter(w=>w.id==='control').length),0);
  assert.equal(await page.getByLabel('Resistance mode',{exact:true}).inputValue(),'auto');
  await page.getByLabel('Resistance mode',{exact:true}).selectOption('erg');await page.waitForFunction(()=>window.__devices.writes.some(w=>w.id==='control'&&w.data[0]===5&&w.data[1]>0));
  await page.getByText('Command acknowledged by trainer',{exact:false}).waitFor();
  const autoAt=await page.evaluate(()=>window.__devices.writes.length);await page.getByLabel('Resistance mode',{exact:true}).selectOption('auto');await page.waitForTimeout(1500);
  // No load (a target over 0 W, or a road with grade or wind) asked of the trainer once in Auto.
  assert.deepEqual(await page.evaluate(m=>window.__devices.writes.slice(m).filter(w=>w.id==='control'&&((w.data[0]===5&&(w.data[1]||w.data[2]))||(w.data[0]===17&&(w.data[1]||w.data[2]||w.data[3]||w.data[4])))).map(w=>w.data),autoAt),[]);
  await page.evaluate(()=>window.__devices.writes.length=0);
  pass('explicit resistance works on the setup screen; Auto stays ready until a ride starts');
  await page.getByRole('button',{name:'Start resistance now',exact:true}).click();await page.locator('.device-gears').waitFor();
  const autoGear=()=>page.locator('.device-gears b').innerText().then(Number),initialAutoGear=await autoGear();
  assert.match(await page.locator('.device-gears').innerText(),/AUTO GEAR/);
  await page.evaluate(()=>{window.__devices.cadence=130;window.__devices.send();});
  await page.waitForFunction(gear=>Number(document.querySelector('.device-gears b')?.textContent)>gear,initialAutoGear,{timeout:8000});
  await page.getByRole('button',{name:'Shift down',exact:true}).click();const heldAutoGear=await autoGear();
  await page.waitForTimeout(3000);assert.equal(await autoGear(),heldAutoGear);assert.match(await page.locator('.control-live').innerText(),/manual hold/);
  await page.evaluate(()=>{window.__devices.cadence=0;window.__devices.send();});
  await page.waitForFunction(()=>{const last=window.__devices.writes.filter(w=>w.id==='control').at(-1)?.data;return last?.[0]===5&&last[1]===0&&last[2]===0;});
  await page.screenshot({path:`${out}/setup-auto-gears.png`});
  await page.getByRole('button',{name:'Release trainer load',exact:true}).click();await page.getByLabel('Resistance mode',{exact:true}).selectOption('auto');
  await page.evaluate(()=>{window.__devices.cadence=90;window.__devices.send();window.__devices.writes.length=0;});
  pass('Auto shifts at sustained high cadence without controllers; a manual shift holds, and stopping releases the acknowledged load');
  await tab('Power').click();assert.equal(await page.locator('[data-device-id="meter"] [aria-pressed]').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('[data-device-id="trainer"] [aria-pressed]').getAttribute('aria-pressed'),'false');
  for(let i=0;i<12;i++){await page.waitForTimeout(95);assert.doesNotMatch(await page.locator('.device-source-list').innerText(),/Signal lost/);}
  await page.screenshot({path:`${out}/setup-power-desktop.png`});pass('independent power meter drives power; different FTMS device supplies cadence/control; pairing sends no control commands; fresh readouts do not flicker stale');
  await tab('Controls').click();assert.equal(await page.getByLabel('Controller connection',{exact:true}).inputValue(),'auto');
  await page.getByText('Blue blinking means ready to pair',{exact:false}).waitFor();await page.screenshot({path:`${out}/setup-controller-discovery.png`});
  await page.evaluate(()=>window.__devices.nextController='click2');await pair('controller');await page.locator('[data-device-id="click2"]').waitFor();assert(await page.evaluate(()=>window.__devices.trainer.gatt.connected));
  assert.deepEqual(await page.evaluate(()=>window.__devices.writes.filter(w=>w.id==='v2-write').slice(0,3).map(w=>w.data)),[[82,105,100,101,79,110,2,3],[0,8,0],[0,8,16]]);
  await page.evaluate(()=>window.__devices.v2notify.emit([0x23,8,255,223,255,255,15]));await page.waitForFunction(()=>document.querySelector('[data-controller-button=plus]')?.dataset.pressed==='true');await page.evaluate(()=>window.__devices.v2notify.emit([0x23,8,255,255,255,255,15]));
  await page.getByLabel('Controller connection',{exact:true}).selectOption('click2');await page.evaluate(()=>window.__devices.nextController='click2-right');await pair('controller');await page.locator('[data-device-id="click2-right"]').waitFor();
  pass('native Click 2 survives real-captured vendor-status prefixes and verifies button input; both pods pair while trainer remains connected');
  const gearBeforeTest=await page.evaluate(()=>JSON.parse(localStorage.getItem('op:rideControl')??'{}').gear??12);
  await page.getByRole('button',{name:'Start input-only test',exact:true}).click();
  await page.evaluate(()=>{window.__devices.v2notify.emit([0x23,8,223,223,255,255,15]);window.__devices.v2notify.emit([0x23,8,255,255,255,255,15]);});
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('op:rideControl')??'{}').gear??12),gearBeforeTest);assert(await page.getByRole('dialog',{name:'Ride setup'}).isVisible());
  await page.evaluate(()=>{window.__devices.v2notify.emit([0x23,8,191,255,255,255,15]);window.__devices.v2notify.emit([0x23,8,255,255,255,255,15]);});await page.getByRole('button',{name:'Start input-only test',exact:true}).waitFor();
  pass('input-only test highlights buttons without shifts/menu activation, and Y exits testing');
  await page.getByLabel('Controller connection',{exact:true}).selectOption('auto');await pair('controller');await page.locator('[data-device-id="bridge"]').waitFor();await page.evaluate(()=>window.__devices.press(1));
  await page.locator('.device-mapping > summary').click();assert.match(await page.locator('.device-mapping > summary').innerText(),/shift up/i);
  // The riding actions show what each is bound to; every button's own dropdown is one level down.
  assert.match(await page.locator('.binding-row',{hasText:'Shift harder'}).innerText(),/Bridge · shift up/);await page.locator('.device-mapping-all > summary').click();
  await page.getByLabel('Map bridge shift-up',{exact:true}).selectOption('celebrate');await page.evaluate(()=>window.__devices.press(1));assert.match(await page.locator('.device-mapping > summary').innerText(),/celebrate/i);await page.getByLabel('Map bridge shift-up',{exact:true}).selectOption('shift-up');await page.getByLabel('Map a',{exact:true}).selectOption('shift-up');await page.locator('.device-mapping > summary').click();
  assert.doesNotMatch(await page.getByRole('dialog').innerText(),/openbike|bikecontrol/i);
  await page.screenshot({path:`${out}/setup-controller-desktop.png`});pass('generic controller capability discovery, delta buttons and saved remapping');
  await page.evaluate(()=>window.__devices.nextController='direct');await pair('controller');await page.locator('[data-device-id="click"]').waitFor();
  await page.getByRole('button',{name:'Search all Bluetooth devices',exact:true}).click();assert(await page.evaluate(()=>window.__devices.requests.at(-1).acceptAllDevices));
  await page.getByLabel('Controller connection',{exact:true}).selectOption('gamepad');await page.getByRole('button',{name:'Enable gamepad',exact:true}).click();await page.evaluate(()=>window.__devices.pads=[{index:0,id:'Standard test gamepad',mapping:'standard',connected:true,axes:[0,0],buttons:Array.from({length:16},()=>({pressed:false,value:0}))}]);await page.getByRole('button',{name:'Disconnect Standard test gamepad',exact:true}).waitFor();await page.evaluate(()=>window.__devices.pads=[]);await page.getByRole('button',{name:'Disconnect Standard test gamepad',exact:true}).waitFor({state:'detached'});pass('direct Click handshake and standard gamepad discovery/removal');
  await page.getByRole('button',{name:'Close setup',exact:true}).click();await page.getByRole('button',{name:'Power: 310 W. Manage',exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:`${out}/setup-landing-mobile.png`});
  await page.getByRole('button',{name:/^Power:.*Manage$/}).click();await page.screenshot({path:`${out}/setup-power-mobile.png`});assert.equal(await page.getByRole('dialog').evaluate(el=>el.scrollWidth>el.clientWidth),false);
  await page.getByRole('button',{name:'Close setup',exact:true}).click();await page.setViewportSize({width:1440,height:1000});pass('390px overview/dialog fit without horizontal overflow');
  // The saved setup comes back by itself after a reload: no chooser, no Reconnect press, no load.
  await page.reload();await page.getByRole('button',{name:'Configure',exact:false}).click();await page.locator('[data-device-id="meter"]').waitFor();await page.waitForFunction(()=>window.__devices.direct.gatt.connected);await page.waitForTimeout(400);
  assert.equal(await page.getByRole('button',{name:'Reconnect saved setup',exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>window.__devices.requests.length),0);assert.equal(await page.evaluate(()=>window.__devices.writes.filter(w=>w.id==='control').length),0);await page.getByRole('button',{name:'Close setup',exact:true}).click();pass('saved setup restores browser-granted devices and role choices by itself after reload, with resistance off');
  const identity=await page.evaluate(()=>window.__documentIdentity);await page.getByRole('button',{name:'START RIDING',exact:false}).click();await page.waitForURL(/map=/);assert.equal(await page.evaluate(()=>window.__documentIdentity),identity);
  await page.evaluate(()=>{const url=new URL(location.href);url.searchParams.set('profile','1');history.replaceState(null,'',url);dispatchEvent(new PopStateEvent('popstate'));});await ready();
  // The trainer speaks up only when it needs the rider; riding normally, its settings are in Menu → Setup.
  // Auto gears look after themselves: no gear on the HUD (shown only to a rider who chose to shift).
  await page.waitForFunction(()=>window.__devices.writes.some(w=>w.id==='control'&&w.data[0]===5&&(w.data[1]||w.data[2])));assert.equal(await page.locator('.hud-resistance').count(),0);assert.equal(await page.locator('.hud-gears').count(),0);pass('Auto negotiates and starts smart-gear resistance on entering the ride, no gear on the HUD');
  const poses=[];for(let i=0;i<6;i++){await page.waitForTimeout(140);poses.push(await page.evaluate(()=>window.__openpackProfile.riderPose()));}assert(poses.every(p=>p.power===310&&Math.abs(p.cadence-90)<1));assert(poses.some(p=>Math.hypot(...p.points.footl.map((n,i)=>n-poses[0].points.footl[i]))>.1));pass('paired setup survives page navigation; selected measured power and cadence move actual foot bones');
  await openResistance();
  await page.getByLabel('Resistance mode',{exact:true}).selectOption('route');
  await page.screenshot({path:`${out}/ride-resistance-desktop.png`});
  // Back from the settings to the menu, and on with the ride: the route's grade and wind reach the trainer.
  await page.keyboard.press('Escape');await resumeRide();
  await page.waitForFunction(()=>window.__devices.writes.some(w=>w.id==='control'&&w.data[0]===17&&(w.data[1]||w.data[2])));
  // Pausing gives the trainer a flat, still road (no grade, no wind) until the ride resumes.
  const flatSim=m=>window.__devices.writes.slice(m).some(w=>w.id==='control'&&w.data[0]===17&&!w.data[1]&&!w.data[2]&&!w.data[3]&&!w.data[4]);
  await page.keyboard.press('Escape');await page.getByRole('dialog',{name:'Ride menu'}).waitFor();
  const pausedAt=await page.evaluate(()=>window.__devices.writes.length);await page.waitForFunction(flatSim,pausedAt,{timeout:8000});
  await page.locator('.ride-menu-resume').click();const resumedAt=await page.evaluate(()=>window.__devices.writes.length);
  await page.waitForFunction(m=>window.__devices.writes.slice(m).some(w=>w.id==='control'&&w.data[0]===17&&(w.data[1]||w.data[2])),resumedAt,{timeout:8000});
  pass('pausing the ride eases the trainer to a flat, still road; resuming brings the route back');
  await openResistance();
  await page.getByLabel('Resistance mode',{exact:true}).focus();await page.evaluate(()=>window.__devices.press(19));await page.waitForFunction(()=>document.querySelector('[aria-label="Resistance mode"]').value==='erg');
  const watts=Number(await page.getByLabel('ERG target power',{exact:true}).inputValue());await page.evaluate(()=>window.__devices.press(1));assert.equal(Number(await page.getByLabel('ERG target power',{exact:true}).inputValue()),watts+5);
  // Hill feel and the wind toggle are a simulation's (Follow route); virtual gears ride the real road, and don't show them.
  await page.getByLabel('Resistance mode',{exact:true}).selectOption('route');await setRange('Hill feel',.4);await page.getByLabel('Hill feel',{exact:true}).focus();
  await page.evaluate(()=>window.__devices.buttons.emit([1,19,1]));await page.waitForFunction(()=>Number(document.querySelector('[aria-label="Hill feel"]').value)>=.5,null,{timeout:3000});await page.evaluate(()=>window.__devices.buttons.emit([1,19,0]));
  await page.getByLabel('Resistance mode',{exact:true}).selectOption('gears');assert.equal(await page.getByLabel('Hill feel',{exact:true}).count(),0);assert.equal(await page.getByText('Feel headwinds and tailwinds').count(),0);
  await page.setViewportSize({width:390,height:844});assert.equal(await page.getByRole('dialog').evaluate(el=>el.scrollWidth>el.clientWidth),false);await page.screenshot({path:`${out}/ride-resistance-mobile.png`});await page.setViewportSize({width:1440,height:1000});
  await page.getByRole('button',{name:'Close setup',exact:true}).click();await resumeRide();pass('route mode sends nonzero wind; controllers adjust mode, ERG watts and held-arrow sliders with visible focus');
  // A controller shift is a new gear on the HUD and a new smart-gear load on the trainer.
  const loadNow=m=>{const d=window.__devices.writes.slice(0,m).filter(w=>w.id==='control'&&w.data[0]===5).at(-1)?.data;return d?d[1]|d[2]<<8:null;};
  const shiftAt=await page.evaluate(()=>window.__devices.writes.length),loadBefore=await page.evaluate(loadNow,shiftAt);
  const before=await page.locator('.hud-gears').innerText();await page.evaluate(()=>window.__devices.press(1));await page.waitForTimeout(100);assert.notEqual(await page.locator('.hud-gears').innerText(),before);
  await page.waitForFunction(([m,was])=>window.__devices.writes.slice(m).some(w=>w.id==='control'&&w.data[0]===5&&(w.data[1]|w.data[2]<<8)!==was),[shiftAt,loadBefore],{timeout:4000});
  const gearBefore=Number(await page.locator('.hud-gears').getAttribute('data-gear'));
  await page.evaluate(()=>{for(const c of [window.__devices.v2notify,window.__devices.v2RightNotify])c.emit([0x23,8,255,223,255,255,15]);});await page.waitForTimeout(100);
  assert.equal(Number(await page.locator('.hud-gears').getAttribute('data-gear')),gearBefore+1);await page.evaluate(()=>{for(const c of [window.__devices.v2notify,window.__devices.v2RightNotify])c.emit([0x23,8,255,255,255,255,15]);});
  pass('a controller shift changes the trainer\'s smart-gear load; a mirrored Click 2 press produces exactly one virtual shift');
  const gearBeforeClick=Number(await page.locator('.hud-gears').getAttribute('data-gear'));
  await page.evaluate(()=>{window.__devices.click.emit([0x37,8,0,16,1]);window.__devices.click.emit([0x37,8,1,16,1]);});await page.waitForTimeout(100);
  assert.equal(Number(await page.locator('.hud-gears').getAttribute('data-gear')),gearBeforeClick+1);
  await page.evaluate(()=>window.__devices.buttons.emit([1,24,1]));await page.waitForTimeout(1500);const steered=await page.evaluate(()=>window.__openpackProfile.riderPose());assert(steered.rightOfCentre<-.1,JSON.stringify(steered));await page.evaluate(()=>window.__devices.buttons.emit([1,24,0,26,51]));await page.waitForTimeout(200);assert((await page.evaluate(()=>window.__openpackProfile.riderPose())).brake>=.49);await page.evaluate(()=>window.__devices.buttons.emit([1,26,0]));
  assert.equal((await page.evaluate(()=>window.__openpackProfile.riderPose())).power,310);pass('a Click v1 press shifts once; steering/brake affects the rider without changing measured watts');
  await page.evaluate(()=>window.__devices.buttons.emit([1,1,1,48,1,20,1]));await page.evaluate(()=>window.__devices.buttons.emit([1,1,0,48,0,20,0]));assert.equal(await page.getByRole('dialog').count(),0);
  await page.evaluate(()=>window.__devices.press(22));await page.getByRole('dialog',{name:'Ride menu'}).waitFor();await page.screenshot({path:`${out}/ride-menu-desktop.png`});
  // The menu's tabs by controller: down from Resume to the open tab, right across the tabs (each
  // opens as it's reached), down into Setup's tiles.
  const focused=()=>page.locator('[data-controller-focus=true]').innerText();
  await page.evaluate(()=>window.__devices.press(17));assert.match(await focused(),/^Ride$/i);
  await page.evaluate(()=>window.__devices.press(19));assert.match(await focused(),/^Workout$/i);
  // (Boards: on a route with timed segments.)
  await page.evaluate(()=>window.__devices.press(19));if(/^Boards$/i.test(await focused()))await page.evaluate(()=>window.__devices.press(19));assert.match(await focused(),/^Setup$/i);
  await page.getByRole('tab',{name:'Setup',selected:true}).waitFor();
  await page.evaluate(()=>window.__devices.press(17));assert.match(await focused(),/Sensors & power|Resistance|Controllers/i);
  await page.evaluate(()=>window.__devices.press(18));await page.evaluate(()=>window.__devices.press(18));assert.match(await focused(),/Sensors & power/i);
  await page.evaluate(()=>window.__devices.press(19));assert.match(await focused(),/Resistance/i);
  const gearBeforeConfirm=await page.locator('.hud-gears').innerText();await page.evaluate(()=>{window.__devices.v2notify.emit([0x23,8,239,255,255,255,15]);window.__devices.v2notify.emit([0x23,8,255,255,255,255,15]);});await page.getByRole('heading',{name:'Trainer control',exact:true}).waitFor();assert.equal(await page.locator('.hud-gears').innerText(),gearBeforeConfirm);
  pass('A remains confirm in menus even when its riding action is remapped to shifting');
  await page.evaluate(()=>window.__devices.press(21));await page.getByRole('dialog',{name:'Ride menu'}).waitFor();await page.evaluate(()=>window.__devices.press(21));await page.getByRole('dialog').waitFor({state:'detached'});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:`${out}/ride-hud-mobile.png`});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.evaluate(()=>window.__devices.press(22));await page.getByRole('dialog',{name:'Ride menu'}).waitFor();await page.screenshot({path:`${out}/ride-menu-mobile.png`});await page.evaluate(()=>window.__devices.press(21));await page.getByRole('dialog').waitFor({state:'detached'});await page.setViewportSize({width:1440,height:1000});
  await page.screenshot({path:`${out}/setup-in-game.png`});pass('controller-operated ride menu, spatial navigation, confirm/back and responsive HUD; multi-action shifts do not activate hidden menus');
  await page.evaluate(()=>window.__devices.stream=false);await page.waitForTimeout(4000);assert.equal((await page.evaluate(()=>window.__openpackProfile.riderPose())).power,0);await page.evaluate(()=>{window.__devices.stream=true;window.__devices.meter.gatt.disconnect();});await page.waitForTimeout(400);assert.equal((await page.evaluate(()=>window.__openpackProfile.riderPose())).power,0);pass('stale/disconnected selected meter cannot retain watts or silently fall back to trainer power');
  await page.evaluate(()=>{history.pushState(null,'','/play');dispatchEvent(new PopStateEvent('popstate'));});await page.getByRole('button',{name:'Custom route',exact:false}).click();await page.getByRole('dialog',{name:'Custom route'}).waitFor();
  // The workshop opens on its map (Draw on a map); the procedural loop is its second tab.
  await page.getByRole('tab',{name:'Build a loop'}).click();
  await page.getByLabel('Custom route name',{exact:true}).fill('Setup test loop');await setRange('Custom route distance',5);await setRange('Custom route hills',.2);await page.getByLabel('Custom route seed',{exact:true}).fill('12345');await page.screenshot({path:`${out}/setup-custom-route-desktop.png`});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:`${out}/setup-custom-route-mobile.png`});assert.equal(await page.getByRole('dialog').evaluate(el=>el.scrollWidth>el.clientWidth),false);await page.setViewportSize({width:1440,height:1000});
  await page.route('**/api/routes/custom',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:'Temporary route builder outage'})}),{times:1});await page.getByRole('button',{name:'Create & ride',exact:true}).click();await page.getByRole('alert').filter({hasText:'Temporary route builder outage'}).waitFor();
  await page.getByRole('button',{name:'Create & ride',exact:true}).click();await page.waitForURL(/map=route_/);const id=new URL(page.url()).searchParams.get('map'),response=await (await page.request.get(`${base}/api/maps/${id}`)).json();assert(Math.abs(response.map.length-5000)<5);assert.equal(response.map.meta.custom.seed,12345);assert.equal(response.map.closed,true);assert.equal(await page.evaluate(()=>window.__documentIdentity),identity);
  await page.locator('.hud-help').waitFor({timeout:90000});await page.evaluate(()=>{history.pushState(null,'','/play');dispatchEvent(new PopStateEvent('popstate'));});await page.locator('.op-rail-row').filter({hasText:'Setup test loop'}).waitFor();pass('Custom route lives beside presets, survives save failure, generates the requested loop and returns as a saved route');
  assert.deepEqual(errors,[]);const report={status:'PASS',hardware:'Simulated Bluetooth and gamepad peripherals; physical compatibility not certified',checks,errors};await writeFile(`${out}/setup-browser.json`,JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}catch(error){await page.screenshot({path:`${out}/setup-failure.png`}).catch(()=>{});console.log(JSON.stringify({error:String(error),checks,errors,text:await page.locator('body').innerText()},null,2));check('setup: ran to the end',false,String(error?.message??error).split('\n')[0]);}finally{await browser.close();}
await end();
