import Cocoa
import WebKit

private let settingsAddress = URL(string: "pocket-settings://desktop/index.html")!

private final class SettingsAssets: NSObject, WKURLSchemeHandler {
    private let folder: URL
    private let types = ["/index.html": "text/html", "/settings.css": "text/css", "/settings.js": "application/javascript"]

    init(folder: URL) { self.folder = folder }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.scheme == "pocket-settings", url.host == "desktop", url.port == nil,
            url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
            task.request.httpMethod == "GET", let mime = types[url.path],
            let data = try? Data(contentsOf: folder.appendingPathComponent(String(url.path.dropFirst())))
        else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }

        task.didReceive(URLResponse(url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: "utf-8"))
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { }
}

// Keeps the press that a "drag" message from the page refers to, as PocketNativeWindow does.
private final class SettingsWindow: NSWindow {
    var leftDown: NSEvent?

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown { leftDown = event }
        if event.type == .leftMouseUp { leftDown = nil }
        super.sendEvent(event)
    }
}

// The page and, behind it, the system material for See-through.
private final class SettingsContent: NSView {
    let effect = NSVisualEffectView()
    let webView: WKWebView

    init(webView: WKWebView) {
        self.webView = webView
        super.init(frame: .zero)
        effect.blendingMode = .behindWindow
        effect.state = .followsWindowActiveState
        effect.isHidden = true
        addSubview(effect)
        addSubview(webView)
    }

    required init?(coder: NSCoder) { fatalError("SettingsContent is not loaded from a nib") }

    var onLayout: (() -> Void)?

    override func layout() {
        super.layout()
        effect.frame = bounds
        webView.frame = bounds
        onLayout?()
    }
}

final class ShellSettings: NSObject, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    let window: NSWindow
    let view: DesktopHistoryWebView
    private let content: SettingsContent
    private let call: (String, Any?, @escaping ShellController.Reply) -> Void
    private let onClose: () -> Void
    private var committed = false
    private var loaded = false
    private var section = "home"
    private var prefs = WindowPreferences()
    private var dark: Bool?
    private var glass = false
    private var webBackground = true
    private var lastWindow = ""

    init(assets: URL, prefs: WindowPreferences, call: @escaping (String, Any?, @escaping ShellController.Reply) -> Void,
        onClose: @escaping () -> Void) {
        self.call = call
        self.onClose = onClose
        self.prefs = prefs
        let config = WKWebViewConfiguration()

        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(SettingsAssets(folder: assets), forURLScheme: "pocket-settings")
        view = DesktopHistoryWebView(frame: .zero, configuration: config)
        content = SettingsContent(webView: view)
        window = SettingsWindow(contentRect: NSRect(x: 0, y: 0, width: 930, height: 710),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init()
        config.userContentController.add(self, name: "desktopSettings")
        view.navigationDelegate = self
        window.title = "Desktop Settings — Pi Pocket"
        window.contentView = content
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.minSize = NSSize(width: 490, height: 500)
        window.delegate = self
        content.onLayout = { [weak self] in self?.sendWindow() }
        apply(prefs)
        window.center()
        view.load(URLRequest(url: settingsAddress))
    }

    // The same title bar and see-through background as the Pi Pocket window. This page is always Pi Pocket's own,
    // so it needs no page handshake: it clears its grounds when the "window" packet says glass.
    func apply(_ next: WindowPreferences) {
        prefs = next
        let contrast = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        let seamless = next.seamless && !contrast
        if !window.styleMask.contains(.fullScreen) {
            if seamless { window.styleMask.insert(.fullSizeContentView) }
            else { window.styleMask.remove(.fullSizeContentView) }
            window.titleVisibility = seamless ? .hidden : .visible
            window.titlebarAppearsTransparent = seamless
        }
        window.appearance = contrast ? nil : dark.flatMap { NSAppearance(named: $0 ? .darkAqua : .aqua) }
        let wanted = next.seeThrough && WindowChrome.unavailable() == nil && !window.styleMask.contains(.fullScreen)
        if webBackground == wanted {
            // A WebKit without the drawsBackground key keeps a solid page; Settings then stays solid too.
            if PocketSetWebViewDrawsBackground(view, !wanted) { webBackground = !wanted }
        }
        glass = wanted && !webBackground
        content.effect.material = WindowChrome.material(next.material)
        content.effect.isHidden = !glass || WindowChrome.clearForTest
        window.isOpaque = !glass
        window.backgroundColor = glass ? .clear : .windowBackgroundColor
        view.underPageBackgroundColor = glass ? .clear : .windowBackgroundColor
        content.needsLayout = true
        sendWindow()
    }

    private var overlay: Bool {
        window.styleMask.contains(.fullSizeContentView) && !window.styleMask.contains(.fullScreen)
    }

    private var controls: (width: CGFloat, height: CGFloat) {
        guard overlay, let button = window.standardWindowButton(.zoomButton), button.window != nil else { return (0, 0) }
        let frame = content.convert(button.bounds, from: button)
        return (max(0, frame.maxX + 8), max(0, content.bounds.height - frame.minY + 4))
    }

    private func sendWindow() {
        let (width, height) = controls
        let packet: [String: Any] = ["side": width > 0 ? "left" : "none", "width": Double(ceil(width)),
            "height": Double(ceil(height)), "glass": glass, "tint": prefs.tint]
        guard loaded, let data = try? JSONSerialization.data(withJSONObject: packet, options: .sortedKeys),
            let text = String(data: data, encoding: .utf8), text != lastWindow
        else { return }
        lastWindow = text
        send(["v": 1, "type": "window", "window": packet])
    }

    // Window messages from the page: its theme for the buttons and material, and a press on an empty bar to move
    // the window. They carry no request id and get no answer.
    private func windowMessage(_ packet: [String: Any]) -> Bool {
        switch packet["type"] as? String {
        case "chrome":
            if let next = packet["dark"] as? Bool, next != dark {
                dark = next
                apply(prefs)
            }
            return true
        case "drag":
            guard overlay, window.isKeyWindow, let event = (window as? SettingsWindow)?.leftDown,
                ProcessInfo.processInfo.systemUptime - event.timestamp < 0.5,
                (NSEvent.pressedMouseButtons & 1) != 0,
                let x = packet["x"] as? Double, let y = packet["y"] as? Double
            else { return true }
            let point = view.convert(event.locationInWindow, from: nil)
            guard abs(point.x - x * view.pageZoom) < 16, abs(view.bounds.height - point.y - y * view.pageZoom) < 16
            else { return true }
            (window as? SettingsWindow)?.leftDown = nil
            if event.clickCount == 2 { window.performZoom(nil) }
            else { window.performDrag(with: event) }
            return true
        default:
            return false
        }
    }

    func windowDidEnterFullScreen(_ notification: Notification) { apply(prefs) }
    func windowDidExitFullScreen(_ notification: Notification) { apply(prefs) }

    func open(_ next: String?) {
        if let next = next {
            section = next
            if loaded { send(["v": 1, "type": "section", "section": section]) }
        }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        committed = false
        view.configuration.userContentController.removeScriptMessageHandler(forName: "desktopSettings")
        onClose()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.targetFrame?.isMainFrame == true && action.request.url == settingsAddress ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { committed = false; loaded = false }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { committed = webView.url == settingsAddress }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = committed
        send(["v": 1, "type": "section", "section": section])
        lastWindow = ""
        sendWindow()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard committed, message.name == "desktopSettings", message.webView === view, message.frameInfo.isMainFrame,
            message.frameInfo.request.url == settingsAddress, view.url == settingsAddress,
            let packet = message.body as? [String: Any], packet["v"] as? Int == 1,
            !windowMessage(packet),
            let id = packet["id"] as? Int, (1...Int(Int32.max)).contains(id),
            let command = packet["command"] as? String, ["getState", "subscribe", "patchPreferences", "action"].contains(command),
            let bytes = try? JSONSerialization.data(withJSONObject: packet), bytes.count <= shellMaxPacket
        else { return }

        call(command, packet["value"]) { [weak self] answer in
            switch answer {
            case .success(let value): self?.send(["v": 1, "type": "result", "id": id, "ok": true, "value": value])
            case .failure(let error): self?.send(["v": 1, "type": "result", "id": id, "ok": false, "error": ["message": error.localizedDescription]])
            }
        }
    }

    func send(_ packet: [String: Any]) {
        guard committed, view.url == settingsAddress else { return }
        view.callAsyncJavaScript("window.__desktopSettingsReceive?.(packet)", arguments: ["packet": packet], in: nil, in: .page) { _ in }
    }
}
