import AuthenticationServices
import SafariServices
import UIKit
import WebKit

/// OpenPack in a web view, with what Safari can't give it (Bridge.swift). Our own pages stay in the
/// app (and Strava's sign-in, which returns to them); any other link opens in Safari's in-app view.
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, ASWebAuthenticationPresentationContextProviding {
    static let background = UIColor(red: 0x0e / 255, green: 0x11 / 255, blue: 0x17 / 255, alpha: 1)
    /// Hosts that sign the rider in to a connected app and send them back to OpenPack.
    private static let signInHosts = ["strava.com", "www.strava.com"]

    /// https://openpack.bike, or a development server: `-OPBaseURL http://192.168.1.20:3000` at launch.
    let home: URL = {
        let text = UserDefaults.standard.string(forKey: "OPBaseURL") ?? Bundle.main.object(forInfoDictionaryKey: "OPBaseURL") as? String
        return text.flatMap(URL.init(string:)) ?? URL(string: "https://openpack.bike")!
    }()

    private let bridge = Bridge()
    private var webView: WKWebView!
    private let offline = UIView()
    private var signInSession: ASWebAuthenticationSession?

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.applicationNameForUserAgent = "Mobile/15E148 OpenPackApp/\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1")"
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "openpack")
        #if DEBUG
        if let script = SelfTest.script { config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true)) }
        #endif

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = Self.background
        webView.scrollView.backgroundColor = Self.background
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsBackForwardNavigationGestures = false
        #if DEBUG
        webView.isInspectable = true
        #endif

        let root = UIView()
        root.backgroundColor = Self.background
        webView.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(webView)
        // The site is laid out for a browser's window: it stays clear of the notch, the island and
        // the home indicator, which show the site's own background.
        let safe = root.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: safe.topAnchor), webView.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: safe.leadingAnchor), webView.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
        ])
        buildOffline(in: root)
        view = root
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        bridge.webView = webView
        bridge.trusts = { [weak self] origin in self?.isHome(origin) ?? false }
        bridge.signIn = { [weak self] url, answer in self?.signIn(url, answer: answer) }
        bridge.save = { [weak self] name, data, done in self?.share(name, data, done: done) }
        bridge.log = { message in print("[openpack] \(message)"); fflush(stdout) }
        webView.load(URLRequest(url: home))
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    // MARK: Where pages open

    private func isHome(_ url: URL) -> Bool { url.scheme == home.scheme && url.host == home.host && url.port == home.port }
    private func isHome(_ origin: WKSecurityOrigin) -> Bool {
        origin.protocol == home.scheme && origin.host == home.host && (origin.port == 0 ? nil : origin.port) == home.port
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if ["about", "blob", "data"].contains(url.scheme ?? "") || action.targetFrame?.isMainFrame == false || isHome(url) || Self.signInHosts.contains(url.host ?? "") {
            return decisionHandler(.allow)
        }
        decisionHandler(.cancel)
        open(url)
    }

    /// target=_blank and window.open (Garmin's import page, map credits): Safari's in-app view.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if isHome(url) { webView.load(URLRequest(url: url)) } else { open(url) }
        }
        return nil
    }

    private func open(_ url: URL) {
        if url.scheme == "http" || url.scheme == "https" {
            let safari = SFSafariViewController(url: url)
            safari.preferredControlTintColor = UIColor(red: 0xf0 / 255, green: 0xc9 / 255, blue: 0x3a / 255, alpha: 1)
            present(safari, animated: true)
        } else {
            UIApplication.shared.open(url)
        }
    }

    // MARK: Loading, offline, crashes

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { offline.isHidden = true }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }

    private func failed(_ error: Error) {
        let e = error as NSError
        // Cancelled loads (a new one started, a link sent elsewhere) aren't failures.
        if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
        if webView.url == nil || e.domain == NSURLErrorDomain { offline.isHidden = false }
    }

    /// iOS ended the page's process (memory, a long time in the background): load it again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let url = webView.url, isHome(url) { webView.load(URLRequest(url: url)) } else { webView.load(URLRequest(url: home)) }
    }

    private func buildOffline(in root: UIView) {
        let title = UILabel(), detail = UILabel(), retry = UIButton(type: .system)
        title.text = "CAN'T REACH OPENPACK"
        title.font = .systemFont(ofSize: 22, weight: .heavy)
        title.textColor = .white
        detail.text = "Check your connection, then try again."
        detail.font = .systemFont(ofSize: 15)
        detail.textColor = UIColor(white: 0.75, alpha: 1)
        detail.numberOfLines = 0
        detail.textAlignment = .center
        var button = UIButton.Configuration.filled()
        button.title = "TRY AGAIN"
        button.baseBackgroundColor = UIColor(red: 0xf0 / 255, green: 0xc9 / 255, blue: 0x3a / 255, alpha: 1)
        button.baseForegroundColor = UIColor(red: 0x14 / 255, green: 0x15 / 255, blue: 0x0b / 255, alpha: 1)
        button.cornerStyle = .fixed
        button.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 22, bottom: 12, trailing: 22)
        retry.configuration = button
        retry.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.offline.isHidden = true
            if let url = self.webView.url, self.isHome(url) { self.webView.reload() } else { self.webView.load(URLRequest(url: self.home)) }
        }, for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [title, detail, retry])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 14
        stack.setCustomSpacing(24, after: detail)
        offline.isHidden = true
        offline.backgroundColor = Self.background
        [offline, stack].forEach { $0.translatesAutoresizingMaskIntoConstraints = false }
        offline.addSubview(stack)
        root.addSubview(offline)
        NSLayoutConstraint.activate([
            offline.leadingAnchor.constraint(equalTo: root.leadingAnchor), offline.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            offline.topAnchor.constraint(equalTo: root.topAnchor), offline.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            stack.centerYAnchor.constraint(equalTo: offline.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: offline.layoutMarginsGuide.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: offline.layoutMarginsGuide.trailingAnchor, constant: -16),
        ])
    }

    // MARK: Google sign-in

    /// Google refuses sign-ins in an app's web view, so it runs in the system's sign-in sheet. The
    /// sheet ends at openpack://google with a code; the page redeems it with the verifier that only
    /// this app holds (backend: googleApp), for a session in this web view.
    private func signIn(_ start: URL, answer: @escaping (Result<Any, BridgeError>) -> Void) {
        guard isHome(start), signInSession == nil, var parts = URLComponents(url: start, resolvingAgainstBaseURL: false) else {
            return answer(.failure(BridgeError("InvalidStateError", "A sign-in is already open.")))
        }
        let pkce = Wire.pkce()
        parts.queryItems = (parts.queryItems ?? []).filter { $0.name != "app" } + [URLQueryItem(name: "app", value: pkce.challenge)]
        guard let url = parts.url else { return answer(.failure(BridgeError("TypeError", "Bad sign-in address."))) }
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "openpack") { [weak self] back, error in
            DispatchQueue.main.async {
                self?.signInSession = nil
                if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin { return answer(.success(NSNull())) }
                if let error { return answer(.failure(BridgeError("NetworkError", error.localizedDescription))) }
                let items = URLComponents(url: back!, resolvingAgainstBaseURL: false)?.queryItems ?? []
                if let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty {
                    answer(.success(["code": code, "verifier": pkce.verifier]))
                } else {
                    answer(.success(["error": items.first(where: { $0.name == "error" })?.value ?? "Google sign-in didn't finish. Try again."]))
                }
            }
        }
        session.presentationContextProvider = self
        #if DEBUG
        // Automated checks skip the system's "wants to use … to sign in" prompt (no shared cookies).
        session.prefersEphemeralWebBrowserSession = UserDefaults.standard.bool(forKey: "OPEphemeralSignIn")
        #endif
        signInSession = session
        if !session.start() {
            signInSession = nil
            answer(.failure(BridgeError("InvalidStateError", "The sign-in sheet didn't open. Try again.")))
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { view.window ?? ASPresentationAnchor() }

    // MARK: Files

    /// A file the page made (a ride's .FIT, a photo, a calendar entry) goes to the share sheet: Files,
    /// AirDrop, Strava or Garmin's apps.
    private func share(_ name: String, _ data: Data, done: @escaping (BridgeError?) -> Void) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("share", isDirectory: true)
        let file = folder.appendingPathComponent(Wire.fileName(name))
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: file, options: .atomic)
        } catch {
            return done(BridgeError("UnknownError", "The file couldn't be written: \(error.localizedDescription)"))
        }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        (presentedViewController ?? self).present(sheet, animated: true)
        done(nil)
    }
}
