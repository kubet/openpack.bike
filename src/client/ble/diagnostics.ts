interface DeviceTrace {at:number;id:string;event:string;hex?:string}
const trace:DeviceTrace[]=[];
export function deviceTrace(id:string,event:string,bytes?:Uint8Array){
  trace.push({at:Date.now(),id,event,...(bytes?{hex:Array.from(bytes.subarray(0,96),b=>b.toString(16).padStart(2,"0")).join(" ")}:{} )});
  if(trace.length>96)trace.splice(0,trace.length-96);
}
export function deviceDiagnostics(){return trace.slice();}
