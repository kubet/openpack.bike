// Web Bluetooth inside the OpenPack app (bridge.ts): the part of the API the game uses, behaving
// as Chrome's does, over the app's CoreBluetooth. Chrome brings its own device chooser; here it is
// ours (chooser.ts), listing what the app's scan finds that matches the request's filters. Devices
// the rider chose are remembered (getDevices), so a saved setup reconnects without asking again.
import { fromBase64, nativeCall, onNativeEvent, toBase64 } from "./bridge";
import { chooseDevice } from "./chooser";

const BASE = "-0000-1000-8000-00805f9b34fb";
const NAMES: Record<string, number> = {
  heart_rate: 0x180d, cycling_power: 0x1818, cycling_speed_and_cadence: 0x1816, fitness_machine: 0x1826,
  battery_service: 0x180f, device_information: 0x180a, heart_rate_measurement: 0x2a37,
};

/** Web Bluetooth's form of a UUID: 128-bit, lower case (0x180d → "0000180d-0000-1000-8000-00805f9b34fb"). */
export function canonicalUuid(id: number | string): string {
  if (typeof id === "number") return (id >>> 0).toString(16).padStart(8, "0") + BASE;
  const s = id.toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)) return s;
  if (/^[0-9a-f]{4}$/.test(s)) return "0000" + s + BASE;
  if (s in NAMES) return canonicalUuid(NAMES[s]);
  throw new TypeError(`Invalid Bluetooth UUID: '${id}'.`);
}

/** What the app's scan reports about a device it hears. */
export interface Advert { id: string; name: string | null; rssi: number; services: string[]; manufacturer: { company: number; data: string }[] }
type Filter = BluetoothLEScanFilter;
type Options = { filters?: Filter[]; acceptAllDevices?: boolean; optionalServices?: BluetoothServiceUUID[] };

export function bytesOf(source?: BufferSource | null): Uint8Array {
  if (!source) return new Uint8Array(0);
  if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength));
  return new Uint8Array(source.slice(0));
}

function prefixMatches(data: Uint8Array, prefix?: BufferSource, mask?: BufferSource) {
  const p = bytesOf(prefix), m = mask ? bytesOf(mask) : null;
  if (data.length < p.length) return false;
  for (let i = 0; i < p.length; i++) { const k = m ? m[i] : 0xff; if ((data[i] & k) !== (p[i] & k)) return false; }
  return true;
}

function matchesFilter(ad: Advert, f: Filter) {
  if (f.name !== undefined && ad.name !== f.name) return false;
  if (f.namePrefix !== undefined && !(ad.name ?? "").startsWith(f.namePrefix)) return false;
  if (f.services?.length && !f.services.every(s => ad.services.includes(canonicalUuid(s)))) return false;
  if (f.manufacturerData?.length && !f.manufacturerData.every(m => ad.manufacturer.some(d => d.company === m.companyIdentifier && prefixMatches(fromBase64(d.data), m.dataPrefix, m.mask)))) return false;
  if (f.serviceData?.length) return false;
  return true;
}

/** A device the chooser may offer for this request: any filter matches (every key of it), or, with
 *  acceptAllDevices, any device that has a name. */
export function matchesRequest(ad: Advert, options: Options) {
  if (options.acceptAllDevices) return !!ad.name;
  return (options.filters ?? []).some(f => matchesFilter(ad, f));
}

const GRANTED = "op:app-bluetooth";
interface Granted { id: string; name: string | null }
function granted(): Granted[] {
  try { const list = JSON.parse(localStorage.getItem(GRANTED) ?? "[]"); return Array.isArray(list) ? list : []; } catch { return []; }
}
function setGranted(list: Granted[]) {
  try { localStorage.setItem(GRANTED, JSON.stringify(list.slice(-20))); } catch { /* private mode: chosen again next time */ }
}

const notConnected = () => new DOMException("GATT Server is disconnected. Cannot perform GATT operations. (Re)connect first with `device.gatt.connect`.", "NetworkError");
const PROPERTIES = ["broadcast", "read", "writeWithoutResponse", "write", "notify", "indicate", "authenticatedSignedWrites", "reliableWrite", "writableAuxiliaries"] as const;

class NativeDevice extends EventTarget {
  readonly gatt: NativeServer;
  ongattserverdisconnected: ((e: Event) => void) | null = null;
  /** Characteristics handed out since the last connection, by "service|characteristic". */
  readonly characteristics = new Map<string, NativeCharacteristic>();
  constructor(readonly id: string, readonly name: string | undefined) { super(); this.gatt = new NativeServer(this); }
  fire(type: string) { const e = new Event(type); this.dispatchEvent(e); (this as unknown as Record<string, ((e: Event) => void) | null>)[`on${type}`]?.call(this, e); }
  async forget() { setGranted(granted().filter(g => g.id !== this.id)); this.gatt.disconnect(); }
}

class NativeServer {
  connected = false;
  private services = new Map<string, NativeService>();
  private epoch = 0;
  constructor(readonly device: NativeDevice) {}
  async connect() {
    const epoch = ++this.epoch;
    await nativeCall("connect", { id: this.device.id });
    if (epoch !== this.epoch) throw new DOMException("Connection attempt was cancelled by disconnect().", "AbortError");
    this.connected = true;
    return this;
  }
  disconnect() {
    this.epoch++;
    void nativeCall("disconnect", { id: this.device.id }).catch(() => {});
    if (this.connected) this.lost();
  }
  /** The link is gone: everything handed out belongs to the old connection. */
  lost() {
    this.connected = false; this.services.clear(); this.device.characteristics.clear();
    this.device.fire("gattserverdisconnected");
  }
  check() { if (!this.connected) throw notConnected(); }
  async getPrimaryService(service: BluetoothServiceUUID) { return (await this.lookup(service, false))[0]; }
  async getPrimaryServices(service?: BluetoothServiceUUID) { return this.lookup(service, true); }
  private async lookup(service: BluetoothServiceUUID | undefined, all: boolean) {
    this.check();
    const uuid = service === undefined ? undefined : canonicalUuid(service);
    const found = await nativeCall<string[]>("services", { id: this.device.id, service: uuid });
    this.check();
    if (!found.length) throw new DOMException(uuid ? `No Services matching UUID ${uuid} found in Device.` : "No Services found in device.", "NotFoundError");
    return (all ? found : found.slice(0, 1)).map(u => {
      let s = this.services.get(u);
      if (!s) this.services.set(u, s = new NativeService(this.device, u));
      return s;
    });
  }
}

class NativeService {
  readonly isPrimary = true;
  constructor(readonly device: NativeDevice, readonly uuid: string) {}
  async getCharacteristic(characteristic: BluetoothCharacteristicUUID) { return (await this.lookup(characteristic, false))[0]; }
  async getCharacteristics(characteristic?: BluetoothCharacteristicUUID) { return this.lookup(characteristic, true); }
  private async lookup(characteristic: BluetoothCharacteristicUUID | undefined, all: boolean) {
    this.device.gatt.check();
    const uuid = characteristic === undefined ? undefined : canonicalUuid(characteristic);
    const found = await nativeCall<{ uuid: string; properties: string[] }[]>("characteristics", { id: this.device.id, service: this.uuid, characteristic: uuid });
    this.device.gatt.check();
    if (!found.length) throw new DOMException(uuid ? `No Characteristics matching UUID ${uuid} found in Service with UUID ${this.uuid}.` : `No Characteristics found in service.`, "NotFoundError");
    return (all ? found : found.slice(0, 1)).map(c => {
      const key = `${this.uuid}|${c.uuid}`;
      let ch = this.device.characteristics.get(key);
      if (!ch) this.device.characteristics.set(key, ch = new NativeCharacteristic(this, c.uuid, c.properties));
      return ch;
    });
  }
}

class NativeCharacteristic extends EventTarget {
  value: DataView | null = null;
  readonly properties: Record<(typeof PROPERTIES)[number], boolean>;
  oncharacteristicvaluechanged: ((e: Event) => void) | null = null;
  constructor(readonly service: NativeService, readonly uuid: string, properties: string[]) {
    super();
    this.properties = Object.fromEntries(PROPERTIES.map(p => [p, properties.includes(p)])) as Record<(typeof PROPERTIES)[number], boolean>;
  }
  private get where() { return { id: this.service.device.id, service: this.service.uuid, characteristic: this.uuid }; }
  /** A value arrived (a read, a notification): kept, and announced as Chrome does for both. */
  received(bytes: Uint8Array) {
    this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const e = new Event("characteristicvaluechanged");
    this.dispatchEvent(e); this.oncharacteristicvaluechanged?.call(this, e);
    return this.value;
  }
  async readValue() {
    this.service.device.gatt.check();
    return this.received(fromBase64(await nativeCall<string>("read", this.where)));
  }
  writeValueWithResponse(value: BufferSource) { return this.write(value, true); }
  writeValueWithoutResponse(value: BufferSource) { return this.write(value, false); }
  writeValue(value: BufferSource) { return this.write(value, this.properties.write || !this.properties.writeWithoutResponse); }
  private async write(value: BufferSource, withResponse: boolean) {
    this.service.device.gatt.check();
    const bytes = bytesOf(value);
    if (bytes.length > 512) throw new DOMException("Value can't exceed 512 bytes.", "InvalidModificationError");
    await nativeCall("write", { ...this.where, value: toBase64(bytes), withResponse });
  }
  async startNotifications() {
    this.service.device.gatt.check();
    if (!this.properties.notify && !this.properties.indicate) throw new DOMException("GATT operation not permitted.", "NotSupportedError");
    await nativeCall("notify", { ...this.where, on: true });
    return this;
  }
  async stopNotifications() {
    if (this.service.device.gatt.connected) await nativeCall("notify", { ...this.where, on: false });
    return this;
  }
}

const devices = new Map<string, NativeDevice>();
function deviceFor(id: string, name: string | null) {
  let d = devices.get(id);
  if (!d) devices.set(id, d = new NativeDevice(id, name ?? undefined));
  return d;
}

let listening = false;

/** navigator.bluetooth for the app. */
export function nativeBluetooth() {
  if (!listening) {
    listening = true;
    onNativeEvent(e => {
      const d = typeof e.id === "string" ? devices.get(e.id) : undefined;
      if (!d) return;
      if (e.type === "value" && typeof e.value === "string") d.characteristics.get(`${e.service}|${e.characteristic}`)?.received(fromBase64(e.value));
      else if (e.type === "disconnected" && d.gatt.connected) d.gatt.lost();
    });
  }
  return {
    async requestDevice(options: Options = {}) {
      if (!options.acceptAllDevices === !options.filters?.length) throw new TypeError("Either 'filters' should be present or 'acceptAllDevices' should be true, but not both.");
      for (const f of options.filters ?? []) { if (!Object.keys(f).length) throw new TypeError("'filters' member must be non-empty to find any devices."); f.services?.forEach(canonicalUuid); }
      const picked = await chooseDevice(ad => matchesRequest(ad, options));
      setGranted([...granted().filter(g => g.id !== picked.id), picked]);
      return deviceFor(picked.id, picked.name);
    },
    async getDevices() { return granted().map(g => deviceFor(g.id, g.name)); },
    async getAvailability() { return nativeCall<boolean>("available").catch(() => false); },
  };
}
