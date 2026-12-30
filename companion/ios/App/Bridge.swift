import Foundation
import UIKit
import WebKit

/// A failure the page receives as a DOMException with this name and message.
struct BridgeError: Error {
    let name: String
    let message: String
    init(_ name: String, _ message: String) { self.name = name; self.message = message }
}

/// What the page asks the app for (src/client/native/bridge.ts): `webkit.messageHandlers.openpack`
/// with { op, ...args }, answered { ok: true, value } or { ok: false, error: { name, message } };
/// events go to `window.__openpackNative`. Only OpenPack's own page, in the main frame, is answered.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var webView: WKWebView?
    /// The page's origin is ours (WebViewController.isHome).
    var trusts: (WKSecurityOrigin) -> Bool = { _ in false }
    var signIn: (URL, @escaping (Result<Any, BridgeError>) -> Void) -> Void = { _, answer in answer(.failure(BridgeError("NotSupportedError", "Sign-in isn't available."))) }
    var save: (String, Data, @escaping (BridgeError?) -> Void) -> Void = { _, _, done in done(BridgeError("NotSupportedError", "Saving isn't available.")) }
    var log: (String) -> Void = { _ in }
    let bluetooth = Bluetooth()

    override init() {
        super.init()
        bluetooth.emit = { [weak self] event in self?.emit(event) }
    }

    func emit(_ event: [String: Any]) {
        webView?.callAsyncJavaScript("window.__openpackNative && window.__openpackNative(event)", arguments: ["event": event], in: nil, in: .page, completionHandler: nil)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let reply: (Result<Any, BridgeError>) -> Void = { result in
            switch result {
            case .success(let value): replyHandler(["ok": true, "value": value], nil)
            case .failure(let e): replyHandler(["ok": false, "error": ["name": e.name, "message": e.message]], nil)
            }
        }
        let done: (BridgeError?) -> Void = { error in reply(error.map { .failure($0) } ?? .success(NSNull())) }
        guard message.frameInfo.isMainFrame, trusts(message.frameInfo.securityOrigin) else {
            return reply(.failure(BridgeError("SecurityError", "Only OpenPack's own page can use the app.")))
        }
        guard let body = message.body as? [String: Any], let op = body["op"] as? String else {
            return reply(.failure(BridgeError("TypeError", "Not a request.")))
        }
        let id = body["id"] as? String ?? "", service = body["service"] as? String ?? "", characteristic = body["characteristic"] as? String ?? ""
        switch op {
        case "available": bluetooth.available { reply($0.map { $0 as Any }) }
        case "scan": bluetooth.scan(body["on"] as? Bool ?? false, done: done)
        case "connect": bluetooth.connect(id, done: done)
        case "disconnect": bluetooth.disconnect(id, done: done)
        case "services": bluetooth.services(id, service: body["service"] as? String) { reply($0.map { $0 as Any }) }
        case "characteristics": bluetooth.characteristics(id, service: service, characteristic: body["characteristic"] as? String) { reply($0.map { $0 as Any }) }
        case "read": bluetooth.read(id, service: service, characteristic: characteristic) { reply($0.map { $0 as Any }) }
        case "write":
            guard let value = (body["value"] as? String).flatMap({ Data(base64Encoded: $0) }) else { return reply(.failure(BridgeError("TypeError", "No value to write."))) }
            bluetooth.write(id, service: service, characteristic: characteristic, value: value, withResponse: body["withResponse"] as? Bool ?? true, done: done)
        case "notify": bluetooth.notify(id, service: service, characteristic: characteristic, on: body["on"] as? Bool ?? false, done: done)
        case "awake":
            UIApplication.shared.isIdleTimerDisabled = body["on"] as? Bool ?? false
            done(nil)
        case "save":
            guard let name = body["name"] as? String, let data = (body["data"] as? String).flatMap({ Data(base64Encoded: $0) }) else { return reply(.failure(BridgeError("TypeError", "No file to save."))) }
            save(name, data, done)
        case "googleSignIn":
            guard let url = (body["url"] as? String).flatMap(URL.init(string:)) else { return reply(.failure(BridgeError("TypeError", "No sign-in address."))) }
            signIn(url, reply)
        case "log":
            log(body["message"] as? String ?? "")
            done(nil)
        default: reply(.failure(BridgeError("NotSupportedError", "This version of the app can't do \(op). Update it.")))
        }
    }
}
