import {registerImportedRoute,loadImportedRoute} from "./importedMaps";
import {elevationService} from "./elevationService";
import {worldStore} from "./worldStore";
import {validateImportedRoute} from "@shared/importedRoute";
import {TILE_PLANES,toBytePlanes} from "@shared/realTerrain";
import {encodedBody} from "./staticFiles";

/** `failed`: a route asked to be made wasn't (refused, busy, cancelled, failed). */
export async function terrainRouteResponse(request:Request,failed?:()=>void):Promise<Response|null>{
  const url=new URL(request.url);
  if(url.pathname==="/api/routes/terrain" && request.method==="POST"){
    let input:unknown;
    try{input=validateImportedRoute(await request.json());}catch(error){failed?.();return Response.json({ok:false,error:(error as Error).message},{status:400});}
    const abort=new AbortController(),encoder=new TextEncoder();let open=true;
    const onAbort=()=>abort.abort();request.signal.addEventListener("abort",onAbort,{once:true});if(request.signal.aborted)abort.abort();
    const stream=new ReadableStream<Uint8Array>({
      start(controller){
        const send=(event:unknown)=>{if(open&&!abort.signal.aborted)controller.enqueue(encoder.encode(JSON.stringify(event)+"\n"));};
        registerImportedRoute(input,{signal:abort.signal,onProgress:send}).then(map=>send({stage:"ready",map}),error=>{failed?.();send({stage:"error",error:error.name==="AbortError"?"Preparation cancelled.":error.message});}).finally(()=>{
          request.signal.removeEventListener("abort",onAbort);if(open){open=false;controller.close();}
        });
      },
      cancel(){open=false;abort.abort();request.signal.removeEventListener("abort",onAbort);},
    });
    return new Response(stream,{headers:{"Content-Type":"application/x-ndjson","Cache-Control":"no-store","X-Accel-Buffering":"no"}});
  }
  const match=/^\/api\/terrain\/(route_[a-f0-9]{32})\/([a-f0-9]{64})$/.exec(url.pathname);
  if(match && request.method==="GET"){
    try{
      const map=await loadImportedRoute(match[1]);
      const terrain=map.meta.terrain,near=terrain?.tiles.find(tile=>tile.hash===match[2]),far=near?undefined:terrain?.horizon?.tiles.find(tile=>tile.hash===match[2]),place=near??far;
      if(!terrain||!place)return Response.json({ok:false,error:"Tile is not part of this route."},{status:404});
      const tile=await elevationService.routeTile(match[2],near?terrain.zoom:terrain.horizon!.zoom,place.x,place.y);
      // The hash covers the decoded bytes. Byte planes (`?f=planes`) compress ~40 % smaller; each
      // encoding is compressed once, off the event loop, and cached.
      const planes=url.searchParams.get("f")===TILE_PLANES,raw=tile.bytes;
      const {body,encoding}=await encodedBody(request,`terrain ${tile.hash}${planes?" planes":""}`,planes?toBytePlanes(raw):raw);
      return new Response(body as Uint8Array<ArrayBuffer>,{headers:{"Content-Type":"application/octet-stream","Cache-Control":"public, max-age=31536000, immutable",ETag:`"${tile.hash}${planes?"-p":""}"`,Vary:"Accept-Encoding",...(encoding?{"Content-Encoding":encoding}:{})}});
    }catch{return Response.json({ok:false,error:"Saved terrain is unavailable. Retry or use generated scenery."},{status:503});}
  }
  const world=/^\/api\/world\/(route_[a-f0-9]{32})\/([a-f0-9]{64})$/.exec(url.pathname);
  if(world && request.method==="GET"){
    try{
      const map=await loadImportedRoute(world[1]);
      if(map.meta.realWorld?.hash!==world[2])return Response.json({ok:false,error:"World data is not part of this route."},{status:404});
      const gz=await worldStore.read(world[2]);
      return new Response(gz as Uint8Array<ArrayBuffer>,{headers:{"Content-Type":"application/json","Content-Encoding":"gzip","Cache-Control":"public, max-age=31536000, immutable",ETag:`"${world[2]}"`}});
    }catch{return Response.json({ok:false,error:"Saved world data is unavailable. Prepare the route again or ride with stylized scenery."},{status:503});}
  }
  return null;
}
