import Cocoa
import WebKit

let windowCloseTraceEnabled = ProcessInfo.processInfo.environment["PI_POCKET_TRACE_MAC_CLOSE"] == "1"

func isWindowCloseShortcut(_ event: NSEvent) -> Bool {
    let modifiers = event.modifierFlags.intersection([.command, .shift, .control, .option, .function])
    return event.type == .keyDown && modifiers == .command && event.charactersIgnoringModifiers?.lowercased() == "w"
}

func traceWindowClose(_ stage: String, target: NSWindow? = nil) {
    guard windowCloseTraceEnabled else { return }
    func describe(_ window: NSWindow?) -> String {
        guard let window = window else { return "none" }
        let mask = String(window.styleMask.rawValue, radix: 16)
        return "number=\(window.windowNumber),styleMask=0x\(mask),visible=\(window.isVisible),sheet=\(window.attachedSheet != nil)"
    }
    let process = ProcessInfo.processInfo
    let state = "key={\(describe(NSApp.keyWindow))} target={\(describe(target))} modal=\(NSApp.modalWindow != nil)"
    log("[Mac Close] \(process.processIdentifier) \(process.systemUptime) \(stage) \(state)")
}

final class PocketNativeWindow: NSWindow {
    private var leftDown: NSEvent?
    private var exitingFullScreen = false
    private var closeAfterFullScreenExit = false
    var showTitlebarOptions: (() -> Void)?
    var chrome: WindowChrome? { contentView as? WindowChrome }

    private var canCloseFromShortcut: Bool {
        styleMask.contains(.closable) && attachedSheet == nil && NSApp.modalWindow == nil
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard isWindowCloseShortcut(event) else { return super.performKeyEquivalent(with: event) }
        // Close the native window even if AppKit does not route this key to File > Close.
        if isKeyWindow && canCloseFromShortcut {
            traceWindowClose("performKeyEquivalent: performClose", target: self)
            performClose(nil)
            return true
        }
        let handled = super.performKeyEquivalent(with: event)
        traceWindowClose("performKeyEquivalent: not the active closable window, super=\(handled)", target: self)
        return handled
    }

    // The Intel installer trace showed that AppKit can receive Cmd+W before the Space transition finishes without
    // invoking any key equivalent. During the Space animation the window's own isKeyWindow flag can be false while
    // the event and NSApp.keyWindow both name this window. A monitor added only for the exit missed that key on
    // the runner, so one monitor that the app adds at launch passes the key here (see closeDuringFullScreenExit).
    func watchCloseDuringFullScreenExit() {
        exitingFullScreen = true
    }

    // Returns whether this window took the key: it closes once the exit has finished.
    func closeDuringFullScreenExit(_ event: NSEvent) -> Bool {
        guard exitingFullScreen, isWindowCloseShortcut(event) else {
            traceWindowClose("exit monitor: not exiting Full Screen", target: self)
            return false
        }
        let ownsEvent = event.window.map { $0 === self } ?? (NSApp.keyWindow === self)
        guard ownsEvent, canCloseFromShortcut else {
            let detail = "ownsEvent=\(ownsEvent), isKey=\(isKeyWindow), closable=\(canCloseFromShortcut)"
            traceWindowClose("exit monitor: passed on (\(detail))", target: self)
            return false
        }
        traceWindowClose("exit monitor: queued Close (isKey=\(isKeyWindow))", target: self)
        closeAfterFullScreenExit = true
        return true
    }

    func finishFullScreenExit() {
        let requested = closeAfterFullScreenExit
        stopWatchingCloseDuringFullScreenExit()
        guard requested else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.isVisible, self.canCloseFromShortcut else {
                traceWindowClose("deferred Close: skipped", target: self)
                return
            }
            traceWindowClose("deferred Close: performClose", target: self)
            self.performClose(nil)
        }
    }

    func stopWatchingCloseDuringFullScreenExit() {
        exitingFullScreen = false
        closeAfterFullScreenExit = false
    }

    override func sendEvent(_ event: NSEvent) {
        if windowCloseTraceEnabled && isWindowCloseShortcut(event) { traceWindowClose("window sendEvent", target: self) }
        if event.type == .leftMouseDown { leftDown = event }
        if event.type == .leftMouseUp { leftDown = nil }
        if event.type == .rightMouseDown, isKeyWindow, chrome?.overlay == false,
            event.locationInWindow.y >= contentLayoutRect.maxY, let options = showTitlebarOptions {
            options()
            return
        }
        super.sendEvent(event)
    }

    func drag(from body: [String: Any]) {
        guard let chrome = chrome, chrome.overlay, isKeyWindow, let event = leftDown,
            ProcessInfo.processInfo.systemUptime - event.timestamp < 0.5,
            (NSEvent.pressedMouseButtons & 1) != 0,
            let x = body["x"] as? Double, let y = body["y"] as? Double
        else { return }

        let view = chrome.webView
        let point = view.convert(event.locationInWindow, from: nil)
        guard abs(point.x - x * view.pageZoom) < 16,
            abs(view.bounds.height - point.y - y * view.pageZoom) < 16
        else { return }
        leftDown = nil
        if event.clickCount == 2 { performZoom(nil) }
        else { performDrag(with: event) }
    }
}

final class WindowChrome: NSView {
    let webView: WKWebView
    private let effect = NSVisualEffectView()
    var notice: NSStackView? {
        didSet {
            oldValue?.removeFromSuperview()
            if let notice = notice { addSubview(notice) }
            needsLayout = true
        }
    }
    private var prefs: WindowPreferences
    private var palette: WindowPalette?
    private var knownPage = false
    private var lastGeometry = ""
    private enum WebBackground { case solid, clear, unsupported }
    private var webBackground = WebBackground.solid
    private var tint: Int?
    var onEffect: ((String) -> Void)?
    var firstDownload: WindowDownloads.Link?
    var overlay: Bool { window?.styleMask.contains(.fullSizeContentView) == true && window?.styleMask.contains(.fullScreen) == false }

    init(view: WKWebView, prefs: WindowPreferences) {
        self.webView = view
        self.prefs = prefs
        super.init(frame: .zero)
        effect.blendingMode = .behindWindow
        effect.state = .followsWindowActiveState
        addSubview(effect)
        addSubview(view)
    }

    required init?(coder: NSCoder) { fatalError("WindowChrome is not loaded from a nib") }

    static func material(_ choice: String) -> NSVisualEffectView.Material {
        switch choice {
        case "sidebar": return .sidebar
        case "dark": return .hudWindow
        case "full-screen": return .fullScreenUI
        default: return .underWindowBackground // The Electron app's "under-window" material.
        }
    }

    // The installer test proves that the page is see-through on a runner whose virtual display may draw materials
    // flat: with "clear", no material is drawn and the desktop itself shows through the clear page.
    static var clearForTest: Bool {
#if DESKTOP_STATUS_SMOKE
        let environment = ProcessInfo.processInfo.environment
        return environment["PI_POCKET_WINDOW_BACKDROP"] == "clear" && environment["PI_POCKET_DESKTOP_STATE"] != nil
#else
        return false
#endif
    }

    // Why See-through cannot show now, or nil when it can.
    static func unavailable() -> String? {
        let workspace = NSWorkspace.shared
        if workspace.accessibilityDisplayShouldIncreaseContrast { return "increase-contrast" }
        if workspace.accessibilityDisplayShouldReduceTransparency { return "reduce-transparency" }
        return nil
    }

    func reset() {
        firstDownload = nil
        knownPage = false
        lastGeometry = ""
        apply(prefs)
    }

    func apply(_ preferences: WindowPreferences, palette: WindowPalette? = nil) {
        guard let window = window else { return }
        prefs = preferences
        if let palette = palette { self.palette = palette }
        let workspace = NSWorkspace.shared
        let contrast = workspace.accessibilityDisplayShouldIncreaseContrast
        let seamless = preferences.seamless && !contrast
        if !window.styleMask.contains(.fullScreen) {
            if seamless { window.styleMask.insert(.fullSizeContentView) }
            else { window.styleMask.remove(.fullSizeContentView) }
            window.titleVisibility = seamless ? .hidden : .visible
            window.titlebarAppearsTransparent = seamless
        }
        window.appearance = contrast ? nil : self.palette.flatMap { NSAppearance(named: $0.dark ? .darkAqua : .aqua) }
        let noEffects = contrast || workspace.accessibilityDisplayShouldReduceTransparency
        let fullScreen = window.styleMask.contains(.fullScreen)
        let wantsGlass = knownPage && preferences.seeThrough && !noEffects && !fullScreen
        let wanted: WebBackground = wantsGlass ? .clear : .solid
        if webBackground != .unsupported, webBackground != wanted {
            webBackground = PocketSetWebViewDrawsBackground(webView, !wantsGlass) ? wanted : .unsupported
        }
        let glass = webBackground == .clear
        let status: String
        if contrast { status = "increase-contrast" }
        else if noEffects { status = "reduce-transparency" }
        else if fullScreen { status = "full-screen" }
        else if !knownPage { status = "page" }
        else if wantsGlass && !glass { status = "web-view" }
        else { status = "available" }
        onEffect?(status)
        effect.material = WindowChrome.material(preferences.material)
        tint = glass ? preferences.tint : nil
        window.isOpaque = !glass
        window.backgroundColor = glass ? .clear : (contrast ? .windowBackgroundColor : self.palette?.panel ?? .windowBackgroundColor)
        effect.isHidden = !glass || WindowChrome.clearForTest
        webView.underPageBackgroundColor = glass ? .clear : window.backgroundColor
        layout()
    }

    func message(_ type: String, body: [String: Any], options: () -> Void) {
        switch type {
        case "ready":
            knownPage = true
            lastGeometry = ""
            apply(prefs)
        case "theme":
            if knownPage, let palette = WindowPalette(body) { apply(prefs, palette: palette) }
        case "drag":
            if knownPage { (window as? PocketNativeWindow)?.drag(from: body) }
        case "context":
            if knownPage && overlay && window?.isKeyWindow == true { options() }
        default: break
        }
    }

    private var controls: (width: CGFloat, height: CGFloat) {
        guard overlay, let button = window?.standardWindowButton(.zoomButton), button.window != nil else { return (0, 0) }
        let frame = convert(button.bounds, from: button)
        return (max(0, frame.maxX + 8), max(0, bounds.height - frame.minY + 4))
    }

    func geometry() -> String {
        let (width, height) = notice?.isHidden == false ? (0, 0) : controls
        let zoom = max(0.5, webView.pageZoom)
        return "{side:'\(width > 0 ? "left" : "none")',width:\(ceil(width / zoom)),height:\(ceil(height / zoom)),tint:\(tint.map { String($0) } ?? "null"),nativeDragContext:true}"
    }

    override func layout() {
        super.layout()
        effect.frame = bounds
        var frame = bounds
        if let notice = notice, !notice.isHidden {
            let top = max(0, frame.height - controls.height)
            let height = min(top, notice.fittingSize.height)
            notice.frame = NSRect(x: 0, y: top - height, width: frame.width, height: height)
            frame.size.height = top - height
        } else if !knownPage {
            frame.size.height = max(0, frame.height - controls.height)
        }
        webView.frame = frame

        if knownPage {
            let next = geometry()
            if next != lastGeometry {
                lastGeometry = next
                webView.evaluateJavaScript("window.__piPocketWindow?.update(\(next))")
            }
        }
    }
}

struct WindowPalette: Equatable {
    let panel: NSColor
    let text: NSColor
    let accent: NSColor
    let dark: Bool

    init?(_ body: [String: Any]) {
        guard Self.color(body["background"]) != nil, let panel = Self.color(body["panel"]),
            let text = Self.color(body["text"]), let accent = Self.color(body["accent"]),
            let dark = body["dark"] as? Bool
        else { return nil }
        self.panel = panel
        self.text = text
        self.accent = accent
        self.dark = dark
    }

    private static func color(_ value: Any?) -> NSColor? {
        guard let hex = value as? String, hex.utf8.count == 7, hex.first == "#",
            hex.dropFirst().allSatisfy({ $0.isHexDigit }), let rgb = UInt32(hex.dropFirst(), radix: 16)
        else { return nil }
        return NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
            blue: CGFloat(rgb & 255) / 255, alpha: 1)
    }

    var markInk: NSColor? {
        func luminance(_ color: NSColor) -> CGFloat {
            func linear(_ value: CGFloat) -> CGFloat {
                return value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * linear(color.redComponent) + 0.7152 * linear(color.greenComponent) + 0.0722 * linear(color.blueComponent)
        }
        let paper = luminance(panel)
        return [accent, text].first { color in
            let ink = luminance(color)
            return (max(ink, paper) + 0.05) / (min(ink, paper) + 0.05) >= 4.5
        }
    }
}
