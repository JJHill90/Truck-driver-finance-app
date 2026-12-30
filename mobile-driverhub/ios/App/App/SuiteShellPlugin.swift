import AVFoundation
import Capacitor
import LocalAuthentication
import StoreKit
import UIKit
import UserNotifications
import VisionKit

/// Shared navigation rules for the GoTaxation Hub shell. Purchase hosts are
/// blocked so the iOS app cannot open Stripe Checkout or the billing portal.
enum SuiteNavigation {
    static let hubURL = URL(string: "https://gotaxationhub.com/haulage/")!

    static let appHosts: Set<String> = [
        "gotaxationhub.com",
        "www.gotaxationhub.com",
        "haulage-finance.onrender.com",
        "godriverhub.com",
        "www.godriverhub.com",
    ]

    static func isPurchaseURL(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        if host == "stripe.com" || host.hasSuffix(".stripe.com") { return true }
        if host == "stripe.network" || host.hasSuffix(".stripe.network") { return true }
        return false
    }

    static func isHubApp(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        return appHosts.contains(host) && url.path.hasPrefix("/haulage")
    }

    /// Hosted Hub pages stay inside WKWebView. Capacitor 7 otherwise opens
    /// Safari when allowNavigation does not match the bare hostname.
    static func isAppHost(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        return appHosts.contains(host)
    }

    /// Marketing homepage only. Privacy, terms and support stay reachable.
    static func isMarketingHome(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        guard appHosts.contains(host) else { return false }
        let path = url.path
        return path.isEmpty || path == "/" || path == "/index.html"
    }
}

/// Receipt photos stay at 1080p (long edge 1920). A 4K preview lagged on phones.
enum SuiteImage {
    static let maxEdge = 1920

    static func pixelSize(_ image: UIImage) -> CGSize {
        if let cgImage = image.cgImage {
            return CGSize(width: cgImage.width, height: cgImage.height)
        }
        return CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
    }

    static func jpeg1080p(_ image: UIImage) -> (data: Data, width: Int, height: Int)? {
        let pixels = pixelSize(image)
        let longest = max(pixels.width, pixels.height)
        let ratio = longest > CGFloat(maxEdge) ? CGFloat(maxEdge) / longest : 1
        let target = CGSize(
            width: max(1, floor(pixels.width * ratio)),
            height: max(1, floor(pixels.height * ratio))
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: target, format: format)
        let rendered = renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
        guard let data = rendered.jpegData(compressionQuality: 0.82) else { return nil }
        return (data, Int(target.width), Int(target.height))
    }

    /// 1080p, then 720p, then VGA. Never a higher video preset.
    static func receiptSessionPreset(for session: AVCaptureSession) -> AVCaptureSession.Preset {
        if session.canSetSessionPreset(.hd1920x1080) { return .hd1920x1080 }
        if session.canSetSessionPreset(.hd1280x720) { return .hd1280x720 }
        return .vga640x480
    }

    /// Pick a size the active format actually supports. Prefer a long edge of
    /// 1920 or less. If every listed size is larger, use the smallest and let
    /// jpeg1080p scale the still down.
    static func cappedPhotoDimensions(_ choices: [CMVideoDimensions]) -> CMVideoDimensions? {
        func area(_ item: CMVideoDimensions) -> Int {
            Int(item.width) * Int(item.height)
        }
        let usable = choices.filter { $0.width > 0 && $0.height > 0 }
        let capped = usable.filter { max(Int($0.width), Int($0.height)) <= maxEdge }
        if let best = capped.max(by: { area($0) < area($1) }) { return best }
        return usable.min(by: { area($0) < area($1) })
    }
}

/// Local unlock flag only. The web session cookie stays in the web view.
/// Copying it here could bring a signed-out session back, so it is not stored.
enum SuiteBiometricStore {
    private static let service = "com.gotaxation.godriverhub.shell"
    private static let account = "unlock-enabled"
    private static var sawSessionCookie = false

    static func isEnabled() -> Bool {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        return SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess
    }

    static func setEnabled(_ on: Bool) {
        SecItemDelete(baseQuery() as CFDictionary)
        guard on else { return }
        var query = baseQuery()
        query[kSecValueData as String] = Data("1".utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
        SecItemAdd(query as CFDictionary, nil)
    }

    /// After the session cookie has been seen, a later removal (sign-out or
    /// expiry) drops the unlock flag. It does not write or extend the session.
    static func noteSessionCookie(present: Bool) {
        if present {
            sawSessionCookie = true
            return
        }
        if sawSessionCookie {
            sawSessionCookie = false
            setEnabled(false)
        }
    }

    private static func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }
}

enum SuitePushCenter {
    static var token: String?
    static var pendingScreen: String?
    static var lastError: String?
    static var waiting: CAPPluginCall?
    static weak var plugin: SuiteShellPlugin?

    static func didRegister(_ deviceToken: Data) {
        token = deviceToken.map { String(format: "%02x", $0) }.joined()
        lastError = nil
        DispatchQueue.main.async {
            let payload: [String: Any] = ["granted": true, "token": token ?? ""]
            waiting?.resolve(payload)
            waiting = nil
            plugin?.notifyListeners("pushToken", data: ["token": token ?? ""])
        }
    }

    static func didFail(_ error: Error) {
        lastError = error.localizedDescription
        DispatchQueue.main.async {
            waiting?.resolve([
                "granted": true,
                "token": token ?? "",
                "error": lastError ?? "",
            ])
            waiting = nil
        }
    }

    static func remember(_ userInfo: [AnyHashable: Any]) {
        let screen = screenName(userInfo)
        if !screen.isEmpty {
            pendingScreen = screen
        }
    }

    static func open(_ userInfo: [AnyHashable: Any]) {
        remember(userInfo)
        plugin?.notifyListeners(
            "pushOpened",
            data: ["screen": pendingScreen ?? ""],
            retainUntilConsumed: true
        )
    }

    static func screenName(_ userInfo: [AnyHashable: Any]) -> String {
        if let screen = userInfo["screen"] as? String { return screen }
        if let screen = userInfo["deepLink"] as? String { return screen }
        return ""
    }
}

@objc(SuiteShellPlugin)
public class SuiteShellPlugin: CAPPlugin, CAPBridgedPlugin, VNDocumentCameraViewControllerDelegate {
    public let identifier = "SuiteShellPlugin"
    public let jsName = "SuiteShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "scanReceipt", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "registerPush", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pushStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pendingPushScreen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "biometricStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBiometricUnlock", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "iapAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listProducts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchaseProduct", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restorePurchases", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manageSubscriptions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "currentEntitlements", returnType: CAPPluginReturnPromise),
    ]

    private var scanCall: CAPPluginCall?

    public override func load() {
        SuitePushCenter.plugin = self
    }

    public override func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard let url = navigationAction.request.url else { return nil }
        if SuiteNavigation.isPurchaseURL(url) {
            return NSNumber(value: true)
        }
        if SuiteNavigation.isMarketingHome(url) {
            DispatchQueue.main.async { [weak self] in
                self?.webView?.load(URLRequest(url: SuiteNavigation.hubURL))
            }
            return NSNumber(value: true)
        }
        return nil
    }

    @objc func scanReceipt(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.scanCall != nil {
                call.reject("A scan is already open.", "busy")
                return
            }
            guard let host = self.bridge?.viewController else {
                call.reject("The scanner is not ready.", "unavailable")
                return
            }
            self.scanCall = call
            if VNDocumentCameraViewController.isSupported {
                let scanner = VNDocumentCameraViewController()
                scanner.delegate = self
                host.present(scanner, animated: true)
                return
            }
            self.presentCameraFallback(from: host)
        }
    }

    @objc func registerPush(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { granted, error in
            DispatchQueue.main.async {
                if let error = error {
                    call.reject(error.localizedDescription, "denied")
                    return
                }
                if !granted {
                    call.resolve(["granted": false, "token": ""])
                    return
                }
                SuitePushCenter.waiting = call
                UIApplication.shared.registerForRemoteNotifications()
                DispatchQueue.main.asyncAfter(deadline: .now() + 12) {
                    guard SuitePushCenter.waiting === call else { return }
                    call.resolve([
                        "granted": true,
                        "token": SuitePushCenter.token ?? "",
                        "error": SuitePushCenter.lastError ?? "",
                    ])
                    SuitePushCenter.waiting = nil
                }
            }
        }
    }

    @objc func pushStatus(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let status: String
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                status = "authorized"
            case .denied:
                status = "denied"
            default:
                status = "notDetermined"
            }
            call.resolve([
                "status": status,
                "token": SuitePushCenter.token ?? "",
            ])
        }
    }

    @objc func pendingPushScreen(_ call: CAPPluginCall) {
        let screen = SuitePushCenter.pendingScreen ?? ""
        SuitePushCenter.pendingScreen = nil
        call.resolve(["screen": screen])
    }

    @objc func biometricStatus(_ call: CAPPluginCall) {
        let context = LAContext()
        var error: NSError?
        let available = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        call.resolve([
            "available": available,
            "enabled": SuiteBiometricStore.isEnabled(),
            "kind": biometryKind(context),
        ])
    }

    @objc func setBiometricUnlock(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        if !enabled {
            SuiteBiometricStore.setEnabled(false)
            call.resolve(["enabled": false])
            return
        }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            call.reject("Face ID or Touch ID is not available on this iPhone.", "unavailable")
            return
        }
        let kind = biometryKind(context)
        context.evaluatePolicy(
            .deviceOwnerAuthenticationWithBiometrics,
            localizedReason: "Unlock GoTaxation Hub with Face ID or Touch ID"
        ) { ok, evalError in
            DispatchQueue.main.async {
                if ok {
                    SuiteBiometricStore.setEnabled(true)
                    call.resolve(["enabled": true, "kind": kind])
                } else {
                    call.reject(evalError?.localizedDescription ?? "cancelled", "cancelled")
                }
            }
        }
    }

    public func documentCameraViewController(
        _ controller: VNDocumentCameraViewController,
        didFinishWith scan: VNDocumentCameraScan
    ) {
        controller.dismiss(animated: true) {
            guard scan.pageCount > 0 else {
                self.finishScan(error: "cancelled", code: "cancelled")
                return
            }
            self.finishScan(image: scan.imageOfPage(at: 0), source: "visionkit")
        }
    }

    public func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        controller.dismiss(animated: true) {
            self.finishScan(error: "cancelled", code: "cancelled")
        }
    }

    public func documentCameraViewController(
        _ controller: VNDocumentCameraViewController,
        didFailWithError error: Error
    ) {
        controller.dismiss(animated: true) {
            self.presentCameraFallbackFromTop()
        }
    }

    private func presentCameraFallbackFromTop() {
        guard let host = bridge?.viewController?.presentedViewController ?? bridge?.viewController else {
            finishScan(error: "Camera is not available.", code: "unavailable")
            return
        }
        presentCameraFallback(from: host)
    }

    private func presentCameraFallback(from host: UIViewController) {
        AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async {
                guard granted else {
                    self.finishScan(error: "Camera access is off.", code: "denied")
                    return
                }
                let camera = SuiteCameraFallbackController()
                camera.modalPresentationStyle = .fullScreen
                camera.onImage = { image in
                    if let image = image {
                        self.finishScan(image: image, source: "camera")
                    } else {
                        self.finishScan(error: "cancelled", code: "cancelled")
                    }
                }
                host.present(camera, animated: true)
            }
        }
    }

    private func finishScan(image: UIImage, source: String) {
        guard let jpeg = SuiteImage.jpeg1080p(image) else {
            finishScan(error: "Could not read that photo.", code: "encode")
            return
        }
        scanCall?.resolve([
            "base64": jpeg.data.base64EncodedString(),
            "mimeType": "image/jpeg",
            "width": jpeg.width,
            "height": jpeg.height,
            "source": source,
        ])
        scanCall = nil
    }

    private func finishScan(error: String, code: String) {
        scanCall?.reject(error, code)
        scanCall = nil
    }

    private func biometryKind(_ context: LAContext) -> String {
        switch context.biometryType {
        case .faceID:
            return "faceID"
        case .touchID:
            return "touchID"
        default:
            return "none"
        }
    }

    @objc func iapAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": true, "platform": "apple"])
    }

    @objc func listProducts(_ call: CAPPluginCall) {
        let ids = (call.getArray("productIds", String.self) ?? []).filter { !$0.isEmpty }
        Task {
            do {
                let products = try await Product.products(for: Set(ids))
                let rows: [[String: Any]] = products.map { product in
                    [
                        "productId": product.id,
                        "displayName": product.displayName,
                        "description": product.description,
                        "displayPrice": product.displayPrice,
                        "price": NSDecimalNumber(decimal: product.price).stringValue,
                    ]
                }
                call.resolve(["products": rows])
            } catch {
                call.reject(error.localizedDescription, "products")
            }
        }
    }

    @objc func purchaseProduct(_ call: CAPPluginCall) {
        let productId = call.getString("productId") ?? ""
        let token = call.getString("appAccountToken") ?? ""
        Task {
            do {
                let products = try await Product.products(for: [productId])
                guard let product = products.first else {
                    call.reject("That App Store product is not available.", "unavailable")
                    return
                }
                var options: Set<Product.PurchaseOption> = []
                if let uuid = UUID(uuidString: token) {
                    options.insert(.appAccountToken(uuid))
                }
                let result = try await product.purchase(options: options)
                switch result {
                case .success(let verification):
                    let transaction = try Self.checked(verification)
                    let jws = verification.jwsRepresentation
                    await transaction.finish()
                    call.resolve([
                        "signedTransaction": jws,
                        "productId": transaction.productID,
                        "originalTransactionId": String(transaction.originalID),
                    ])
                case .userCancelled:
                    call.reject("cancelled", "cancelled")
                case .pending:
                    call.reject("Purchase is pending approval.", "pending")
                @unknown default:
                    call.reject("Purchase did not complete.", "failed")
                }
            } catch {
                call.reject(error.localizedDescription, "purchase")
            }
        }
    }

    @objc func restorePurchases(_ call: CAPPluginCall) {
        Task {
            do {
                try await AppStore.sync()
                var signed: [String] = []
                for await entitlement in Transaction.currentEntitlements {
                    signed.append(entitlement.jwsRepresentation)
                    if case .verified(let transaction) = entitlement {
                        await transaction.finish()
                    }
                }
                call.resolve(["signedTransactions": signed])
            } catch {
                call.reject(error.localizedDescription, "restore")
            }
        }
    }

    @objc func currentEntitlements(_ call: CAPPluginCall) {
        Task {
            var signed: [String] = []
            for await entitlement in Transaction.currentEntitlements {
                signed.append(entitlement.jwsRepresentation)
            }
            call.resolve(["signedTransactions": signed])
        }
    }

    @objc func manageSubscriptions(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let scene = self.bridge?.viewController?.view.window?.windowScene
                    ?? UIApplication.shared.connectedScenes.first as? UIWindowScene else {
                call.reject("Could not open Apple subscription settings.", "unavailable")
                return
            }
            Task {
                do {
                    try await AppStore.showManageSubscriptions(in: scene)
                    call.resolve(["opened": true])
                } catch {
                    call.reject(error.localizedDescription, "manage")
                }
            }
        }
    }

    private static func checked(_ result: VerificationResult<Transaction>) throws -> Transaction {
        switch result {
        case .unverified(_, let error):
            throw error
        case .verified(let transaction):
            return transaction
        }
    }
}

/// Native camera fallback used when VisionKit is unavailable. The session
/// preset is 1080p-class and the still is scaled again before it leaves the app.
final class SuiteCameraFallbackController: UIViewController, AVCapturePhotoCaptureDelegate {
    var onImage: ((UIImage?) -> Void)?

    private let session = AVCaptureSession()
    private let output = AVCapturePhotoOutput()
    private var preview: AVCaptureVideoPreviewLayer?
    private var cappedDimensions: CMVideoDimensions?
    private var finished = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = SuiteChrome.navy
        configureSession()
        let cancel = SuiteChrome.button(title: "Cancel", filled: false)
        cancel.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
        let shutter = SuiteChrome.button(title: "Take photo", filled: true)
        shutter.addTarget(self, action: #selector(shutterTapped), for: .touchUpInside)
        let row = UIStackView(arrangedSubviews: [cancel, shutter])
        row.axis = .horizontal
        row.spacing = 12
        row.distribution = .fillEqually
        row.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
            row.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
            row.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -20),
            row.heightAnchor.constraint(equalToConstant: 48),
        ])
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if session.isRunning {
            session.stopRunning()
        }
    }

    private func configureSession() {
        session.beginConfiguration()
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
            ?? AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device),
            session.canAddInput(input) else {
            session.commitConfiguration()
            return
        }
        session.addInput(input)
        if session.canAddOutput(output) {
            session.addOutput(output)
        }
        let preset = SuiteImage.receiptSessionPreset(for: session)
        if session.canSetSessionPreset(preset) {
            session.sessionPreset = preset
        }
        if #available(iOS 16.0, *) {
            // The supported list is on the active format, not the photo output.
            // Set the output ceiling before the session starts.
            let choices = device.activeFormat.supportedMaxPhotoDimensions
            if let pick = SuiteImage.cappedPhotoDimensions(choices) {
                output.maxPhotoDimensions = pick
                cappedDimensions = pick
            }
        } else {
            output.isHighResolutionCaptureEnabled = false
        }
        session.commitConfiguration()
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.insertSublayer(layer, at: 0)
        preview = layer
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.session.startRunning()
        }
    }

    @objc private func cancelTapped() {
        complete(nil)
    }

    @objc private func shutterTapped() {
        let settings = AVCapturePhotoSettings()
        if #available(iOS 16.0, *),
           let cap = cappedDimensions,
           cap.width > 0,
           cap.height > 0 {
            settings.maxPhotoDimensions = cap
        } else {
            settings.isHighResolutionPhotoEnabled = false
        }
        output.capturePhoto(with: settings, delegate: self)
    }

    func photoOutput(
        _ output: AVCapturePhotoOutput,
        didFinishProcessingPhoto photo: AVCapturePhoto,
        error: Error?
    ) {
        let image = photo.fileDataRepresentation().flatMap { UIImage(data: $0) }
        DispatchQueue.main.async { self.complete(image) }
    }

    private func complete(_ image: UIImage?) {
        guard !finished else { return }
        finished = true
        let callback = onImage
        dismiss(animated: true) { callback?(image) }
    }
}

enum SuiteChrome {
    static let navy = UIColor(red: 11 / 255, green: 31 / 255, blue: 51 / 255, alpha: 1)
    static let amber = UIColor(red: 240 / 255, green: 162 / 255, blue: 2 / 255, alpha: 1)

    static func button(title: String, filled: Bool) -> UIButton {
        let button = UIButton(type: .system)
        button.setTitle(title, for: .normal)
        button.titleLabel?.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
        button.layer.cornerRadius = 8
        if filled {
            button.backgroundColor = amber
            button.setTitleColor(navy, for: .normal)
        } else {
            button.backgroundColor = UIColor.white.withAlphaComponent(0.12)
            button.setTitleColor(.white, for: .normal)
        }
        return button
    }
}
