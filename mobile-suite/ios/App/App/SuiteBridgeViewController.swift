import Capacitor
import LocalAuthentication
import Network
import UIKit
import WebKit

/// Forwards Capacitor's navigation delegate and covers load failures with the
/// native offline screen. Stripe and other purchase hosts never reach it.
final class SuiteNavigationProxy: NSObject, WKNavigationDelegate {
    weak var forward: (NSObject & WKNavigationDelegate)?
    weak var host: SuiteBridgeViewController?

    init(forward: (NSObject & WKNavigationDelegate)?, host: SuiteBridgeViewController) {
        self.forward = forward
        self.host = host
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if let url = navigationAction.request.url, SuiteNavigation.isPurchaseURL(url) {
            decisionHandler(.cancel)
            return
        }
        if let url = navigationAction.request.url, SuiteNavigation.isMarketingHome(url) {
            decisionHandler(.cancel)
            webView.load(URLRequest(url: SuiteNavigation.suiteURL))
            return
        }
        if let forward = forward {
            forward.webView?(webView, decidePolicyFor: navigationAction, decisionHandler: decisionHandler)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        forward?.webView?(webView, didStartProvisionalNavigation: navigation)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let url = webView.url, SuiteNavigation.isSuiteApp(url) {
            host?.hideOffline()
        }
        forward?.webView?(webView, didFinish: navigation)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        host?.noteLoadError(error)
        forward?.webView?(webView, didFail: navigation, withError: error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        host?.noteLoadError(error)
        forward?.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        forward?.webViewWebContentProcessDidTerminate?(webView)
    }

    @available(iOS 15.0, *)
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        if let forward = forward,
           forward.responds(to: #selector(webView(_:requestMediaCapturePermissionFor:initiatedByFrame:type:decisionHandler:))) {
            forward.webView?(
                webView,
                requestMediaCapturePermissionFor: origin,
                initiatedByFrame: frame,
                type: type,
                decisionHandler: decisionHandler
            )
            return
        }
        decisionHandler(.grant)
    }
}

final class SuiteBridgeViewController: CAPBridgeViewController, WKHTTPCookieStoreObserver {
    private var navProxy: SuiteNavigationProxy?
    private var pathMonitor: NWPathMonitor?
    private var offlineView: UIView?
    private var lockView: SuiteLockView?
    private var shellInstalled = false
    private let monitorQueue = DispatchQueue(label: "suite.network")

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SuiteShellPlugin())
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        installShellIfNeeded()
    }

    private func installShellIfNeeded() {
        guard !shellInstalled, let webView = webView else { return }
        shellInstalled = true
        view.backgroundColor = SuiteChrome.navy
        webView.configuration.websiteDataStore.httpCookieStore.add(self)
        let previous = webView.navigationDelegate as? (NSObject & WKNavigationDelegate)
        let proxy = SuiteNavigationProxy(forward: previous, host: self)
        navProxy = proxy
        webView.navigationDelegate = proxy
        startPathMonitor()
        if SuiteBiometricStore.isEnabled() {
            showLock()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
            self?.openHostedSuite()
        }
    }

    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        cookieStore.getAllCookies { cookies in
            let present = cookies.contains { $0.name == "haulage_sid" && !$0.value.isEmpty }
            DispatchQueue.main.async {
                SuiteBiometricStore.noteSessionCookie(present: present)
                if !SuiteBiometricStore.isEnabled() {
                    self.hideLock()
                }
            }
        }
    }

    private func openHostedSuite() {
        guard let webView = webView else { return }
        if let url = webView.url, SuiteNavigation.isSuiteApp(url) { return }
        webView.load(URLRequest(url: SuiteNavigation.suiteURL))
    }

    private func startPathMonitor() {
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if path.status != .satisfied {
                    self.showOffline(message: nil)
                } else if self.offlineView != nil {
                    self.openHostedSuite()
                }
            }
        }
        monitor.start(queue: monitorQueue)
        pathMonitor = monitor
    }

    func noteLoadError(_ error: Error) {
        let code = (error as NSError).code
        if code == NSURLErrorCancelled { return }
        showOffline(message: "Go Taxation Suite could not open. Check your connection, then try again.")
    }

    func showOffline(message: String?) {
        if offlineView == nil {
            let panel = SuiteOfflineView()
            panel.translatesAutoresizingMaskIntoConstraints = false
            panel.retryButton.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)
            view.addSubview(panel)
            NSLayoutConstraint.activate([
                panel.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                panel.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                panel.topAnchor.constraint(equalTo: view.topAnchor),
                panel.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            ])
            offlineView = panel
        }
        (offlineView as? SuiteOfflineView)?.setMessage(message)
        if let lockView = lockView {
            view.bringSubviewToFront(lockView)
        }
    }

    func hideOffline() {
        offlineView?.removeFromSuperview()
        offlineView = nil
    }

    @objc private func retryTapped() {
        webView?.load(URLRequest(url: SuiteNavigation.suiteURL))
    }

    private func showLock() {
        guard lockView == nil else { return }
        let panel = SuiteLockView()
        panel.translatesAutoresizingMaskIntoConstraints = false
        panel.onUnlock = { [weak self] in self?.promptUnlock() }
        view.addSubview(panel)
        NSLayoutConstraint.activate([
            panel.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            panel.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            panel.topAnchor.constraint(equalTo: view.topAnchor),
            panel.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        lockView = panel
        promptUnlock()
    }

    private func hideLock() {
        lockView?.removeFromSuperview()
        lockView = nil
    }

    private func promptUnlock() {
        let context = LAContext()
        var error: NSError?
        let policy: LAPolicy
        if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) {
            policy = .deviceOwnerAuthenticationWithBiometrics
        } else if context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
            policy = .deviceOwnerAuthentication
        } else {
            lockView?.setStatus("Face ID or Touch ID is not available. Set a device passcode, then try again.")
            return
        }
        context.evaluatePolicy(policy, localizedReason: "Unlock Go Taxation Suite") { [weak self] ok, _ in
            DispatchQueue.main.async {
                if ok {
                    self?.hideLock()
                } else {
                    self?.lockView?.setStatus("Try again to open the app. Your sign-in is unchanged.")
                }
            }
        }
    }
}

final class SuiteOfflineView: UIView {
    let retryButton = SuiteChrome.button(title: "Try again", filled: true)
    private let messageLabel = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = SuiteChrome.navy
        let title = UILabel()
        title.text = "You're offline"
        title.textColor = SuiteChrome.amber
        title.font = UIFont.systemFont(ofSize: 28, weight: .bold)
        title.textAlignment = .center
        messageLabel.textColor = UIColor.white.withAlphaComponent(0.92)
        messageLabel.font = UIFont.systemFont(ofSize: 17)
        messageLabel.textAlignment = .center
        messageLabel.numberOfLines = 0
        setMessage(nil)
        let stack = UIStackView(arrangedSubviews: [title, messageLabel, retryButton])
        stack.axis = .vertical
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 28),
            stack.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -28),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            retryButton.heightAnchor.constraint(equalToConstant: 48),
        ])
    }

    required init?(coder: NSCoder) {
        return nil
    }

    func setMessage(_ message: String?) {
        messageLabel.text = message
            ?? "Receipts and tax records need a connection. Nothing is saved on this screen until you are back online."
    }
}

final class SuiteLockView: UIView {
    var onUnlock: (() -> Void)?
    private let statusLabel = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = SuiteChrome.navy
        let title = UILabel()
        title.text = "Go Taxation Suite"
        title.textColor = SuiteChrome.amber
        title.font = UIFont.systemFont(ofSize: 28, weight: .bold)
        title.textAlignment = .center
        let detail = UILabel()
        detail.text = "Unlock with Face ID or Touch ID to view your records."
        detail.textColor = .white
        detail.font = UIFont.systemFont(ofSize: 17)
        detail.textAlignment = .center
        detail.numberOfLines = 0
        statusLabel.textColor = UIColor.white.withAlphaComponent(0.8)
        statusLabel.font = UIFont.systemFont(ofSize: 15)
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0
        let button = SuiteChrome.button(title: "Unlock", filled: true)
        button.addTarget(self, action: #selector(unlockTapped), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [title, detail, button, statusLabel])
        stack.axis = .vertical
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 28),
            stack.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -28),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            button.heightAnchor.constraint(equalToConstant: 48),
        ])
    }

    required init?(coder: NSCoder) {
        return nil
    }

    func setStatus(_ text: String) {
        statusLabel.text = text
    }

    @objc private func unlockTapped() {
        onUnlock?()
    }
}
