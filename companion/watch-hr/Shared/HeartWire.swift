import Foundation

/// Bluetooth SIG Heart Rate Service, with uint8 BPM and no optional fields.
/// HealthKit does not expose electrode contact or beat-to-beat RR here, so the
/// flags deliberately do not claim either. A missing sample is never zero BPM.
enum HeartWire {
    static let name = "OpenPack HR"
    static let service = "180D"
    static let measurement = "2A37"
    static let maxAge: TimeInterval = 15

    static func encode(bpm: Int) -> Data? {
        guard (1...250).contains(bpm) else { return nil }
        return Data([0x00, UInt8(bpm)])
    }

    static func isFresh(_ date: Date, now: Date = Date()) -> Bool {
        let age = now.timeIntervalSince(date)
        return age.isFinite && age >= 0 && age <= maxAge
    }
}

/// One bounded notification slot: backpressure replaces old measurements,
/// retries never refresh timestamps, and Stop removes the previous session.
struct HeartOutbox {
    private var latest: (date: Date, packet: Data)?
    private var pending = false

    mutating func offer(bpm: Int, date: Date, now: Date = Date()) -> Bool {
        guard HeartWire.isFresh(date, now: now), let packet = HeartWire.encode(bpm: bpm),
              latest.map({ date > $0.date }) ?? true else { return false }
        latest = (date, packet)
        pending = true
        return true
    }

    mutating func next(now: Date = Date()) -> Data? {
        guard let latest else { return nil }
        guard HeartWire.isFresh(latest.date, now: now) else { clear(); return nil }
        return pending ? latest.packet : nil
    }

    mutating func subscribed() { pending = latest != nil }
    mutating func sent() { pending = false }
    mutating func clear() { latest = nil; pending = false }
}
