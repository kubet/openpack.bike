import sjcl from "sjcl";
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const bits=(bytes:Uint8Array)=>sjcl.codec.hex.toBits(hex(bytes));
const fromBits=(value:sjcl.BitArray)=>{const text=sjcl.codec.hex.fromBits(value);return Uint8Array.from(text.match(/../g)??[],pair=>parseInt(pair,16));};
export class ZapCipher {
  private readonly aes:sjcl.SjclCipher;
  private highest=-1;
  private seen=new Set<number>();
  constructor(key:Uint8Array,private readonly noncePrefix:Uint8Array){if(key.length!==32||noncePrefix.length!==4)throw new Error("Invalid controller session key");this.aes=new sjcl.cipher.aes(bits(key));}
  decrypt(frame:Uint8Array):Uint8Array {
    if(frame.length<9||frame.length>520)throw new Error("Invalid encrypted controller frame");
    const counter=new DataView(frame.buffer,frame.byteOffset,frame.byteLength).getUint32(0,true);
    if(this.seen.has(counter)||counter<=this.highest-32)throw new Error("Repeated controller frame");
    const nonce=new Uint8Array(8);nonce.set(this.noncePrefix);nonce.set(frame.subarray(0,4),4);
    const clear=fromBits(sjcl.mode.ccm.decrypt(this.aes,bits(frame.subarray(4)),bits(nonce),[],32));
    this.highest=Math.max(this.highest,counter);this.seen.add(counter);for(const n of this.seen)if(n<=this.highest-32)this.seen.delete(n);
    return clear;
  }
}
export async function createZapHandshake(){
  if(!globalThis.crypto?.subtle)throw new Error("Encrypted controller pairing requires HTTPS or localhost.");
  const pair=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const publicKey=new Uint8Array(await crypto.subtle.exportKey("raw",pair.publicKey)).slice(1);
  return {publicKey,async finish(deviceKey:Uint8Array){
    if(deviceKey.length!==64)throw new Error("Invalid controller public key");
    const raw=new Uint8Array(65);raw[0]=4;raw.set(deviceKey,1);
    const remote=await crypto.subtle.importKey("raw",raw,{name:"ECDH",namedCurve:"P-256"},false,[]);
    const secret=await crypto.subtle.deriveBits({name:"ECDH",public:remote},pair.privateKey,256);
    const key=await crypto.subtle.importKey("raw",secret,"HKDF",false,["deriveBits"]),salt=new Uint8Array(128);salt.set(deviceKey);salt.set(publicKey,64);
    const derived=new Uint8Array(await crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt,info:new Uint8Array()},key,288));
    return new ZapCipher(derived.slice(0,32),derived.slice(32));
  }};
}
