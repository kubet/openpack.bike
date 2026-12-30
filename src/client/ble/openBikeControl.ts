/** Independent implementation of OpenBikeControl v1, MIT specification c057e1d7
 * (see public/licenses/openbikecontrol.txt). No BikeControl application code.
 * Notifications are CHANGES, not full snapshots. Preserve other held buttons. */
import type {ControllerPacket} from "./types";
export const OBC_SERVICE="d273f680-d548-419d-b9d1-fa0472345229";
export const OBC_BUTTONS="d273f681-d548-419d-b9d1-fa0472345229";
export const OBC_APP_INFO="d273f683-d548-419d-b9d1-fa0472345229";
export const OBC_ACTIONS={1:"shift-up",2:"shift-down",16:"up",17:"down",18:"nav-left",19:"nav-right",20:"confirm",21:"back",22:"menu",24:"steer-left",25:"steer-right",26:"brake",32:"celebrate",48:"increase-power",49:"decrease-power"} as const;
export function openBikeAppInfo(){
  const encoder=new TextEncoder(),id=encoder.encode("openpack"),version=encoder.encode("0.1.0"),buttons=[...Object.keys(OBC_ACTIONS).map(Number),3];
  return Uint8Array.from([4,1,id.length,...id,version.length,...version,buttons.length,...buttons]);
}
export class OpenBikeState {
  private held=new Map<number,number>();
  update(bytes:Uint8Array):ControllerPacket|null{
    if(!bytes.length||bytes[0]!==1)return null;
    if(bytes.length<3||bytes.length>513||bytes.length%2!==1)throw new Error("Malformed controller bridge button state");
    let gear:number|undefined;
    for(let i=1;i<bytes.length;i+=2){const id=bytes[i],value=bytes[i+1];
      if(id===3){if(value>=2)gear=Math.max(1,Math.min(24,value-1));continue;}
      if(!Object.hasOwn(OBC_ACTIONS,id))continue;
      if(value)this.held.set(id,value);else this.held.delete(id);
    }
    const buttons:string[]=[],values:Record<string,number>={};
    for(const [id,value] of this.held){const button=`obc-${id}`;buttons.push(button);values[button]=id===26?value===1?1:Math.min(1,(value-1)/100):value===1?1:Math.max(0,(value-2)/253);}
    return {model:"Bridge",buttons,values,steer:0,brake:0,...(gear===undefined?{}:{gear})};
  }
}
