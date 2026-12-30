import {expect,test} from "bun:test";
import {AutoGears} from "./autoGears";
import {coachHeadwind,virtualGearPower} from "./virtualGears";

/** Work me out end to end, closed, as a model: a rider who pedals to hold 88 rpm (and has up to
 *  400 W in them), the crank's inertia, the trainer's lag and its command ramp, auto gears, and the
 *  coach's wind worked out the way the device manager works it out (for the rider's own cadence,
 *  averaged over ~20 s). That the manager does so, and sends it, is deviceManager.test.ts's ("the
 *  coach's wind sets the smart-gear load"); this checks the loop it closes settles. */
function session(blocks:{seconds:number;watts:number;grade:number}[]){
  const auto=new AutoGears(),dt=.05,result:{watts:number;power:number[];rpm:number[];shifts:number}[]=[];
  let gear=12,rpm=60,command=0,load=0,coachRpm=88,riderW=150,t=0;
  for(const b of blocks){
    const out={watts:b.watts,power:[] as number[],rpm:[] as number[],shifts:0};
    for(let i=0;i<b.seconds/dt;i++,t+=dt){
      if(i%10===0){
        const next=auto.update({gear,cadence:{value:rpm,ts:t*1000},power:{value:load,ts:t*1000},grade:b.grade,environment:{speedMps:8},now:t*1000});
        if(next!==gear)out.shifts++;
        coachRpm+=(Math.max(75,Math.min(100,rpm))-coachRpm)*Math.min(1,.5/20);
        const wind=coachHeadwind(b.watts,coachRpm,next,b.grade,{}),target=virtualGearPower(rpm,next,b.grade,{headwindMps:wind});
        command=target===0?0:next!==gear?target:Math.max(command-50,Math.min(command+50,target));gear=next;
      }
      load+=(command-load)*(1-Math.exp(-dt/.65));
      // The rider: more push when the legs slow, less when they spin up (a cadence they hold).
      riderW=Math.max(0,Math.min(400,riderW+(88-rpm)*12*dt));
      const energy=.5*15*(rpm*Math.PI/30)**2+(riderW-load)*dt;
      rpm=Math.sqrt(Math.max(.5*15*(20*Math.PI/30)**2,energy)*2/15)*30/Math.PI;
      if(i*dt>=25){out.power.push(load);out.rpm.push(rpm);}
    }
    result.push(out);
  }
  return result;
}

test("the coach's wind brings a rider who holds their cadence to each target, with auto gears calm, flat or climbing",()=>{
  const blocks=session([{seconds:90,watts:150,grade:0},{seconds:180,watts:260,grade:.04},{seconds:120,watts:130,grade:0}]);
  for(const b of blocks){
    const mean=b.power.reduce((a,x)=>a+x,0)/b.power.length;
    expect(Math.abs(mean-b.watts)/b.watts).toBeLessThan(.12);
    expect(Math.min(...b.rpm)).toBeGreaterThan(70);expect(Math.max(...b.rpm)).toBeLessThan(100);
    // A shift or two for the road and the new effort, not hunting.
    expect(b.shifts).toBeLessThanOrEqual(4);
  }
});
