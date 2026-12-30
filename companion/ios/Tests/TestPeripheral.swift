import CoreBluetooth
import Foundation

// "OpenPack Test": the Mac as a heart strap and a trainer's control point, for the app's on-phone
// self-test (App/SelfTest.swift). Heart rate 180D/2A37 notifies 120, 121, … once a second; the
// fitness machine 1826 has features 2ACC to read and a control point 2AD9 that answers every
// command with success (0x80, the command, 0x01), as FTMS trainers do. Prints what the phone does.
//   Tests/peripheral.sh [seconds]
let hrService = CBUUID(string: "180D"), hrMeasurement = CBUUID(string: "2A37")
let ftmsService = CBUUID(string: "1826"), ftmsFeature = CBUUID(string: "2ACC"), ftmsControl = CBUUID(string: "2AD9")

final class Peripheral: NSObject, CBPeripheralManagerDelegate {
    var manager: CBPeripheralManager!
    let measurement = CBMutableCharacteristic(type: hrMeasurement, properties: [.notify], value: nil, permissions: [.readable])
    let control = CBMutableCharacteristic(type: ftmsControl, properties: [.write, .indicate], value: nil, permissions: [.writeable])
    let feature = CBMutableCharacteristic(type: ftmsFeature, properties: [.read], value: Data([0x02, 0x40, 0x00, 0x00, 0x08, 0x20, 0x00, 0x00]), permissions: [.readable])
    var bpm: UInt8 = 120

    func peripheralManagerDidUpdateState(_ m: CBPeripheralManager) {
        print("bluetooth state \(m.state.rawValue)")
        guard m.state == .poweredOn else { return }
        let hr = CBMutableService(type: hrService, primary: true)
        hr.characteristics = [measurement]
        let ftms = CBMutableService(type: ftmsService, primary: true)
        ftms.characteristics = [feature, control]
        m.add(hr)
        m.add(ftms)
        m.startAdvertising([CBAdvertisementDataLocalNameKey: "OpenPack Test", CBAdvertisementDataServiceUUIDsKey: [hrService, ftmsService]])
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.bpm = self.bpm >= 160 ? 120 : self.bpm + 1
            self.manager.updateValue(Data([0x00, self.bpm]), for: self.measurement, onSubscribedCentrals: nil)
        }
    }

    func peripheralManagerDidStartAdvertising(_ m: CBPeripheralManager, error: Error?) { print(error.map { "advertising failed: \($0)" } ?? "advertising as OpenPack Test") }
    func peripheralManager(_ m: CBPeripheralManager, central: CBCentral, didSubscribeTo c: CBCharacteristic) { print("subscribed \(c.uuid)") }
    func peripheralManager(_ m: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom c: CBCharacteristic) { print("unsubscribed \(c.uuid)") }

    func peripheralManager(_ m: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
        print("read \(request.characteristic.uuid)")
        request.value = feature.value
        m.respond(to: request, withResult: .success)
    }

    func peripheralManager(_ m: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        for request in requests {
            let bytes = [UInt8](request.value ?? Data())
            print("write \(request.characteristic.uuid) \(bytes.map { String(format: "%02x", $0) }.joined(separator: " "))")
            m.respond(to: request, withResult: .success)
            if let command = bytes.first { m.updateValue(Data([0x80, command, 0x01]), for: control, onSubscribedCentrals: nil) }
        }
    }
}

setvbuf(stdout, nil, _IOLBF, 0)
let peripheral = Peripheral()
peripheral.manager = CBPeripheralManager(delegate: peripheral, queue: .main)
let seconds = CommandLine.arguments.dropFirst().first.flatMap(Double.init) ?? 120
DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { print("done"); exit(0) }
RunLoop.main.run()
