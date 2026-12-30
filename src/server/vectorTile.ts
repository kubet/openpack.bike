// Minimal, bounded Mapbox Vector Tile (MVT 2.x) decoder.
// Decodes only what the route-world builder consumes: layer names, feature ids,
// properties and command-encoded geometry in tile units.

export type TileValue = string | number | boolean;
export interface TileFeature {
  id?: number;
  /** 1 point, 2 line, 3 polygon. */
  type: 1 | 2 | 3;
  properties: Record<string, TileValue>;
  /** Each part is a flat [x0,y0,x1,y1,...] list in tile units (0..extent). */
  parts: number[][];
}
export interface TileLayer { name: string; extent: number; features: TileFeature[] }

class Reader {
  pos = 0;
  constructor(readonly bytes: Uint8Array, readonly end = bytes.length) {}
  varint(): number {
    let result = 0, shift = 0, byte = 0;
    do {
      if (this.pos >= this.end) throw new Error("Truncated vector tile.");
      byte = this.bytes[this.pos++];
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if (shift > 63) throw new Error("Invalid vector tile varint.");
    } while (byte & 0x80);
    return result;
  }
  svarint(): number { const value = this.varint(); return value % 2 === 1 ? -(value + 1) / 2 : value / 2; }
  skip(wire: number) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.pos += this.varint();
    else if (wire === 5) this.pos += 4;
    else throw new Error("Unsupported vector tile field.");
    if (this.pos > this.end) throw new Error("Truncated vector tile.");
  }
  sub(): Reader { const length = this.varint(), start = this.pos; this.pos += length; if (this.pos > this.end) throw new Error("Truncated vector tile."); const reader = new Reader(this.bytes, this.pos); reader.pos = start; return reader; }
  packed(): number[] { const sub = this.sub(), out: number[] = []; while (sub.pos < sub.end) out.push(sub.varint()); return out; }
  string(): string { const sub = this.sub(); return new TextDecoder().decode(this.bytes.subarray(sub.pos, sub.end)); }
}

function readValue(reader: Reader): TileValue {
  const sub = reader.sub();
  let value: TileValue = "";
  const view = new DataView(sub.bytes.buffer, sub.bytes.byteOffset);
  while (sub.pos < sub.end) {
    const key = sub.varint(), field = Math.floor(key / 8), wire = key & 7;
    if (field === 1 && wire === 2) value = sub.string();
    else if (field === 2 && wire === 5) { value = view.getFloat32(sub.pos, true); sub.pos += 4; }
    else if (field === 3 && wire === 1) { value = view.getFloat64(sub.pos, true); sub.pos += 8; }
    else if ((field === 4 || field === 5) && wire === 0) value = sub.varint();
    else if (field === 6 && wire === 0) value = sub.svarint();
    else if (field === 7 && wire === 0) value = sub.varint() !== 0;
    else sub.skip(wire);
  }
  return value;
}

function decodeGeometry(type: number, commands: number[]): number[][] {
  const parts: number[][] = [];
  let x = 0, y = 0, i = 0, current: number[] | null = null;
  while (i < commands.length) {
    const header = commands[i++], command = header & 7, count = header >> 3;
    if (command === 1 || command === 2) {
      for (let k = 0; k < count; k++) {
        if (i + 1 >= commands.length + 1) throw new Error("Invalid vector tile geometry.");
        const dx = commands[i++], dy = commands[i++];
        x += dx % 2 === 1 ? -(dx + 1) / 2 : dx / 2;
        y += dy % 2 === 1 ? -(dy + 1) / 2 : dy / 2;
        if (command === 1) { if (type !== 1 || !current) { current = []; parts.push(current); } }
        current!.push(x, y);
      }
    } else if (command === 7) {
      if (current && current.length >= 2) current.push(current[0], current[1]);
      current = null;
    } else throw new Error("Invalid vector tile command.");
  }
  return parts;
}

/** Decode an uncompressed MVT buffer. Layer filtering avoids decoding unused layers. */
export function decodeVectorTile(bytes: Uint8Array, wanted?: ReadonlySet<string>): TileLayer[] {
  if (bytes.length > 8 * 1024 * 1024) throw new Error("Vector tile exceeds the size limit.");
  const reader = new Reader(bytes), layers: TileLayer[] = [];
  while (reader.pos < reader.end) {
    const key = reader.varint();
    if (key >> 3 !== 3 || (key & 7) !== 2) { reader.skip(key & 7); continue; }
    const sub = reader.sub();
    let name = "", extent = 4096;
    const keys: string[] = [], values: TileValue[] = [], raw: { id?: number; type: number; tags: number[]; geometry: number[] }[] = [];
    while (sub.pos < sub.end) {
      const k = sub.varint(), field = k >> 3, wire = k & 7;
      if (field === 1 && wire === 2) name = sub.string();
      else if (field === 5 && wire === 0) extent = sub.varint();
      else if (field === 3 && wire === 2) keys.push(sub.string());
      else if (field === 4 && wire === 2) values.push(readValue(sub));
      else if (field === 2 && wire === 2) {
        const f = sub.sub(), feature: { id?: number; type: number; tags: number[]; geometry: number[] } = { type: 0, tags: [], geometry: [] };
        while (f.pos < f.end) {
          const fk = f.varint(), ff = fk >> 3, fw = fk & 7;
          if (ff === 1 && fw === 0) feature.id = f.varint();
          else if (ff === 2 && fw === 2) feature.tags = f.packed();
          else if (ff === 3 && fw === 0) feature.type = f.varint();
          else if (ff === 4 && fw === 2) feature.geometry = f.packed();
          else f.skip(fw);
        }
        raw.push(feature);
      } else sub.skip(wire);
    }
    if (wanted && !wanted.has(name)) continue;
    if (!(extent > 0 && extent <= 65536)) throw new Error("Invalid vector tile extent.");
    const features: TileFeature[] = [];
    for (const feature of raw) {
      if (feature.type < 1 || feature.type > 3) continue;
      const properties: Record<string, TileValue> = {};
      for (let t = 0; t + 1 < feature.tags.length; t += 2) {
        const k = keys[feature.tags[t]], v = values[feature.tags[t + 1]];
        if (k !== undefined && v !== undefined) properties[k] = v;
      }
      features.push({ ...(feature.id !== undefined ? { id: feature.id } : {}), type: feature.type as 1 | 2 | 3, properties, parts: decodeGeometry(feature.type, feature.geometry) });
    }
    layers.push({ name, extent, features });
  }
  return layers;
}
