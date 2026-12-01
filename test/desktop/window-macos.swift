// External driver for the installed app. No test commands or privileges are added to its web bridge.
import ApplicationServices
import Cocoa

let args = CommandLine.arguments
let pid = pid_t(args[1])!
if args[2] == "display-effects" {
    let workspace = NSWorkspace.shared
    print("Reduce Transparency: \(workspace.accessibilityDisplayShouldReduceTransparency)")
    print("Increase Contrast: \(workspace.accessibilityDisplayShouldIncreaseContrast)")
    exit(0)
}
if args[2] == "wallpaper" {
    let image = URL(fileURLWithPath: args[3])
    do {
        for screen in NSScreen.screens {
            try NSWorkspace.shared.setDesktopImageURL(image, for: screen, options: [:])
        }
    } catch {
        fputs("Could not set runner wallpaper: \(error)\n", stderr)
        exit(1)
    }
    exit(0)
}
if args[2] == "backdrop" {
    // A solid magenta window over the whole screen, directly below Pi Pocket's front window, so no other app's
    // window is between them. With See-through on, the material and the clear page let it show through Pi Pocket.
    // It runs until it is killed.
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let backdrops = NSScreen.screens.map { screen -> NSWindow in
        let window = NSWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.backgroundColor = NSColor(srgbRed: 1, green: 0, blue: 1, alpha: 1)
        window.isReleasedWhenClosed = false
        window.ignoresMouseEvents = true
        window.collectionBehavior = [.canJoinAllSpaces, .stationary]
        return window
    }
    // The window list is front to back: the first normal-level window of Pi Pocket is its front window.
    let front = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]] ?? []).first {
        ($0[kCGWindowOwnerPID as String] as? pid_t) == pid && ($0[kCGWindowLayer as String] as? Int) == 0
    }
    guard let target = front?[kCGWindowNumber as String] as? Int else {
        fputs("Pi Pocket has no window on screen for the backdrop.\n", stderr)
        exit(1)
    }
    for window in backdrops { window.order(.below, relativeTo: target) }
    print("Backdrop windows: \(backdrops.count)")
    fflush(stdout)
    app.run()
}
typealias Window = (id: Int, layer: Int, bounds: CGRect)
let windows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [])
    .compactMap { entry -> Window? in
        guard (entry[kCGWindowOwnerPID as String] as? pid_t) == pid,
            let id = entry[kCGWindowNumber as String] as? Int,
            let layer = entry[kCGWindowLayer as String] as? Int,
            let bounds = entry[kCGWindowBounds as String] as? [String: Double],
            let x = bounds["X"], let y = bounds["Y"],
            let width = bounds["Width"], let height = bounds["Height"], width >= 200, height >= 100
        else { return nil }
        return (id, layer, CGRect(x: x, y: y, width: width, height: height))
    }
// The fixture's page windows are at least 600 points wide and 400 high on both runners. A Save sheet is not a page.
let pages = windows.filter { $0.layer == 0 && $0.bounds.width >= 600 && $0.bounds.height >= 400 }
let ids = Set(windows.map { $0.id })

func focusedEventSource() -> CGEventSource {
    guard let app = NSRunningApplication(processIdentifier: pid), let source = CGEventSource(stateID: .hidSystemState) else { exit(1) }
    if !app.isActive { app.activate(options: []) }
    for _ in 0..<20 {
        if app.isActive { return source }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
    }
    fputs("The fixture could not activate Pi Pocket.\n", stderr)
    exit(1)
}

func click(_ location: CGPoint, source: CGEventSource = focusedEventSource()) {
    // Give WindowServer and WebKit a pointer move and a complete single click on separate turns.
    for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: location, mouseButton: .left)
        else { exit(1) }
        // This is a plain click, even if an earlier installer fixture used a keyboard shortcut.
        event.flags = []
        if type != .mouseMoved { event.setIntegerValueField(.mouseEventClickState, value: 1) }
        event.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.15)
    }
}

func axAttribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func axElement(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value = value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func target(at point: CGPoint, named name: String, in app: AXUIElement, window: AXUIElement) -> AXUIElement? {
    func hasLabel(_ element: AXUIElement) -> Bool {
        [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].contains {
            axAttribute(element, $0) as? String == name
        }
    }
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &hit) == .success else { return nil }
    var named = false
    for _ in 0..<8 {
        guard let element = hit else { return nil }
        named = named || hasLabel(element)
        let role = axAttribute(element, kAXRoleAttribute) as? String
        if role == kAXButtonRole || role == "AXLink" {
            let enabled = (axAttribute(element, kAXEnabledAttribute) as? Bool) ?? (role == "AXLink")
            let children = axAttribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
            guard enabled, named || children.contains(where: hasLabel),
                let owner = axElement(axAttribute(element, kAXWindowAttribute)) ??
                    axElement(axAttribute(element, kAXTopLevelUIElementAttribute)) else { return nil }
            return CFEqual(owner, window) ? element : nil
        }
        hit = axElement(axAttribute(element, kAXParentAttribute))
    }
    return nil
}

func activateVerified(_ point: CGPoint, name: String, useAccessibility: Bool) {
    guard AXIsProcessTrusted() else {
        fputs("The window fixture needs accessibility read-back.\n", stderr)
        exit(1)
    }
    let source = focusedEventSource()
    let app = AXUIElementCreateApplication(pid)
    _ = AXUIElementSetMessagingTimeout(app, 0.5)
    let start = ProcessInfo.processInfo.systemUptime

    // Finder or a Save sheet can leave WebKit without focus. Poll observations before sending input.
    while ProcessInfo.processInfo.systemUptime - start < 8 {
        if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
            let window = axElement(axAttribute(app, kAXFocusedWindowAttribute)),
            axAttribute(window, kAXRoleAttribute) as? String == kAXWindowRole,
            let item = target(at: point, named: name, in: app, window: window) {
            if useAccessibility {
                let result = AXUIElementPerformAction(item, kAXPressAction as CFString)
                guard result == .success else {
                    fputs("Window fixture: could not press \(name): \(result.rawValue).\n", stderr)
                    exit(1)
                }
            } else { click(point, source: source) }
            print("Window fixture: verified and activated \(name).")
            return
        }
        Thread.sleep(forTimeInterval: 0.1)
    }
    fputs("Window fixture: \(name) was not ready in the focused Pi Pocket window.\n", stderr)
    exit(1)
}

switch args[2] {
case "count":
    print(pages.count)
case "activate":
    _ = focusedEventSource()
case "client":
    // The frontmost page window in screen capture pixels: left top width height.
    guard let w = pages.first?.bounds else { exit(1) }
    let scale = NSScreen.main?.backingScaleFactor ?? 1
    print([w.minX, w.minY, w.width, w.height].map { String(Int(($0 * scale).rounded())) }.joined(separator: " "))
case "window-ids":
    print(ids.sorted().map { String($0) }.joined(separator: ","))
case "click", "click-verified", "press-verified":
    guard let w = pages.first?.bounds else { exit(1) }
    let point = CGPoint(x: w.minX + Double(args[3])!, y: w.minY + Double(args[4])!)
    if args[2] == "click" { click(point) }
    else { activateVerified(point, name: args[5], useAccessibility: args[2] == "press-verified") }
case "escape", "key", "hotkey":
    let source: CGEventSource
    if args[2] == "hotkey" {
        guard let global = CGEventSource(stateID: .hidSystemState) else { exit(1) }
        source = global
    } else { source = focusedEventSource() }
    let key = args[2] == "escape" ? CGKeyCode(53) : CGKeyCode(args[3])!
    var flags: CGEventFlags = []
    for modifier in args.dropFirst(4) {
        switch modifier {
        case "command": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "control": flags.insert(.maskControl)
        case "option": flags.insert(.maskAlternate)
        default: exit(1)
        }
    }
    for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: down) else { exit(1) }
        event.flags = flags
        event.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.15)
    }
case "save-open", "save-closed", "cancel-save":
    let before = Set(args[3].split(separator: ",").compactMap { Int($0) })
    guard !before.isEmpty, before.isSubset(of: ids) else { exit(1) }
    let added = windows.filter { !before.contains($0.id) }
    if args[2] == "save-closed" { exit(added.isEmpty ? 0 : 1) }
    if args[2] == "cancel-save", added.isEmpty { exit(0) }
    guard added.count == 1, let sheet = added.first?.bounds, sheet.height < 400 else { exit(1) }
    if args[2] == "cancel-save" {
        // The default compact Save sheet on the runners has Cancel just to the left of Save.
        click(CGPoint(x: sheet.maxX - 136, y: sheet.maxY - 30))
    }
default: exit(1)
}
