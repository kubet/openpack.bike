import {afterAll,expect,jest,test} from "bun:test";

// Riders on one computer: a session the rider riding now didn't start is ended at load.
class MemoryStorage {
  map=new Map<string,string>();
  get length(){return this.map.size;}
  key(i:number){return [...this.map.keys()][i]??null;}
  getItem(k:string){return this.map.get(k)??null;}
  setItem(k:string,v:string){this.map.set(k,String(v));}
  removeItem(k:string){this.map.delete(k);}
}
const store=new MemoryStorage(),original={storage:Object.getOwnPropertyDescriptor(globalThis,"localStorage"),fetch:globalThis.fetch};
Object.defineProperty(globalThis,"localStorage",{configurable:true,value:store});
afterAll(()=>{if(original.storage)Object.defineProperty(globalThis,"localStorage",original.storage);else delete (globalThis as {localStorage?:unknown}).localStorage;globalThis.fetch=original.fetch;});
const calls:string[]=[];
globalThis.fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
  const path=String(input);calls.push(`${init?.method??"GET"} ${path}`);
  if(path.endsWith("/session"))return new Response(JSON.stringify({user:{id:"u-ana",email:"a@x",name:"Ana",tier:"free",friendCode:"X",createdAt:0},plan:{},totals:{},progress:{}}),{status:200});
  if(path.endsWith("/auth/logout"))return new Response(null,{status:204});
  return new Response(JSON.stringify({preferences:{},version:1}),{status:200});
}) as typeof fetch;
// The app's store listens on window: this runs outside a page.
const hadWindow="window" in globalThis;if(!hadWindow)Object.defineProperty(globalThis,"window",{configurable:true,value:globalThis});
afterAll(()=>{if(!hadWindow)delete (globalThis as {window?:unknown}).window;});
const {api,refreshAccount,refreshAccountUntilReached,rideSummary,syncRide,useAccount}=await import("./account");

test("the browser's session signs it in, whatever an earlier version left in storage",async()=>{
  // Earlier versions bound a session to one of several riders on the computer ("op:account").
  store.setItem("op:account","u-ben");calls.length=0;
  await refreshAccount();
  expect(calls).not.toContain("POST /api/v1/auth/logout");expect(useAccount.getState().status).toBe("signedIn");expect(useAccount.getState().user?.id).toBe("u-ana");
});

test("signed in, the routes the account rode whole on any device are ticked here too",async()=>{
  const real=globalThis.fetch;
  globalThis.fetch=(async()=>new Response(JSON.stringify({user:{id:"u-ana",email:"a@x",name:"Ana",tier:"free",friendCode:"X",createdAt:0},plan:{},totals:{},progress:{},routes:[{map:"summit_road",at:1790000000000,xp:2266}]}),{status:200})) as unknown as typeof fetch;
  try{await refreshAccount();}finally{globalThis.fetch=real;}
  expect(JSON.parse(store.getItem("op:badges")??"{}")).toEqual({summit_road:1790000000000});
  expect("routes" in useAccount.getState()).toBe(false);
});

test("an answer cut off mid-way (iOS Safari, a tab sent away) reads as no connection, not a crash",async()=>{
  const real=globalThis.fetch;
  globalThis.fetch=(async()=>new Response('{"user":{"id":"u-',{status:200})) as unknown as typeof fetch;
  try{await refreshAccount();}finally{globalThis.fetch=real;}
  expect(useAccount.getState().status).toBe("offline");
});

test("a finished ride goes to the rider's apps when ridden on a trainer or power meter; one on the keyboard alone stays in the account",async()=>{
  const real=globalThis.fetch,finals:(string|null)[]=[];
  globalThis.fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
    if(String(input).endsWith("/me/rides")&&init?.method==="POST")finals.push((init.body as FormData).get("final") as string|null);
    return new Response(JSON.stringify({ride:{},totals:{},progress:{}}),{status:200});
  }) as unknown as typeof fetch;
  useAccount.setState({status:"signedIn"});
  const ride=(src:"t"|"k")=>({id:`r-${src}`,map:"harbour_crit",title:"Harbour Crit",events:[],stats:{distance:20,time:2,climb:0,energy:400,maxSpeed:10,laps:0,bestLapMs:0},
    samples:[0,1,2].map(i=>({t:1790000000000+i*1000,d:i*10,alt:0,v:10,s:i*10,sp:200,src,...(src==="t"?{p:200}:{})}))}) as unknown as Parameters<typeof syncRide>[0];
  try{await syncRide(ride("t"),true);await syncRide(ride("k"),true);}finally{globalThis.fetch=real;}
  expect(finals).toEqual(["1",null]);
});

test("a finished ride whose seconds the server was too busy to read isn't done: sent again with them later",async()=>{
  const real=globalThis.fetch;let busy=true;
  globalThis.fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
    const analysis=String(input).endsWith("/me/rides")&&init?.method==="POST"&&busy?"Busy: the analysis comes with the ride's next save.":true;
    return new Response(JSON.stringify({ride:{},analysis,totals:{},progress:{}}),{status:200});
  }) as unknown as typeof fetch;
  useAccount.setState({status:"signedIn"});
  const ride={id:"r-busy",map:"harbour_crit",title:"Harbour Crit",events:[],stats:{distance:20,time:2,climb:0,energy:400,maxSpeed:10,laps:0,bestLapMs:0},
    samples:[0,1,2].map(i=>({t:1790000000000+i*1000,d:i*10,alt:0,v:10,s:i*10,g:0,sp:200,src:"t",p:200}))} as unknown as Parameters<typeof syncRide>[0];
  try{
    expect(await syncRide(ride,true)).toStartWith("Busy");
    // An autosave (not final) busy is fine: the next save brings its seconds.
    expect(await syncRide(ride)).toBeNull();
    busy=false;
    expect(await syncRide(ride,true)).toBeNull();
  }finally{globalThis.fetch=real;}
});

test("a ride's line in the account carries its energy in kilojoules, as the server checks it",()=>{
  // An hour at 200 W: 720 kJ. The ride counts joules: sent as they were (720000), past the server's
  // 20000 kJ limit, every ride longer than about 100 s at 200 W was refused.
  const ride={id:"r1",map:"alpine_loop",title:"Alpine loop",samples:[{t:1790000000000,d:0,alt:0,v:0,s:0},{t:1790000001000,d:8,alt:0,v:8,s:8}],events:[],
    stats:{distance:30000,time:3600,climb:420,energy:720000.4,maxSpeed:14,laps:2,bestLapMs:0}} as unknown as Parameters<typeof rideSummary>[0];
  // With the rider's UTC offset as it began (their week for the streak).
  expect(rideSummary(ride)).toEqual({clientId:"r1",routeKey:"alpine_loop",routeName:"Alpine loop",startedAt:1790000000000,tzOffsetMin:-new Date(1790000000000).getTimezoneOffset(),movingSeconds:3600,distanceMeters:30000,climbMeters:420,energyKilojoules:720,laps:2});
});

test("an FTP set to 200 W, the default's number, is set: the power zone shows from it",async()=>{
  const {useGame}=await import("./store");
  store.removeItem("op:ftp");useGame.setState({myFtp:200,myFtpSet:false});
  useGame.getState().setFtp(200);
  expect(useGame.getState().myFtpSet).toBe(true);expect(store.getItem("op:ftp")).toBe("200");
});

test("a setting cleared on one device is cleared on the rider's others, and age and sex both come in on a new device",async()=>{
  const {useGame}=await import("./store");
  const real=globalThis.fetch,puts:Record<string,string>[]=[];
  let server:{preferences:Record<string,string>;version:number}={preferences:{"op:age":"35","op:sex":"female","op:hrMax":"","op:pacer":"none"},version:3};
  globalThis.fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
    const path=String(input);
    if(path.endsWith("/session"))return new Response(JSON.stringify({user:{id:"u-ana",email:"a@x",name:"Ana",tier:"free",friendCode:"X",createdAt:0},plan:{},totals:{},progress:{}}),{status:200});
    if(path.endsWith("/me/preferences")&&init?.method==="PUT"){const b=JSON.parse(String(init.body));if(b.version!==server.version)return new Response(JSON.stringify({error:"conflict"}),{status:409});puts.push(b.preferences);server={preferences:b.preferences,version:server.version+1};return new Response(JSON.stringify({version:server.version}),{status:200});}
    if(path.endsWith("/me/preferences"))return new Response(JSON.stringify(server),{status:200});
    return new Response("{}",{status:200});
  }) as unknown as typeof fetch;
  const settle=async()=>{for(let i=0;i<200;i++)await Promise.resolve();};
  // This device still holds what another device has since cleared (Max HR, pacer) or changed.
  const game=useGame.getState();game.setAgeSex(40,"male");game.setHrMax(190);game.setPacerWkg(3);
  jest.useFakeTimers();
  try{
    useAccount.setState({status:"guest"});await refreshAccount();await settle();
    let g=useGame.getState();
    expect([g.myAge,g.mySex,g.myHrMax,g.pacerWkg]).toEqual([35,"female",null,null]);
    expect(store.getItem("op:hrMax")).toBe("");
    // Cleared here while another device saved something else: the clear still reaches the account.
    useGame.getState().setAgeSex(null,"female");
    server={preferences:{...server.preferences,"op:ftp":"250"},version:server.version+1};
    jest.advanceTimersByTime(4100);await settle();jest.advanceTimersByTime(10);await settle();
    expect(puts.at(-1)?.["op:age"]).toBe("none");expect(puts.at(-1)?.["op:ftp"]).toBe("250");
    g=useGame.getState();expect([g.myAge,g.myFtp]).toEqual([null,250]);
  }finally{jest.useRealTimers();globalThis.fetch=real;useAccount.setState({status:"guest"});}
});

// The account not reached at the start (no connection, a server error) is asked again until it
// answers: "offline" all visit, the rider's rides never reached it.
test("an account not reached at the start is asked again until it answers",async()=>{
  const real=globalThis.fetch;let down=2,asked=0,answered=0;
  globalThis.fetch=(async(input:string|URL|Request)=>{
    if(!String(input).endsWith("/session"))return real(input);
    asked++;if(down-->0)throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify({user:{id:"u-ana",email:"a@x",name:"Ana",tier:"free",friendCode:"X",createdAt:0},plan:{},totals:{},progress:{}}),{status:200});
  }) as typeof fetch;
  try{
    useAccount.setState({status:"checking"});
    refreshAccountUntilReached(()=>answered++,5);
    for(let i=0;i<100&&!answered;i++)await new Promise(r=>setTimeout(r,5));
    await new Promise(r=>setTimeout(r,30));
  }finally{globalThis.fetch=real;}
  expect(asked).toBe(3);expect(answered).toBe(1);expect(useAccount.getState().status).toBe("signedIn");
});

/** An account server for the settings' tests: each rider's settings and their version (409 for an
 *  old one), the session's rider (`who`), and a hook to hold or fail a call. */
function prefsServer(docs:Record<string,{preferences:Record<string,string>;version:number}>){
  const s={who:null as string|null,docs,hook:null as null|((method:string,path:string)=>Response|Promise<Response>|undefined)};
  globalThis.fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
    const path=String(input).replace("/api/v1",""),method=init?.method??"GET",hooked=s.hook?.(method,path);
    if(hooked)return hooked;
    if(path==="/session")return new Response(JSON.stringify({user:s.who?{id:s.who,email:`${s.who}@x`,name:s.who,tier:"free",friendCode:"X",createdAt:0}:null,plan:{},totals:{},progress:{}}),{status:200});
    if(!s.who)return new Response(JSON.stringify({error:{message:"Sign in"}}),{status:401});
    const d=s.docs[s.who]??(s.docs[s.who]={preferences:{},version:0});
    if(path==="/me/preferences"&&method==="PUT"){const b=JSON.parse(String(init!.body));if(b.version!==d.version)return new Response(JSON.stringify({error:{message:"conflict"}}),{status:409});s.docs[s.who]={preferences:b.preferences,version:d.version+1};return new Response(JSON.stringify({version:d.version+1}),{status:200});}
    if(path==="/me/preferences")return new Response(JSON.stringify(d),{status:200});
    return new Response("{}",{status:200});
  }) as typeof fetch;
  return s;
}
const settled=async()=>{for(let i=0;i<200;i++)await Promise.resolve();};
// The page starting afresh (a reload) is counted, not done.
let reloads=0;const page=globalThis as {location?:{reload?:()=>void}},hadLocation=page.location!==undefined,oldReload=page.location?.reload;
if(!hadLocation)Object.defineProperty(globalThis,"location",{configurable:true,value:{origin:"http://localhost"}});
page.location!.reload=()=>{reloads++;};
afterAll(()=>{if(!hadLocation)delete page.location;else page.location!.reload=oldReload;});
const tick=async()=>{jest.advanceTimersByTime(4100);await settled();};

// Nothing went up before the account's settings came down: a first read that failed or was slow
// let this device's weeks-old weight and FTP overwrite the newer ones on every device.
test("this device's old settings never overwrite the account's newer ones, a first read failed or slow",async()=>{
  const {useGame}=await import("./store");
  const real=globalThis.fetch;
  jest.useFakeTimers();
  try{
    for(const how of ["failed","slow"]){
      const s=prefsServer({ana:{preferences:{"op:weight":"74","op:ftp":"280"},version:5}});
      await refreshAccount();await settled(); // a guest first: no sync left from before
      store.setItem("op:weight","72");store.setItem("op:ftp","250");useGame.setState({myWeightKg:72,myFtp:250});
      let answer:((r:Response)=>void)|null=null,first=true;
      s.hook=(m,p)=>{if(m!=="GET"||p!=="/me/preferences"||!first)return;first=false;return how==="failed"?new Response(JSON.stringify({error:{message:"busy"}}),{status:503}):new Promise<Response>(r=>{answer=r;});};
      s.who="ana";await refreshAccount();await settled();
      await tick();await tick();
      if(answer)(answer as (r:Response)=>void)(new Response(JSON.stringify(s.docs.ana),{status:200}));
      await settled();await tick();
      expect(s.docs.ana.preferences["op:weight"]).toBe("74");
      expect([useGame.getState().myWeightKg,useGame.getState().myFtp]).toEqual([74,280]);
      s.who=null;
    }
  }finally{jest.useRealTimers();globalThis.fetch=real;}
});

// A session that ended (401) left the settings' sync running for its rider: the next to sign in
// in the tab got none of theirs and saved the first rider's weight into their own account.
test("another rider signing in in the same tab gets their own settings, never the first one's",async()=>{
  const {useGame}=await import("./store");
  const real=globalThis.fetch;
  jest.useFakeTimers();
  try{
    const s=prefsServer({ana:{preferences:{"op:weight":"58","op:ftp":"190"},version:3},ben:{preferences:{"op:weight":"88","op:ftp":"320"},version:3}});
    await refreshAccount();await settled();
    s.who="ana";await refreshAccount();await settled();
    expect(useGame.getState().myWeightKg).toBe(58);
    s.who=null;await api("GET","/me");expect(useAccount.getState().status).toBe("guest");
    // Ana's settings, left by her lapsed session, are cleared and the page starts afresh.
    const before=reloads;s.who="ben";await refreshAccount();await settled();
    expect(reloads).toBe(before+1);expect(store.getItem("op:weight")).toBeNull();
    await tick();
    expect([useGame.getState().myWeightKg,useGame.getState().myFtp]).toEqual([88,320]);
    store.setItem("op:units","imperial");await tick();
    expect(s.docs.ben.preferences["op:weight"]).toBe("88");expect(s.docs.ben.preferences["op:units"]).toBe("imperial");
    s.who=null;await refreshAccount();
  }finally{jest.useRealTimers();globalThis.fetch=real;}
});

// A change made while a save was out was taken as saved with it, and never went up.
test("a setting changed while a save is out goes up next time",async()=>{
  const {useGame}=await import("./store");
  const real=globalThis.fetch;
  jest.useFakeTimers();
  try{
    const s=prefsServer({ana:{preferences:{"op:ftp":"250"},version:2}});
    await refreshAccount();await settled();
    s.who="ana";await refreshAccount();await settled();await tick(); // (after another's: read again)
    let release:(()=>void)|null=null;
    const units=store.getItem("op:units")==="imperial"?"metric":"imperial";
    s.hook=(m,p)=>{if(m!=="PUT"||p!=="/me/preferences"||release)return;return new Promise<Response>(r=>{release=()=>{s.hook=null;r(new Response(JSON.stringify({version:3}),{status:200}));s.docs.ana={preferences:{...s.docs.ana.preferences,"op:units":units},version:3};};});};
    store.setItem("op:units",units);await tick(); // out, and held
    useGame.getState().setFtp(265);
    (release as unknown as ()=>void)();await settled();
    await tick();
    expect(s.docs.ana.preferences["op:ftp"]).toBe("265");
    s.who=null;await refreshAccount();
  }finally{jest.useRealTimers();globalThis.fetch=real;}
});

// On a shared browser the next rider saw the last one's weight, FTP and age, and an account made
// next took them as its own.
test("signing out takes the rider's settings off this browser; an account made next starts without another's",async()=>{
  const {signOut}=await import("./account");
  const real=globalThis.fetch;
  jest.useFakeTimers();
  try{
    const s=prefsServer({ana:{preferences:{"op:weight":"58","op:ftp":"190","op:age":"34"},version:3}});
    await refreshAccount();await settled();
    s.who="ana";await refreshAccount();await settled();
    expect(store.getItem("op:age")).toBe("34");
    let before=reloads;s.hook=(m,p)=>{if(p==="/auth/logout"){s.who=null;return new Response(null,{status:204});}};
    await signOut();s.hook=null;
    expect(reloads).toBe(before+1);expect(["op:weight","op:ftp","op:age"].map(k=>store.getItem(k))).toEqual([null,null,null]);
    // Ana's session lapses instead (no Sign out), and Ben makes an account here: none of hers in it.
    await refreshAccount();await settled();s.who="ana";await refreshAccount();await settled();
    s.who=null;await api("GET","/me");
    before=reloads;s.who="ben";await refreshAccount();await settled();await tick();
    expect(reloads).toBe(before+1);expect(s.docs.ben?.preferences["op:age"]).toBeUndefined();expect(s.docs.ben?.preferences["op:weight"]).not.toBe("58");
    s.who=null;await refreshAccount();
  }finally{jest.useRealTimers();globalThis.fetch=real;}
});

// Another tab's change went through the setters that save, each writing back its own (a gear, a
// workout's ERG hold): two tabs wrote settings to each other without end, and saved every 4 s.
test("another tab's change of a setting writes nothing back from this one",async()=>{
  const writes:string[]=[],set=store.setItem.bind(store);
  store.setItem=(k:string,v:string)=>{writes.push(k);set(k,v);};
  try{
    const e=new Event("storage");Object.assign(e,{key:"op:rideControl",newValue:JSON.stringify({controlPreference:"auto",ergWatts:150})});globalThis.dispatchEvent(e);
    const w=new Event("storage");Object.assign(w,{key:"op:weight",newValue:"74"});globalThis.dispatchEvent(w);
    expect(writes).toEqual([]);
  }finally{store.setItem=set;}
});

// Sign out with the logout refused: the settings were taken off while the session lived on, and a
// tab still signed in saved the emptied ones to the account.
test("a sign-out the server refused takes nothing of the rider's off",async()=>{
  const {signOut}=await import("./account");
  const real=globalThis.fetch;
  jest.useFakeTimers();
  try{
    const s=prefsServer({ana:{preferences:{"op:weight":"58","op:ftp":"190"},version:3}});
    await refreshAccount();await settled();
    s.who="ana";await refreshAccount();await settled();await tick();
    const before=reloads;s.hook=(m,p)=>p==="/auth/logout"?new Response(JSON.stringify({error:{message:"busy"}}),{status:502}):undefined;
    await signOut();s.hook=null;await tick();
    expect(reloads).toBe(before);expect(store.getItem("op:weight")).toBe("58");expect(s.docs.ana.preferences["op:weight"]).toBe("58");
    expect(useAccount.getState().status).toBe("signedIn");
    s.who=null;await refreshAccount();
  }finally{jest.useRealTimers();globalThis.fetch=real;}
});

// A browser two riders share: one rider's ride, carried on or autosaved while the other was signed
// in, went into the other's account.
test("a ride ridden on another account never goes into this one",async()=>{
  const real=globalThis.fetch,posts:string[]=[];
  globalThis.fetch=(async(input:string|URL|Request,init?:RequestInit)=>{if(init?.method==="POST")posts.push(String(input));return new Response(JSON.stringify({ride:{},totals:{},progress:{}}),{status:200});}) as unknown as typeof fetch;
  useAccount.setState({status:"signedIn",user:{id:"ben",email:"b@x",name:"Ben",tier:"free",friendCode:"X",createdAt:0} as never});
  const ride=(owner?:string)=>({id:"r1",map:"harbour_crit",title:"Harbour Crit",events:[],...(owner?{owner}:{}),stats:{distance:20,time:2,climb:0,energy:400,maxSpeed:10,laps:0,bestLapMs:0},
    samples:[0,1,2].map(i=>({t:1790000000000+i*1000,d:i*10,alt:0,v:10,s:i*10,sp:200,src:"t",p:200}))}) as unknown as Parameters<typeof syncRide>[0];
  try{
    expect(await syncRide(ride("ana"),true)).toBe("This ride was ridden on another account.");
    expect(posts).toEqual([]);
    await syncRide(ride("ben"),true);await syncRide(ride(),true);
    expect(posts.length).toBe(2);
  }finally{globalThis.fetch=real;useAccount.setState({status:"guest",user:undefined});}
});
