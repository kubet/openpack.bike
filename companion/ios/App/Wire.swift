import CoreBluetooth
import CryptoKit
import Foundation

/// The bridge's conventions, kept free of UIKit so `Tests/check.sh` runs them on the Mac: UUIDs in
/// Web Bluetooth's form, characteristic properties by their Web Bluetooth names, advertisement
/// fields, the sign-in challenge, and file names from the page.
enum Wire {
    static let base = "-0000-1000-8000-00805f9b34fb"

    /// 128-bit, lower case, as Web Bluetooth writes UUIDs (CoreBluetooth shortens the SIG ones to "180D").
    static func uuid(_ id: CBUUID) -> String { uuid(id.uuidString) }

    static func uuid(_ text: String) -> String {
        let s = text.lowercased()
        switch s.count {
        case 4: return "0000" + s + base
        case 8: return s + base
        default: return s
        }
    }

    /// CoreBluetooth's properties under the names of Web Bluetooth's BluetoothCharacteristicProperties.
    static func properties(_ p: CBCharacteristicProperties) -> [String] {
        let names: [(CBCharacteristicProperties, String)] = [
            (.broadcast, "broadcast"), (.read, "read"), (.writeWithoutResponse, "writeWithoutResponse"), (.write, "write"),
            (.notify, "notify"), (.indicate, "indicate"), (.authenticatedSignedWrites, "authenticatedSignedWrites"),
        ]
        return names.filter { p.contains($0.0) }.map(\.1)
    }

    /// Maker data as the page filters it: the company id (the first two bytes, little-endian) and the rest.
    static func manufacturer(_ data: Data?) -> [[String: Any]] {
        guard let data, data.count >= 2 else { return [] }
        let bytes = [UInt8](data)
        return [["company": Int(bytes[0]) | Int(bytes[1]) << 8, "data": Data(bytes[2...]).base64EncodedString()]]
    }

    /// Service UUIDs a device advertises, in its advertisement and its scan response.
    static func services(_ advertisement: [String: Any]) -> [String] {
        let keys = [CBAdvertisementDataServiceUUIDsKey, CBAdvertisementDataOverflowServiceUUIDsKey]
        return keys.flatMap { (advertisement[$0] as? [CBUUID]) ?? [] }.map(uuid)
    }

    static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// A PKCE pair for the app's Google sign-in: the verifier stays here, the S256 challenge goes out.
    static func pkce() -> (verifier: String, challenge: String) {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let verifier = base64URL(Data(bytes))
        return (verifier, challenge(verifier))
    }

    static func challenge(_ verifier: String) -> String { base64URL(Data(SHA256.hash(data: Data(verifier.utf8)))) }

    /// A file name the page asked for, safe to write in the app's temporary folder.
    static func fileName(_ requested: String) -> String {
        let last = (requested as NSString).lastPathComponent
        let cleaned = String(last.unicodeScalars.map { CharacterSet.alphanumerics.contains($0) || "._- ".unicodeScalars.contains($0) ? Character($0) : "-" })
        let trimmed = cleaned.trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        return trimmed.isEmpty ? "openpack-file" : String(trimmed.prefix(120))
    }
}
