import {inflateSync} from "node:zlib";
const CRC_TABLE=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
export function pngCrc(bytes:Uint8Array):number {let c=0xffffffff;for(const b of bytes)c=CRC_TABLE[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
const paeth=(a:number,b:number,c:number)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;};

/** Strict, bounded RGB/RGBA Terrarium PNG decoder; no image colour management. */
export function decodeTerrariumPng(bytes:Uint8Array):Float32Array {
  if(bytes.length<33 || bytes.length>2*1024*1024 || ![137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))throw new Error("Elevation provider returned an invalid PNG.");
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),chunks:Uint8Array[]=[];
  let offset=8,channels=0,header=false,ended=false;
  while(offset+12<=bytes.length){
    const length=view.getUint32(offset),start=offset+8,end=start+length;
    if(end+4>bytes.length)throw new Error("Truncated elevation PNG.");
    const type=String.fromCharCode(...bytes.subarray(offset+4,offset+8));
    if(pngCrc(bytes.subarray(offset+4,end))!==view.getUint32(end))throw new Error("Elevation PNG checksum failed.");
    if(type==="IHDR"){
      if(header||offset!==8||length!==13||view.getUint32(start)!==256||view.getUint32(start+4)!==256||bytes[start+8]!==8||![2,6].includes(bytes[start+9])||bytes[start+10]||bytes[start+11]||bytes[start+12])throw new Error("Unsupported elevation PNG dimensions or encoding.");
      channels=bytes[start+9]===2?3:4;header=true;
    }else if(type==="IDAT"){if(!header)throw new Error("Elevation PNG is missing its header.");chunks.push(bytes.subarray(start,end));}
    else if(type==="IEND"){if(length!==0)throw new Error("Invalid PNG end record.");ended=true;offset=end+4;break;}
    offset=end+4;
  }
  if(!ended||offset!==bytes.length||!chunks.length)throw new Error("Incomplete elevation PNG.");
  const row=256*channels,expected=(row+1)*256;
  const raw=inflateSync(Buffer.concat(chunks),{maxOutputLength:expected});
  if(raw.length!==expected)throw new Error("Unexpected elevation PNG data size.");
  const pixels=new Uint8Array(row*256);
  for(let y=0;y<256;y++){
    const filter=raw[y*(row+1)];if(filter>4)throw new Error("Unsupported PNG row filter.");
    for(let x=0;x<row;x++){
      const left=x>=channels?pixels[y*row+x-channels]:0,up=y?pixels[(y-1)*row+x]:0,diagonal=y&&x>=channels?pixels[(y-1)*row+x-channels]:0;
      const prediction=filter===0?0:filter===1?left:filter===2?up:filter===3?Math.floor((left+up)/2):paeth(left,up,diagonal);
      pixels[y*row+x]=(raw[y*(row+1)+1+x]+prediction)&255;
    }
  }
  const heights=new Float32Array(256*256);
  for(let i=0;i<heights.length;i++){
    const p=i*channels,h=pixels[p]*256+pixels[p+1]+pixels[p+2]/256-32768;
    if(h< -12000||h>12000||(channels===4&&pixels[p+3]!==255))throw new Error("Elevation tile contains missing or invalid data.");
    heights[i]=h;
  }
  return heights;
}
