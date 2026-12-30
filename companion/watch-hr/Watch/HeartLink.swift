import Foundation
import CoreBluetooth
import Combine

/// A Heart Rate Service peripheral. Any standard BLE HR receiver can subscribe.
/// All state belongs to the main queue; each Start owns a new manager so late
/// service/advertising callbacks from a stopped session cannot revive it.
final class HeartLink: NSObject, ObservableObject, CBPeripheralManagerDelegate {
    @Published private(set) var status = "Ready to broadcast"
    @Published private(set) var connected = false
    var onFailure: ((String) -> Void)?
    private var manager: CBPeripheralManager?
    private var service: CBMutableService?
    private var measurement: CBMutableCharacteristic?
    private var subscribers = Set<UUID>()
    private var outbox = HeartOutbox()
    private var serviceReady = false

    func start() {
        guard manager == nil else { return }
        status = "Starting Bluetooth…"
        // This initializer is exposed by the watchOS SDK. Its callbacks use
        // the main queue. The typed delegate/queue initializers are unavailable.
        let peripheral = CBPeripheralManager()
        manager = peripheral
        peripheral.delegate = self
        if peripheral.state != .unknown { peripheralManagerDidUpdateState(peripheral) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self, weak peripheral] in
            guard let self, let peripheral, self.manager === peripheral,
                  peripheral.state == .unknown || peripheral.state == .resetting else { return }
            self.fail("Bluetooth did not become ready. Check Bluetooth in Settings, then retry.")
        }
    }

    func send(bpm: Int, date: Date) {
        guard manager != nil, outbox.offer(bpm: bpm, date: date) else { return }
        sendPending()
    }

    func stop() {
        let old = manager
        manager = nil
        old?.delegate = nil
        if old?.state == .poweredOn {
            old?.stopAdvertising()
            old?.removeAllServices()
        }
        service = nil
        measurement = nil
        serviceReady = false
        subscribers.removeAll()
        outbox.clear()
        connected = false
        status = "Stopped"
    }

    private func fail(_ message: String) {
        stop()
        status = message
        onFailure?(message)
    }

    private func publish(_ peripheral: CBPeripheralManager) {
        guard service == nil else { return }
        do {
            let service = try HeartBluetoothFactory.makeService(
                uuid: CBUUID(string: HeartWire.service), measurementUUID: CBUUID(string: HeartWire.measurement))
            guard let measurement = service.characteristics?.first as? CBMutableCharacteristic else {
                fail("Could not create the Bluetooth heart-rate service.")
                return
            }
            self.service = service
            self.measurement = measurement
            status = "Publishing heart-rate sensor…"
            peripheral.removeAllServices()
            peripheral.add(service)
        } catch { fail(error.localizedDescription) }
    }

    private func advertise(_ peripheral: CBPeripheralManager) {
        guard peripheral === manager, peripheral.state == .poweredOn, serviceReady,
              !peripheral.isAdvertising else { return }
        peripheral.startAdvertising([
            CBAdvertisementDataServiceUUIDsKey: [CBUUID(string: HeartWire.service)],
            CBAdvertisementDataLocalNameKey: HeartWire.name
        ])
    }

    private func sendPending() {
        guard let peripheral = manager, peripheral.state == .poweredOn, serviceReady,
              !subscribers.isEmpty, let measurement, let packet = outbox.next() else { return }
        if peripheral.updateValue(packet, for: measurement, onSubscribedCentrals: nil) {
            outbox.sent()
            status = "Connected · sending heart rate"
        }
        // If the queue is full, keep only the newest sample. CoreBluetooth calls
        // peripheralManagerIsReady when it can accept another notification.
    }

    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        guard peripheral === manager else { return }
        if peripheral.state != .poweredOn {
            service = nil
            measurement = nil
            serviceReady = false
            subscribers.removeAll()
            connected = false
        }
        switch peripheral.state {
        case .poweredOn: publish(peripheral)
        case .poweredOff: status = "Turn Bluetooth on in Settings"
        case .unauthorized: fail("Allow Bluetooth for Watch HR in Settings, then retry.")
        case .unsupported: fail("Bluetooth broadcasting is unavailable on this watch.")
        case .resetting: status = "Restarting Bluetooth…"
        case .unknown: status = "Starting Bluetooth…"
        @unknown default: fail("Bluetooth is unavailable. Try again.")
        }
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        guard peripheral === manager, service === self.service else { return }
        if let error { fail("Heart-rate service: \(error.localizedDescription)"); return }
        serviceReady = true
        advertise(peripheral)
    }

    func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
        guard peripheral === manager else { return }
        if let error { fail("Bluetooth broadcast: \(error.localizedDescription)"); return }
        if !connected { status = "Choose OpenPack HR in your ride" }
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral,
                           didSubscribeTo characteristic: CBCharacteristic) {
        guard peripheral === manager, characteristic === measurement else { return }
        subscribers.insert(central.identifier)
        connected = true
        status = "Connected · measuring…"
        outbox.subscribed()
        sendPending()
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral,
                           didUnsubscribeFrom characteristic: CBCharacteristic) {
        guard peripheral === manager, characteristic === measurement else { return }
        subscribers.remove(central.identifier)
        connected = !subscribers.isEmpty
        if !connected {
            status = "Choose OpenPack HR in your ride"
            advertise(peripheral)
        }
    }

    func peripheralManagerIsReady(toUpdateSubscribers peripheral: CBPeripheralManager) {
        guard peripheral === manager else { return }
        sendPending()
    }
}
