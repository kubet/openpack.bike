import CoreBluetooth
import Foundation

/// CoreBluetooth for the page's Web Bluetooth (src/client/native/bluetooth.ts): scanning for the
/// page's device chooser, and the GATT operations of devices the rider chose. Everything runs on the
/// main queue, like the web view it answers. Answers carry Web Bluetooth's error names, so the game
/// handles them as it does Chrome's.
final class Bluetooth: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    typealias Done = (BridgeError?) -> Void
    typealias Answer<T> = (Result<T, BridgeError>) -> Void

    /// Events for the page: "advert", "value", "disconnected", "bluetooth".
    var emit: ([String: Any]) -> Void = { _ in }

    /// Made on first use, so the Bluetooth permission is asked when the rider pairs, not at launch.
    private var centralManager: CBCentralManager?
    private var central: CBCentralManager {
        if let centralManager { return centralManager }
        let c = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
        centralManager = c
        return c
    }
    private var whenReady: [Done] = []
    private var scanning = false

    /// Per device: what a connection has found and what waits on it.
    private final class Link {
        let peripheral: CBPeripheral
        var connecting: [Done] = []
        var connectTimer: Timer?
        var connected = false
        var servicesFound = false
        var servicesWaiting: [Done] = []
        var characteristicsFound = Set<String>()
        var characteristicsWaiting: [String: [Done]] = [:]
        var reads: [String: [Answer<String>]] = [:]
        var writes: [String: [Done]] = [:]
        var notifies: [String: [Done]] = [:]
        var unsentWrites: [(CBCharacteristic, Data, Done)] = []
        init(_ peripheral: CBPeripheral) { self.peripheral = peripheral }
    }
    private var links: [UUID: Link] = [:]
    private var heard: [UUID: (name: String?, services: Set<String>, sent: Date, rssi: Int)] = [:]

    // MARK: Readiness

    private func ready(_ done: @escaping Done) {
        switch central.state {
        case .poweredOn: done(nil)
        case .unknown, .resetting:
            whenReady.append(done)
            DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
                guard let self, !self.whenReady.isEmpty else { return }
                let waiting = self.whenReady; self.whenReady = []
                waiting.forEach { $0(BridgeError("InvalidStateError", "Bluetooth didn't start. Try again.")) }
            }
        default: done(stateError())
        }
    }

    private func stateError() -> BridgeError? {
        switch central.state {
        case .poweredOn: return nil
        case .poweredOff: return BridgeError("InvalidStateError", "Bluetooth is off. Turn it on in Control Center, then pair again.")
        case .unauthorized: return BridgeError("NotAllowedError", "OpenPack isn't allowed to use Bluetooth. Allow it in Settings → Apps → OpenPack, then pair again.")
        case .unsupported: return BridgeError("NotSupportedError", "This device has no Bluetooth that OpenPack can use.")
        default: return BridgeError("InvalidStateError", "Bluetooth isn't ready yet. Try again.")
        }
    }

    func available(_ answer: @escaping Answer<Bool>) {
        guard centralManager != nil else { return answer(.success(true)) } // not asked yet: assume so, as Chrome does
        answer(.success(central.state == .poweredOn))
    }

    func centralManagerDidUpdateState(_ c: CBCentralManager) {
        let state: String = switch c.state {
        case .poweredOn: "on"
        case .poweredOff: "off"
        case .unauthorized: "unauthorized"
        case .unsupported: "unsupported"
        default: "starting"
        }
        emit(["type": "bluetooth", "state": state])
        if c.state != .unknown && c.state != .resetting {
            let waiting = whenReady; whenReady = []
            let error = stateError()
            waiting.forEach { $0(error) }
        }
        if c.state == .poweredOn, scanning { startScan() }
        if c.state != .poweredOn { for link in links.values where link.connected || !link.connecting.isEmpty { lost(link, error: nil) } }
    }

    // MARK: Scanning (the chooser)

    func scan(_ on: Bool, done: @escaping Done) {
        guard on else {
            scanning = false
            if centralManager?.isScanning == true { central.stopScan() }
            return done(nil)
        }
        ready { [weak self] error in
            guard let self else { return }
            if let error { return done(error) }
            self.scanning = true
            self.heard = [:]
            self.startScan()
            done(nil)
        }
    }

    private func startScan() {
        central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
    }

    func centralManager(_ c: CBCentralManager, didDiscover p: CBPeripheral, advertisementData ad: [String: Any], rssi: NSNumber) {
        guard scanning else { return }
        if links[p.identifier] == nil { links[p.identifier] = Link(p) } // kept: CoreBluetooth drops peripherals no one holds
        let before = heard[p.identifier]
        let name = (ad[CBAdvertisementDataLocalNameKey] as? String) ?? p.name ?? before?.name
        let services = (before?.services ?? []).union(Wire.services(ad))
        let level = rssi.intValue == 127 ? (before?.rssi ?? -100) : rssi.intValue
        // Each device at most once a second unless something new was heard: the list stays calm.
        let fresh = before == nil || name != before?.name || services != before?.services
        guard fresh || Date().timeIntervalSince(before!.sent) > 1 else { return }
        heard[p.identifier] = (name, services, Date(), level)
        emit(["type": "advert", "id": p.identifier.uuidString, "name": name ?? NSNull(), "rssi": level,
              "services": Array(services), "manufacturer": Wire.manufacturer(ad[CBAdvertisementDataManufacturerDataKey] as? Data)])
    }

    // MARK: Connecting

    private func link(_ id: String) -> Link? { UUID(uuidString: id).flatMap { links[$0] } }

    func connect(_ id: String, done: @escaping Done) {
        ready { [weak self] error in
            guard let self else { return }
            if let error { return done(error) }
            guard let uuid = UUID(uuidString: id) else { return done(BridgeError("NotFoundError", "Unknown device.")) }
            if self.links[uuid] == nil, let p = self.central.retrievePeripherals(withIdentifiers: [uuid]).first { self.links[uuid] = Link(p) }
            guard let link = self.links[uuid] else { return done(BridgeError("NetworkError", "This device isn't known any more. Pair it again.")) }
            if link.connected && link.peripheral.state == .connected { return done(nil) }
            link.peripheral.delegate = self
            link.connecting.append(done)
            guard link.connecting.count == 1 else { return }
            self.central.connect(link.peripheral, options: nil)
            // CoreBluetooth waits for ever for a device that's asleep or out of range; Chrome gives up.
            link.connectTimer = Timer.scheduledTimer(withTimeInterval: 15, repeats: false) { [weak self] _ in
                guard let self, !link.connecting.isEmpty else { return }
                self.central.cancelPeripheralConnection(link.peripheral)
                self.finishConnecting(link, BridgeError("NetworkError", "\(link.peripheral.name ?? "The device") didn't answer. Wake it and try again."))
            }
        }
    }

    private func finishConnecting(_ link: Link, _ error: BridgeError?) {
        link.connectTimer?.invalidate(); link.connectTimer = nil
        let waiting = link.connecting; link.connecting = []
        waiting.forEach { $0(error) }
    }

    func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) {
        guard let link = links[p.identifier] else { return }
        link.connected = true
        link.servicesFound = false; link.characteristicsFound = []
        finishConnecting(link, nil)
    }

    func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
        guard let link = links[p.identifier] else { return }
        finishConnecting(link, BridgeError("NetworkError", error?.localizedDescription ?? "Couldn't connect. Wake the device and try again."))
    }

    func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
        guard let link = links[p.identifier] else { return }
        lost(link, error: error)
    }

    /// The link is gone (dropped, or let go): every wait on it ends, and the page hears it once.
    private func lost(_ link: Link, error: Error?) {
        let wasConnected = link.connected
        link.connected = false
        let gone = BridgeError("NetworkError", "GATT Server is disconnected. Cannot perform GATT operations. (Re)connect first with `device.gatt.connect`.")
        finishConnecting(link, BridgeError("NetworkError", error?.localizedDescription ?? "Connection cancelled."))
        let services = link.servicesWaiting; link.servicesWaiting = []
        services.forEach { $0(gone) }
        let characteristics = link.characteristicsWaiting.values.flatMap { $0 }; link.characteristicsWaiting = [:]
        characteristics.forEach { $0(gone) }
        let reads = link.reads.values.flatMap { $0 }; link.reads = [:]
        reads.forEach { $0(.failure(gone)) }
        let writes = link.writes.values.flatMap { $0 } + link.unsentWrites.map(\.2); link.writes = [:]; link.unsentWrites = []
        writes.forEach { $0(gone) }
        let notifies = link.notifies.values.flatMap { $0 }; link.notifies = [:]
        notifies.forEach { $0(gone) }
        link.servicesFound = false; link.characteristicsFound = []
        if wasConnected { emit(["type": "disconnected", "id": link.peripheral.identifier.uuidString]) }
    }

    func disconnect(_ id: String, done: @escaping Done) {
        guard let link = link(id), centralManager != nil else { return done(nil) }
        if link.connected || !link.connecting.isEmpty { central.cancelPeripheralConnection(link.peripheral) }
        // A connection still being made ends now, so the next connect() starts afresh.
        finishConnecting(link, BridgeError("AbortError", "Connection attempt was cancelled by disconnect()."))
        done(nil)
    }

    // MARK: GATT

    private func connected(_ id: String) -> Result<Link, BridgeError> {
        guard let link = link(id), link.connected, link.peripheral.state == .connected else {
            return .failure(BridgeError("NetworkError", "GATT Server is disconnected. Cannot perform GATT operations. (Re)connect first with `device.gatt.connect`."))
        }
        return .success(link)
    }

    /// All of a device's services, found once a connection (as Chrome does), filtered by the request.
    func services(_ id: String, service: String?, answer: @escaping Answer<[String]>) {
        switch connected(id) {
        case .failure(let e): answer(.failure(e))
        case .success(let link):
            let reply: Done = { error in
                if let error { return answer(.failure(error)) }
                let all = (link.peripheral.services ?? []).map { Wire.uuid($0.uuid) }
                answer(.success(service.map { s in all.filter { $0 == s } } ?? all))
            }
            if link.servicesFound { return reply(nil) }
            link.servicesWaiting.append(reply)
            if link.servicesWaiting.count == 1 { link.peripheral.discoverServices(nil) }
        }
    }

    func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        guard let link = links[p.identifier] else { return }
        link.servicesFound = error == nil
        let waiting = link.servicesWaiting; link.servicesWaiting = []
        waiting.forEach { $0(error.map { BridgeError("NetworkError", $0.localizedDescription) }) }
    }

    private func service(_ link: Link, _ uuid: String) -> CBService? {
        link.peripheral.services?.first { Wire.uuid($0.uuid) == uuid }
    }

    func characteristics(_ id: String, service uuid: String, characteristic: String?, answer: @escaping Answer<[[String: Any]]>) {
        switch connected(id) {
        case .failure(let e): answer(.failure(e))
        case .success(let link):
            guard let service = service(link, uuid) else { return answer(.failure(BridgeError("NotFoundError", "No Services matching UUID \(uuid) found in Device."))) }
            let reply: Done = { error in
                if let error { return answer(.failure(error)) }
                let all = (service.characteristics ?? []).map { ["uuid": Wire.uuid($0.uuid), "properties": Wire.properties($0.properties)] as [String: Any] }
                answer(.success(characteristic.map { c in all.filter { $0["uuid"] as? String == c } } ?? all))
            }
            if link.characteristicsFound.contains(uuid) { return reply(nil) }
            link.characteristicsWaiting[uuid, default: []].append(reply)
            if link.characteristicsWaiting[uuid]!.count == 1 { link.peripheral.discoverCharacteristics(nil, for: service) }
        }
    }

    func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard let link = links[p.identifier] else { return }
        let uuid = Wire.uuid(service.uuid)
        if error == nil { link.characteristicsFound.insert(uuid) }
        let waiting = link.characteristicsWaiting[uuid] ?? []; link.characteristicsWaiting[uuid] = nil
        waiting.forEach { $0(error.map { BridgeError("NetworkError", $0.localizedDescription) }) }
    }

    private func characteristic(_ id: String, _ serviceUUID: String, _ uuid: String) -> Result<(Link, CBCharacteristic), BridgeError> {
        connected(id).flatMap { link in
            guard let c = service(link, serviceUUID)?.characteristics?.first(where: { Wire.uuid($0.uuid) == uuid }) else {
                return .failure(BridgeError("InvalidStateError", "GATT Characteristic no longer exists."))
            }
            return .success((link, c))
        }
    }

    private static func key(_ c: CBCharacteristic) -> String { "\(c.service.map { Wire.uuid($0.uuid) } ?? "")|\(Wire.uuid(c.uuid))" }

    func read(_ id: String, service: String, characteristic uuid: String, answer: @escaping Answer<String>) {
        switch characteristic(id, service, uuid) {
        case .failure(let e): answer(.failure(e))
        case .success(let (link, c)):
            link.reads[Self.key(c), default: []].append(answer)
            link.peripheral.readValue(for: c)
        }
    }

    func write(_ id: String, service: String, characteristic uuid: String, value: Data, withResponse: Bool, done: @escaping Done) {
        switch characteristic(id, service, uuid) {
        case .failure(let e): done(e)
        case .success(let (link, c)):
            if withResponse {
                link.writes[Self.key(c), default: []].append(done)
                link.peripheral.writeValue(value, for: c, type: .withResponse)
            } else {
                link.unsentWrites.append((c, value, done))
                flushWrites(link)
            }
        }
    }

    private func flushWrites(_ link: Link) {
        while let next = link.unsentWrites.first, link.peripheral.canSendWriteWithoutResponse {
            let (c, value, done) = next
            link.unsentWrites.removeFirst()
            link.peripheral.writeValue(value, for: c, type: .withoutResponse)
            done(nil)
        }
    }

    func peripheralIsReady(toSendWriteWithoutResponse p: CBPeripheral) {
        if let link = links[p.identifier] { flushWrites(link) }
    }

    func notify(_ id: String, service: String, characteristic uuid: String, on: Bool, done: @escaping Done) {
        switch characteristic(id, service, uuid) {
        case .failure(let e): done(e)
        case .success(let (link, c)):
            if c.isNotifying == on && link.notifies[Self.key(c)] == nil { return done(nil) }
            link.notifies[Self.key(c), default: []].append(done)
            link.peripheral.setNotifyValue(on, for: c)
        }
    }

    func peripheral(_ p: CBPeripheral, didUpdateValueFor c: CBCharacteristic, error: Error?) {
        guard let link = links[p.identifier] else { return }
        let key = Self.key(c)
        // A read's answer and a notification arrive the same way: a waiting read takes it.
        if var reads = link.reads[key], !reads.isEmpty {
            let answer = reads.removeFirst()
            link.reads[key] = reads.isEmpty ? nil : reads
            if let error { return answer(.failure(BridgeError("NetworkError", error.localizedDescription))) }
            return answer(.success((c.value ?? Data()).base64EncodedString()))
        }
        guard error == nil, let value = c.value, let service = c.service else { return }
        emit(["type": "value", "id": p.identifier.uuidString, "service": Wire.uuid(service.uuid), "characteristic": Wire.uuid(c.uuid), "value": value.base64EncodedString()])
    }

    func peripheral(_ p: CBPeripheral, didWriteValueFor c: CBCharacteristic, error: Error?) {
        guard let link = links[p.identifier], var writes = link.writes[Self.key(c)], !writes.isEmpty else { return }
        let done = writes.removeFirst()
        link.writes[Self.key(c)] = writes.isEmpty ? nil : writes
        done(error.map { BridgeError("NetworkError", $0.localizedDescription) })
    }

    func peripheral(_ p: CBPeripheral, didUpdateNotificationStateFor c: CBCharacteristic, error: Error?) {
        guard let link = links[p.identifier], var waiting = link.notifies[Self.key(c)], !waiting.isEmpty else { return }
        let done = waiting.removeFirst()
        link.notifies[Self.key(c)] = waiting.isEmpty ? nil : waiting
        done(error.map { BridgeError("NetworkError", $0.localizedDescription) })
    }
}
