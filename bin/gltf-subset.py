"""Cut a glTF down to the nodes whose names match a regex (plus their ancestors), as one GLB.
`python3 bin/gltf-subset.py in.gltf out.glb REGEX` — accessors, buffer views, materials, textures and images
are carried only where referenced, each accessor's bytes only; images stay external (relative uri).
The roadside props: REGEX = '^CTP_Prop_(Tree_0[1-8]|Bush_0[12]|Plant_0[123]|StreetSign_(Stop|Bump|MiniBumps|
RoadNarrows|Slope|TurnLeft|TurnRight|Y|T|Footpath_01|Major|Speed_(25|30|35|40|50|65))|RoadCone_0[123]|OilBerrel_01|
CTPTrashCan_0[12]|ElectracityCabinet_0[123]|TrashBag_0[123])_PandaMat' (the keys `RoadsideAssets.tsx` places)."""
import json, re, struct, sys, os
src, out, pattern = sys.argv[1], sys.argv[2], re.compile(sys.argv[3])
j = json.load(open(src)); base = os.path.dirname(src)
bufs = [open(os.path.join(base, b['uri']), 'rb').read() for b in j['buffers']]
nodes = j['nodes']; parent = {}
for i, n in enumerate(nodes):
    for c in n.get('children', []): parent[c] = i
keep = set()
for i, n in enumerate(nodes):
    if 'mesh' in n and pattern.search(n.get('name', '')):
        k = i
        while k is not None and k not in keep: keep.add(k); k = parent.get(k)
order = sorted(keep); nmap = {o: k for k, o in enumerate(order)}
blob = bytearray(); views = []; accs = []; amap = {}; meshes = []; mmap = {}; mats = []; matmap = {}; texs = []; texmap = {}; imgs = []; imgmap = {}
SIZE = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}; COMP = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
def view(a):
    """A buffer view holding only this accessor's bytes (source views are shared and huge)."""
    v = j['bufferViews'][a['bufferView']]; stride = v.get('byteStride'); elem = SIZE[a['type']] * COMP[a['componentType']]
    start = v.get('byteOffset', 0) + a.get('byteOffset', 0); length = (stride * (a['count'] - 1) + elem) if stride else a['count'] * elem
    while len(blob) % 4: blob.append(0)
    nv = {'buffer': 0, 'byteOffset': len(blob), 'byteLength': length}
    if stride: nv['byteStride'] = stride
    if 'target' in v: nv['target'] = v['target']
    blob.extend(bufs[v.get('buffer', 0)][start:start + length]); views.append(nv); return len(views) - 1
def accessor(ai):
    if ai in amap: return amap[ai]
    a = dict(j['accessors'][ai])
    if 'bufferView' in a: a['bufferView'] = view(a); a.pop('byteOffset', None)
    accs.append(a); amap[ai] = len(accs) - 1; return amap[ai]
def image(ii):
    if ii in imgmap: return imgmap[ii]
    imgs.append(dict(j['images'][ii])); imgmap[ii] = len(imgs) - 1; return imgmap[ii]
def texture(ti):
    if ti in texmap: return texmap[ti]
    t = dict(j['textures'][ti]); t['source'] = image(t['source']); texs.append(t); texmap[ti] = len(texs) - 1; return texmap[ti]
def fix_tex(d):
    for k, v in list(d.items()):
        if isinstance(v, dict):
            if 'index' in v and k.lower().endswith('texture'): v = dict(v); v['index'] = texture(v['index']); d[k] = v
            else: d[k] = fix_tex(dict(v))
    return d
def material(mi):
    if mi in matmap: return matmap[mi]
    mats.append(fix_tex(json.loads(json.dumps(j['materials'][mi])))); matmap[mi] = len(mats) - 1; return matmap[mi]
def mesh(mi):
    if mi in mmap: return mmap[mi]
    m = json.loads(json.dumps(j['meshes'][mi]))
    for p in m['primitives']:
        p['attributes'] = {k: accessor(v) for k, v in p['attributes'].items()}
        if 'indices' in p: p['indices'] = accessor(p['indices'])
        if 'material' in p: p['material'] = material(p['material'])
    meshes.append(m); mmap[mi] = len(meshes) - 1; return mmap[mi]
new_nodes = []
for o in order:
    n = dict(nodes[o])
    if 'children' in n: n['children'] = [nmap[c] for c in n['children'] if c in keep]; n['children'] or n.pop('children')
    if 'mesh' in n:
        if pattern.search(n.get('name', '')): n['mesh'] = mesh(n['mesh'])
        else: n.pop('mesh')
    new_nodes.append(n)
roots = [nmap[r] for s in j['scenes'] for r in s['nodes'] if r in keep]
g = {'asset': j['asset'], 'scene': 0, 'scenes': [{'nodes': roots}], 'nodes': new_nodes, 'meshes': meshes, 'accessors': accs, 'bufferViews': views, 'buffers': [{'byteLength': len(blob)}], 'materials': mats}
if texs: g['textures'] = texs; g['images'] = imgs; g['samplers'] = j.get('samplers', [])
for k in ('extensionsUsed', 'extensionsRequired'):
    if k in j: g[k] = j[k]
js = json.dumps(g, separators=(',', ':')).encode(); js += b' ' * (-len(js) % 4)
while len(blob) % 4: blob.append(0)
glb = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(blob), 0x004E4942) + bytes(blob)
open(out, 'wb').write(glb)
print(f'{len(keep)} nodes, {len(meshes)} meshes, {len(accs)} accessors, {len(mats)} materials, {len(imgs)} images -> {len(glb)/1e6:.2f} MB')
