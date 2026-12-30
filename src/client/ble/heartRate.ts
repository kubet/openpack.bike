// Heart Rate Service connector. GATT specs:
//   Service: 0x180D (heart_rate)
//   Characteristic: 0x2A37 (heart_rate_measurement) — notify
//
// HR Measurement payload (Bluetooth SIG spec):
//   byte 0: flags
//     bit 0: HR value format  (0 = uint8, 1 = uint16)
//     bit 1: sensor contact detected
//     bit 2: sensor contact supported
//     bit 3: energy expended present (uint16, kilojoules)
//     bit 4: RR-interval present (uint16 array, 1/1024-second units)
//   byte 1+: HR
//   [optional] energy expended (uint16, little-endian)
//   [optional] RR intervals (uint16 each, until end of payload)
//
// We accept both uint8 and uint16 HR. Energy expended is parsed but unused.
// RR intervals come back in milliseconds and are exposed via the meta field
// for HRV calculations later (not displayed yet).



export interface HrParsed {
  hr: number;
  rr?: number[];
  contact?: boolean;
  energyKJ?: number;
}

export function parseHrMeasurement(value: DataView): HrParsed {
  if (value.byteLength < 2) throw new Error("HR payload too short");
  const flags = value.getUint8(0);
  const isUint16 = (flags & 0x01) !== 0;
  const contactSupported = (flags & 0x04) !== 0;
  const contactDetected = (flags & 0x02) !== 0;
  const hasEnergy = (flags & 0x08) !== 0;
  const hasRR = (flags & 0x10) !== 0;

  let off = 1;
  if(isUint16&&value.byteLength<3)throw new Error("HR payload too short");
  const hr = isUint16
    ? value.getUint16(off, true)
    : value.getUint8(off);
  off += isUint16 ? 2 : 1;

  let energyKJ: number | undefined;
  if(hasEnergy&&off+2>value.byteLength)throw new Error("HR energy field is truncated");
  if (hasEnergy) {
    energyKJ = value.getUint16(off, true);
    off += 2;
  }

  const rr: number[] = [];
  if(hasRR&&(value.byteLength-off)%2!==0)throw new Error("HR intervals are truncated");
  if (hasRR) {
    while (off + 1 < value.byteLength) {
      const raw = value.getUint16(off, true);
      // 1/1024 s units → ms
      rr.push((raw / 1024) * 1000);
      off += 2;
    }
  }

  return {
    hr,
    rr: hasRR ? rr : undefined,
    contact: contactSupported ? contactDetected : undefined,
    energyKJ,
  };
}
