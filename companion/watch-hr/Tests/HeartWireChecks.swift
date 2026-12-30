import Foundation
import CoreBluetooth

@main
enum HeartWireChecks {
    static func main() throws {
        // Exercise the same runtime factory linked into the Watch app, including
        // init ownership, the service's primary bit, and a dynamic notify value.
        for _ in 0..<100 {
            try autoreleasepool {
                let service = try HeartBluetoothFactory.makeService(
                    uuid: CBUUID(string: HeartWire.service), measurementUUID: CBUUID(string: HeartWire.measurement))
                precondition(service.uuid == CBUUID(string: "180D") && service.isPrimary)
                precondition(service.characteristics?.count == 1)
                let characteristic = service.characteristics![0] as! CBMutableCharacteristic
                precondition(characteristic.uuid == CBUUID(string: "2A37"))
                precondition(characteristic.properties == [.notify])
                precondition(characteristic.permissions.isEmpty && characteristic.value == nil)
            }
        }

        let date = Date(timeIntervalSince1970: 1_800_000_000)
        var outbox = HeartOutbox()
        precondition(outbox.next(now: date) == nil)
        precondition(outbox.offer(bpm: 147, date: date, now: date))
        // A full BLE queue must retry unchanged data, then replace it with a
        // newer measurement instead of building up a backlog of old BPM.
        precondition(outbox.next(now: date) == Data([0x00, 147]))
        precondition(outbox.next(now: date.addingTimeInterval(2)) == Data([0x00, 147]))
        precondition(!outbox.offer(bpm: 99, date: date, now: date))
        precondition(!outbox.offer(bpm: 99, date: date.addingTimeInterval(-1), now: date))
        precondition(outbox.offer(bpm: 151, date: date.addingTimeInterval(3), now: date.addingTimeInterval(3)))
        precondition(outbox.next(now: date.addingTimeInterval(4)) == Data([0x00, 151]))
        outbox.sent()
        precondition(outbox.next(now: date.addingTimeInterval(5)) == nil)
        outbox.subscribed()
        precondition(outbox.next(now: date.addingTimeInterval(6)) == Data([0x00, 151]))
        precondition(outbox.next(now: date.addingTimeInterval(19)) == nil)
        outbox.subscribed()
        precondition(outbox.next(now: date.addingTimeInterval(19)) == nil)

        precondition(outbox.offer(bpm: 120, date: date, now: date))
        outbox.clear()
        outbox.subscribed()
        precondition(outbox.next(now: date) == nil, "Stop must discard the previous session")
        precondition(!outbox.offer(bpm: 120, date: date, now: date.addingTimeInterval(16)))
        precondition(!outbox.offer(bpm: 120, date: date.addingTimeInterval(1), now: date))
        precondition(!HeartWire.isFresh(Date(timeIntervalSince1970: .nan), now: date))
        precondition(HeartWire.isFresh(date, now: date.addingTimeInterval(15)))
        for invalid in [-1, 0, 251, 256, Int.max] { precondition(HeartWire.encode(bpm: invalid) == nil) }

        // Actual Swift-produced bytes go through the game's decoder and normal
        // HR GATT connector in check-heart-rate.ts. No copied TS encoder oracle.
        let fixtures = (1...250).map { ["bpm": $0, "bytes": Array(HeartWire.encode(bpm: $0)!)] as [String: Any] }
        let result: [String: Any] = ["service": HeartWire.service, "measurement": HeartWire.measurement,
                                    "nativeChecks": "passed", "fixtures": fixtures]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]))
    }
}
