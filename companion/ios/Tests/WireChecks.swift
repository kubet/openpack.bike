import CoreBluetooth
import Foundation

// Checks of App/Wire.swift on the Mac (Tests/check.sh): the forms the page relies on.
var failures = 0
func check(_ label: String, _ ok: Bool, _ detail: @autoclosure () -> String = "") {
    print("\(ok ? "PASS" : "FAIL")  \(label)\(ok ? "" : "  (\(detail()))")")
    if !ok { failures += 1 }
}

@main
struct WireChecks {
    static func main() {
        check("SIG UUIDs widen to Web Bluetooth's form", Wire.uuid(CBUUID(string: "180D")) == "0000180d-0000-1000-8000-00805f9b34fb", Wire.uuid(CBUUID(string: "180D")))
        check("full UUIDs are lower-cased", Wire.uuid(CBUUID(string: "6E40FEC1-B5A3-F393-E0A9-E50E24DCCA9E")) == "6e40fec1-b5a3-f393-e0a9-e50e24dcca9e")
        check("32-bit UUIDs widen", Wire.uuid("0000FC82") == "0000fc82-0000-1000-8000-00805f9b34fb")
        check("a widened UUID stays as it is", Wire.uuid(CBUUID(string: "0000180d-0000-1000-8000-00805f9b34fb")) == "0000180d-0000-1000-8000-00805f9b34fb", Wire.uuid(CBUUID(string: "0000180d-0000-1000-8000-00805f9b34fb")))
        check("properties use Web Bluetooth's names", Wire.properties([.read, .write, .indicate]) == ["read", "write", "indicate"], "\(Wire.properties([.read, .write, .indicate]))")
        let maker = Wire.manufacturer(Data([0x4a, 0x09, 0x0b, 0x01]))
        check("maker data: company little-endian, then the rest", maker.first?["company"] as? Int == 0x094a && maker.first?["data"] as? String == Data([0x0b, 0x01]).base64EncodedString(), "\(maker)")
        check("too-short maker data is none", Wire.manufacturer(Data([0x4a])).isEmpty)
        let ad: [String: Any] = [CBAdvertisementDataServiceUUIDsKey: [CBUUID(string: "1826")], CBAdvertisementDataOverflowServiceUUIDsKey: [CBUUID(string: "180D")]]
        check("advertised services include the overflow area", Wire.services(ad) == ["00001826-0000-1000-8000-00805f9b34fb", "0000180d-0000-1000-8000-00805f9b34fb"], "\(Wire.services(ad))")
        // RFC 7636 appendix B: the verifier and challenge the backend checks against.
        check("S256 challenge matches RFC 7636", Wire.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", Wire.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
        let pair = Wire.pkce()
        check("a fresh PKCE pair: 43-character verifier, its own challenge", pair.verifier.count == 43 && Wire.challenge(pair.verifier) == pair.challenge && pair.verifier != Wire.pkce().verifier)
        check("file names: no folders or odd characters", Wire.fileName("../../etc/passwd") == "passwd" && Wire.fileName("ride: alpine/loop?.fit") == "loop-.fit" && Wire.fileName("..") == "openpack-file", "\(Wire.fileName("ride: alpine/loop?.fit"))")
        check("file names keep a ride's name", Wire.fileName("openpack-alpine-loop-2026-10-02-2207.fit") == "openpack-alpine-loop-2026-10-02-2207.fit")
        print(failures == 0 ? "\nAll wire checks passed." : "\n\(failures) failed.")
        exit(failures == 0 ? 0 : 1)
    }
}
