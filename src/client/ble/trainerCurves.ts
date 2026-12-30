// Basic trainers' speed-to-power curves, with coefficients exactly as published, in the unit
// published (converted when evaluated). Sources: the manufacturer where one publishes (Kinetic);
// otherwise GoldenCheetah's table as of v3.5 (src/Train/RealtimeController.cpp), which predates a
// 2020 refactor that broke several entries (Fluid2's sign, Magneto's constant, Arion's exponent,
// LeMond's scale, 1UP's sign). Resistance levels are the ones Zwift tells riders to set.
// Polynomial fits turn over past their data (a negative cubic), so speed is held to MAX_KMH.

const KMH=3.6,MPH=2.2369362921,MPS=1;
/** Watts = Σ c[i]·(speed in `unit`)^i, speed given in m/s. */
const poly=(unit:number,...c:number[])=>(mps:number)=>{const x=Math.min(mps,MAX_KMH/3.6)*unit;let p=0;for(let i=c.length-1;i>=0;i--)p=p*x+c[i];return p;};
const powerLaw=(unit:number,a:number,b:number)=>(mps:number)=>a*(Math.min(mps,MAX_KMH/3.6)*unit)**b;
export const MAX_KMH=60;

export interface TrainerCurve {id:string;brand:string;name:string;/** The resistance setting it holds for, when it has one. */setting?:string;watts(mps:number):number}
export const TRAINER_CURVES:TrainerCurve[]=[
  // Kinetic: kurtkinetic.com "Kinetic Power Tech" (any Kinetic fluid unit), and the Cyclone (wind).
  {id:"kinetic-fluid",brand:"Kinetic",name:"Road Machine / Rock and Roll (fluid)",watts:poly(MPH,0,5.244820,0,0.019168)},
  {id:"kinetic-cyclone",brand:"Kinetic",name:"Cyclone (wind)",watts:poly(MPH,0,6.481090,0,0.020106)},
  {id:"saris-fluid2",brand:"Saris / CycleOps",name:"Fluid2",watts:poly(MPH,0,8.9788,-0.0137,0.0115)},
  {id:"saris-jetfluid-pro",brand:"Saris / CycleOps",name:"JetFluid Pro",watts:poly(KMH,0,0.94874757375670469046,0.11615123681031937322,0.00400691905019748630)},
  {id:"saris-magneto-pro",brand:"Saris / CycleOps",name:"(Super) Magneto Pro",setting:"Road (2)",watts:poly(KMH,6.0,-0.93,0.275,-0.00175)},
  {id:"elite-fluid",brand:"Elite",name:"Qubo Power Fluid (red roller)",watts:poly(KMH,0,4.31746,-2.59259e-2,9.41799e-3)},
  {id:"elite-power-mag",brand:"Elite",name:"Power Mag (Qubo, Novo, Supercrono)",setting:"3",watts:poly(MPH,-1.48951048951047,5.08762781732785,0.614352424962992,-0.00917194323478923)},
  {id:"elite-turbo-muin",brand:"Elite",name:"Turbo Muin (2015)",watts:poly(KMH,0,3.01523235942763813175,-0.12045521113635432750,0.01739165560254292102)},
  {id:"elite-crono-fluid",brand:"Elite",name:"Crono Fluid Elastogel",watts:poly(KMH,0,2.4508084253648112,-0.0005622440886940634,0.0031006831781331848)},
  {id:"elite-arion-mag-0",brand:"Elite",name:"Arion Mag rollers",setting:"0",watts:powerLaw(KMH,3.335794377,1.217110021)},
  {id:"elite-arion-mag-1",brand:"Elite",name:"Arion Mag rollers",setting:"1",watts:powerLaw(KMH,4.362485081,1.206592577)},
  {id:"elite-arion-mag-2",brand:"Elite",name:"Arion Mag rollers",setting:"2",watts:powerLaw(KMH,6.374459698,1.206984321)},
  {id:"tacx-blue-twist",brand:"Tacx",name:"Blue Twist",setting:"3",watts:poly(KMH,-46.5,6.525)},
  {id:"tacx-blue-motion",brand:"Tacx",name:"Blue Motion",setting:"4",watts:poly(KMH,-53.0,8.25)},
  {id:"minoura-v270",brand:"Minoura",name:"V270 / V130",setting:"L",watts:poly(KMH,-0.0859728506788,0.642516796929,0.122555189908,-6.92787604552e-05,-3.38406691348e-05,3.46907993967e-07)},
  {id:"blackburn-tech-fluid",brand:"Blackburn",name:"Tech Fluid",watts:poly(KMH,6.758241758241894,-1.9995004995004955,0.24165834165834146)},
  {id:"lemond-revolution",brand:"LeMond",name:"Revolution",watts:poly(MPS,0,4.25,0,0.21)},
  {id:"oneup-usa",brand:"1UP USA",name:"CPR A-2000",watts:poly(MPH,25,2.65,-0.42,0.058)},
];
