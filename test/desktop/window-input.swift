// This interactive runner driver is not part of the shipped app.
import ApplicationServices
import Cocoa
import CoreGraphics
import Vision

let args = CommandLine.arguments
let editorTitle = "Offline dictation test editor"
if args[1] == "image-color" {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: args[2])), let image = NSBitmapImageRep(data: data),
        let color = image.colorAt(x: Int(args[3])!, y: Int(args[4])!)?.usingColorSpace(.sRGB)
    else { fatalError("Could not sample the window capture.") }
    print([color.redComponent, color.greenComponent, color.blueComponent].map { String(Int(($0 * 255).rounded())) }.joined(separator: " "))
    exit(0)
}
if args[1] == "dictation-editor" {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let editor = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 215),
        styleMask: [.titled, .closable], backing: .buffered, defer: false)
    editor.title = editorTitle
    let first = NSTextField(string: "Original: ")
    let second = NSTextField(string: "Unchanged")
    let password = NSSecureTextField(frame: .zero)
    for (i, pair) in [(first, "Original field"), (second, "Other field"), (password as NSTextField, "Password field")].enumerated() {
        pair.0.frame = CGRect(x: 24, y: CGFloat(148 - i * 40), width: 430, height: 27)
        pair.0.setAccessibilityLabel(pair.1)
        editor.contentView?.addSubview(pair.0)
    }
    editor.center()
    editor.makeKeyAndOrderFront(nil)
    editor.makeFirstResponder(first)
    (first.currentEditor() as? NSTextView)?.moveToEndOfLine(nil)
    app.activate(ignoringOtherApps: true)
    if args.count == 3 {
        let request = URL(fileURLWithPath: args[2])
        _ = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
            DispatchQueue.main.async {
                guard let action = try? String(contentsOf: request, encoding: .utf8) else { return }
                if action == "raise" {
                    // Make the title bar reachable without giving the editor keyboard focus.
                    editor.orderFrontRegardless()
                } else if let pid = Int32(action), let target = NSRunningApplication(processIdentifier: pid) {
                    if NSApp.isActive {
                        if #available(macOS 14.0, *) {
                            NSApp.yieldActivation(to: target)
                            _ = target.activate()
                        } else {
                            _ = target.activate(options: [.activateIgnoringOtherApps])
                        }
                    }
                    // Removing the request tells the fixture it is safe to send input to the target.
                    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return }
                }
                try? FileManager.default.removeItem(at: request)
            }
        }
    }
    app.run()
    exit(0)
}
if args[1] == "clipboard-get" {
    print(NSPasteboard.general.string(forType: .string) ?? "", terminator: "")
    exit(0)
}
if args[1] == "clipboard-set" {
    NSPasteboard.general.clearContents()
    guard NSPasteboard.general.setString(args[2], forType: .string) else { exit(1) }
    exit(0)
}
let pid = Int32(args[1])!
let operation = args[2]
let title = args[3]

func fail(_ text: String) -> Never {
    FileHandle.standardError.write(Data("\(text)\n".utf8))
    exit(1)
}

func visibleWindows() -> [(Int, CGRect)] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let windows: [(Int, CGRect)] = list.compactMap { item in
        guard item[kCGWindowOwnerPID as String] as? Int32 == pid,
            item[kCGWindowLayer as String] as? Int == 0,
            let bounds = item[kCGWindowBounds as String] as? [String: Any],
            let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary), rect.width >= 420,
            let number = item[kCGWindowNumber as String] as? Int else { return nil }
        if let name = item[kCGWindowName as String] as? String, !name.isEmpty, name != title { return nil }
        return (number, rect)
    }
    return windows
}

func window() -> (Int, CGRect)? { visibleWindows().first }

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func elementAttribute(_ item: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = attribute(item, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func hasName(_ item: AXUIElement, _ name: String, prefix: Bool = false, anywhere: Bool = false) -> Bool {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, "AXLabel"].contains {
        guard let text = attribute(item, $0) as? String else { return false }
        if anywhere { return text.range(of: name, options: .caseInsensitive) != nil }
        return prefix ? text.hasPrefix(name) : text == name
    }
}

func named(_ roots: [AXUIElement], _ name: String, role: String? = nil, prefix: Bool = false, anywhere: Bool = false) -> AXUIElement? {
    var queue = roots
    var index = 0
    while index < queue.count && index < 1500 {
        let item = queue[index]
        index += 1
        if role == nil || attribute(item, kAXRoleAttribute) as? String == role {
            if hasName(item, name, prefix: prefix, anywhere: anywhere) { return item }
            if let label = elementAttribute(item, kAXTitleUIElementAttribute),
                hasName(label, name, prefix: prefix, anywhere: anywhere) { return item }
        }
        queue.append(contentsOf: attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? [])
    }
    return nil
}

func firstRole(_ roots: [AXUIElement], _ role: String) -> AXUIElement? {
    var queue = roots
    var index = 0
    while index < queue.count && index < 1500 {
        let item = queue[index]
        index += 1
        if attribute(item, kAXRoleAttribute) as? String == role { return item }
        queue.append(contentsOf: attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? [])
    }
    return nil
}

func waitForElement(_ description: String, timeout: TimeInterval, observe: () -> AXUIElement?) -> AXUIElement {
    let deadline = ProcessInfo.processInfo.systemUptime + timeout
    repeat {
        if let item = observe() { return item }
        Thread.sleep(forTimeInterval: 0.2)
    } while ProcessInfo.processInfo.systemUptime < deadline
    fail("Could not see \(description) in the installed app or menu bar.")
}

func waitForNamed(_ roots: [AXUIElement], _ name: String, role: String? = nil, prefix: Bool = false, anywhere: Bool = false) -> AXUIElement {
    waitForElement("'\(name)' (\(role ?? "any role"))", timeout: 15) {
        named(roots, name, role: role, prefix: prefix, anywhere: anywhere)
    }
}

func bounds(_ item: AXUIElement) -> CGRect? {
    guard let position = attribute(item, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
          let extent = attribute(item, kAXSizeAttribute), CFGetTypeID(extent) == AXValueGetTypeID()
    else { return nil }
    var point = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(extent as! AXValue, .cgSize, &size), size != .zero
    else { return nil }
    return CGRect(origin: point, size: size)
}

func clickCenter(_ item: AXUIElement) {
    // WebKit scrolls a page control below the fold into view before the click.
    if AXUIElementPerformAction(item, "AXScrollToVisible" as CFString) == .success { Thread.sleep(forTimeInterval: 0.3) }
    guard let rect = bounds(item) else { fail("The control has no screen bounds.") }
    pointAt(CGPoint(x: rect.midX, y: rect.midY), click: true)
}

func press(_ item: AXUIElement) {
    if AXUIElementPerformAction(item, kAXPressAction as CFString) != .success { clickCenter(item) }
}

func capture(_ arguments: [String]) throws {
    let command = Process()
    command.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    command.arguments = ["-x"] + arguments
    try command.run()
    command.waitUntilExit()
    if command.terminationStatus != 0 { fail("Could not capture the installed app.") }
}

if operation == "tray-shot" {
    guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else { fail("The menu bar driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)
    guard let extras = attribute(app, "AXExtrasMenuBar"), CFGetTypeID(extras) == AXUIElementGetTypeID()
    else { fail("The app has no accessible π menu bar item.") }
    let bar = extras as! AXUIElement
    let item = named([bar], "π") ?? (attribute(bar, kAXChildrenAttribute) as? [AXUIElement])?.first
    guard let item = item else { fail("Could not find the π menu bar item.") }
    clickCenter(item)
    let row = waitForNamed([item, bar, app], args[3], role: kAXMenuItemRole)
    guard let menu = elementAttribute(row, kAXParentAttribute), let menuBounds = bounds(menu), let itemBounds = bounds(item)
    else { fail("The open π menu has no screen bounds.") }
    let region = menuBounds.union(itemBounds).integral
    let crop = "\(Int(region.minX)),\(Int(region.minY)),\(Int(region.width)),\(Int(region.height))"
    try capture(["-R", crop, args[4]])
    clickCenter(row)
    exit(0)
}

func waitForWindow() -> (Int, CGRect) {
    for _ in 0..<60 {
        if let found = window() { return found }
        Thread.sleep(forTimeInterval: 0.3)
    }
    let windows = CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [[String: Any]] ?? []
    let owned = windows.filter { $0[kCGWindowOwnerPID as String] as? Int32 == pid }
    let details = owned.map { window in
        let title = window[kCGWindowName as String] as? String ?? "(untitled)"
        let bounds = window[kCGWindowBounds as String] ?? "(no bounds)"
        return "\(title) \(bounds)"
    }.joined(separator: "; ")
    fail("The installed app did not show '\(title)'. Its \(owned.count) windows: \(details)")
}

func requirePostEvent() {
    guard CGPreflightPostEventAccess() else { fail("macOS has not authorized the installer input driver to post Quartz events.") }
}

func prepareInput() {
    requirePostEvent()
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
        NSRunningApplication(processIdentifier: pid)?.activate(options: [])
        Thread.sleep(forTimeInterval: 0.3)
    }
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
        // The download fixture retries this exact pre-input error after Finder takes focus.
        fail("The installed app is not in the foreground.")
    }
}

func waitForFocusedField(_ expected: String) {
    guard AXIsProcessTrusted() else { fail("macOS has not authorized accessibility read-back for the installer input driver.") }
    let app = AXUIElementCreateApplication(pid)

    // Poll observations only. Do not post more input or change the field.
    let start = ProcessInfo.processInfo.systemUptime
    while ProcessInfo.processInfo.systemUptime - start < 5 {
        if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
            let focus = attribute(app, kAXFocusedUIElementAttribute), CFGetTypeID(focus) == AXUIElementGetTypeID() {
            let field = focus as! AXUIElement
            if attribute(field, kAXRoleAttribute) as? String == kAXTextFieldRole,
                attribute(field, kAXValueAttribute) as? String == expected { return }
        }
        Thread.sleep(forTimeInterval: 0.1)
    }
    fail("The focused Server address field did not contain the fixture address.")
}

func waitForWindowState(fullScreen expected: Bool, content: String) -> (String, AXUIElement) {
    guard AXIsProcessTrusted() else { fail("The app's input driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)
    let deadline = ProcessInfo.processInfo.systemUptime + 7
    var state = "No window state available."
    repeat {
        // Read AppKit's window state from the installed process through Accessibility.
        let frontmost = NSWorkspace.shared.frontmostApplication
        let focused = elementAttribute(app, kAXFocusedWindowAttribute)
        let fullScreen = focused.flatMap { attribute($0, "AXFullScreen") as? Bool }
        let isKeyWindow = focused.map { hasName($0, title) && named([$0], content) != nil } ?? false
        let flag = fullScreen.map { $0 ? "true" : "false" } ?? "unavailable"
        state = "AXFullScreen=\(flag), isKeyWindow=\(isKeyWindow), frontmostApp=\(frontmost?.bundleIdentifier ?? "none") (pid \(frontmost?.processIdentifier ?? -1))"
        if let focused = focused, fullScreen == expected, isKeyWindow, frontmost?.processIdentifier == pid {
            return (state, focused)
        }
        Thread.sleep(forTimeInterval: 0.1)
    } while ProcessInfo.processInfo.systemUptime < deadline
    fail("Did not see the active '\(content)' window with Full Screen=\(expected). Last state: \(state)")
}

func key(_ code: CGKeyCode, flags: CGEventFlags = [], text: String? = nil, recipient: pid_t? = nil) {
    for pressed in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: pressed) else { fail("Cannot create key event.") }
        // The installer runs other UI fixtures in this same desktop session.
        event.flags = pressed ? flags : []
        if let text = text {
            let units = Array(text.utf16)
            units.withUnsafeBufferPointer { event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress!) }
        }
        if let recipient = recipient { event.postToPid(recipient) }
        else { event.post(tap: .cghidEventTap) }
    }
}

func dictationKeys(hold: Int, chord: [CGKeyCode]) {
    let modifiers: [CGKeyCode: UInt64] = [
        59: CGEventFlags.maskControl.rawValue | 0x01, 62: CGEventFlags.maskControl.rawValue | 0x2000,
        58: CGEventFlags.maskAlternate.rawValue | 0x20, 61: CGEventFlags.maskAlternate.rawValue | 0x40,
        55: CGEventFlags.maskCommand.rawValue | 0x08, 54: CGEventFlags.maskCommand.rawValue | 0x10,
        56: CGEventFlags.maskShift.rawValue | 0x02, 60: CGEventFlags.maskShift.rawValue | 0x04,
    ]
    var depressed: Set<CGKeyCode> = []
    typealias Sample = (code: CGKeyCode, flags: UInt64, down: Bool, at: TimeInterval)

    func postBatch(_ codes: [CGKeyCode], down: Bool) -> [Sample] {
        let events = codes.map { code -> CGEvent in
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { fail("Cannot create key event.") }
            if modifiers[code] != nil {
                event.type = .flagsChanged
                if down { depressed.insert(code) }
                else { depressed.remove(code) }
            }
            event.flags = CGEventFlags(rawValue: depressed.reduce(0) { $0 | (modifiers[$1] ?? 0) })
            return event
        }
        return zip(codes, events).map { code, event in
            let at = ProcessInfo.processInfo.systemUptime
            event.post(tap: .cghidEventTap)
            return (code, event.flags.rawValue, down, at)
        }
    }

    guard (0...2000).contains(hold), (1...5).contains(chord.count) else { fail("Invalid dictation input.") }
    // A sleep after the first modifier can overshoot the app's hold threshold on a loaded runner.
    // Post all presses together. Only wait for the requested duration of the complete chord.
    let presses = postBatch(chord, down: true)
    Thread.sleep(forTimeInterval: Double(hold) / 1000)
    let releases = postBatch(Array(chord.reversed()), down: false)
    for event in presses + releases {
        print("dictation keys driver \(event.at): key=\(event.code) down=\(event.down) flags=0x\(String(event.flags, radix: 16))")
    }
}

func selectFile(_ path: String) {
    guard AXIsProcessTrusted() else { fail("The file picker driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)

    func focus() -> AXUIElement? { elementAttribute(app, kAXFocusedUIElementAttribute) }

    // The controller reports "selecting" before AppKit has presented the Open panel.
    let panel = waitForElement("the installer Open sheet", timeout: 8) {
        let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
        guard let owner = windows.first(where: { hasName($0, title) }) else { return nil }
        let sheets = attribute(owner, "AXSheets") as? [AXUIElement] ?? []
        let children = attribute(owner, kAXChildrenAttribute) as? [AXUIElement] ?? []
        return (sheets + children).first { attribute($0, kAXRoleAttribute) as? String == "AXSheet" }
    }
    prepareInput()
    let previous = focus()
    key(5, flags: [.maskCommand, .maskShift]) // Go to Folder
    let pathField = waitForElement("the Go to Folder field", timeout: 5) {
        guard let field = focus(), previous.map({ !CFEqual($0, field) }) ?? true,
            let role = attribute(field, kAXRoleAttribute) as? String,
            role == kAXTextFieldRole || role == kAXComboBoxRole else { return nil }
        return field
    }

    let clipboard = NSPasteboard.general
    clipboard.clearContents()
    guard clipboard.setString(path, forType: .string) else { fail("Could not copy the fixture path.") }
    key(9, flags: .maskCommand)
    _ = waitForElement("the pasted fixture path", timeout: 5) {
        guard let field = focus(), CFEqual(field, pathField),
            attribute(field, kAXValueAttribute) as? String == path else { return nil }
        return field
    }
    key(36) // Go to the file.
    let open = waitForElement("the enabled Open button after Go to Folder", timeout: 6) {
        guard focus().map({ !CFEqual($0, pathField) }) ?? true,
            let button = named([panel], "Open", role: kAXButtonRole),
            attribute(button, kAXEnabledAttribute) as? Bool == true else { return nil }
        return button
    }
    press(open)
}

func capture(_ path: String, window: Int? = nil) throws {
    try capture((window.map { ["-o", "-l", String($0)] } ?? ["-m"]) + [path])
}

func pointAt(_ point: CGPoint, click: Bool, right: Bool = false, flags: CGEventFlags = []) {
    let buttons: [CGEventType] = right ? [.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp]
    for type: CGEventType in click ? [.mouseMoved] + buttons : [.mouseMoved] {
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: right ? .right : .left)
        else { fail("Cannot create mouse event.") }
        event.flags = flags
        if type != .mouseMoved { event.setIntegerValueField(.mouseEventClickState, value: 1) }
        event.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.04)
    }
}

func usePageContext(target: String, command: String, proof: String, paste: String?) throws {
    prepareInput()
    guard AXIsProcessTrusted() else { fail("The app's input driver needs Accessibility permission.") }
    let item = waitForNamed([AXUIElementCreateApplication(pid)], target)
    guard let rect = bounds(item) else { fail("The context menu target has no screen bounds.") }
    if let paste = paste {
        NSPasteboard.general.clearContents()
        guard NSPasteboard.general.setString(paste, forType: .string) else { fail("Cannot seed the test clipboard.") }
    }
    let point = CGPoint(x: rect.midX, y: rect.midY)
    let menuLayer = CGWindowLevelForKey(.popUpMenuWindow)
    func menuWindows() -> Set<Int> {
        let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
        return Set(windows.compactMap { window in
            guard window[kCGWindowOwnerPID as String] as? Int32 == pid,
                window[kCGWindowLayer as String] as? Int32 == menuLayer
            else { return nil }
            return window[kCGWindowNumber as String] as? Int
        })
    }

    // WebKit may wait for spelling suggestions before it shows the native menu.
    // Wait for a new popup owned by this app before spending any OCR attempts.
    let before = menuWindows()
    let start = ProcessInfo.processInfo.systemUptime
    pointAt(point, click: true, right: true)
    var shown = menuWindows()
    while shown.isSubset(of: before), ProcessInfo.processInfo.systemUptime - start < 10 {
        Thread.sleep(forTimeInterval: 0.15)
        shown = menuWindows()
    }
    guard !shown.isSubset(of: before) else {
        try capture(proof)
        key(53)
        fail("The page context menu window for '\(target)' did not appear within 10 seconds.")
    }
    let elapsed = String(format: "%.2f", ProcessInfo.processInfo.systemUptime - start)
    FileHandle.standardError.write(Data("The page context menu for '\(target)' appeared after \(elapsed) s.\n".utf8))

    let screen = CGDisplayBounds(CGMainDisplayID())
    // The verified fixture page never renders the native command labels in its content.
    for _ in 0..<7 {
        Thread.sleep(forTimeInterval: 0.3)
        try capture(proof)
        let recognition = VNRecognizeTextRequest()
        recognition.recognitionLevel = .accurate
        try VNImageRequestHandler(url: URL(fileURLWithPath: proof), options: [:]).perform([recognition])
        for result in recognition.results ?? [] {
            guard let word = result.topCandidates(1).first?.string, word.localizedCaseInsensitiveContains(command) else { continue }
            let rect = result.boundingBox
            let center = CGPoint(x: screen.minX + rect.midX * screen.width, y: screen.minY + (1 - rect.midY) * screen.height)
            if abs(center.x - point.x) < 360 && abs(center.y - point.y) < 400 {
                pointAt(center, click: true)
                return
            }
        }
    }
    key(53)
    fail("The page context menu did not show '\(command)'.")
}

func useStatusMenu(badge: String, submenu: String, select: String, proof: String, other: String, anchor: CGPoint?) throws {
    requirePostEvent()
    let screen = CGDisplayBounds(CGMainDisplayID())
    let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
    let status = windows.first { window in
        guard window[kCGWindowOwnerPID as String] as? Int32 == pid,
            let bounds = window[kCGWindowBounds as String] as? [String: Any],
            let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return false }
        return rect.minY < screen.minY + 8 && rect.height >= 18 && rect.height <= 48 && rect.width < 180
    }
    let bounds = status?[kCGWindowBounds as String] as? [String: Any]
    let rect = bounds.flatMap { CGRect(dictionaryRepresentation: $0 as CFDictionary) }
    let point = rect.map { CGPoint(x: $0.midX, y: $0.midY) } ?? anchor
    guard let point = point, screen.contains(point), point.y < screen.minY + 48 else {
        if proof != "-" { try capture(proof) }
        fail("No π status item for the installed app.")
    }
    pointAt(point, click: true)

    // Read the real menu on this display. Unlike AX inspection, this needs only the screenshot
    // and Quartz input access already used by the installer smoke, not an additional TCC grant.
    let temp = FileManager.default.temporaryDirectory.appendingPathComponent("pocket-menu-\(UUID().uuidString).png")
    defer { try? FileManager.default.removeItem(at: temp) }
    func waitForText(_ sought: String) throws -> CGPoint {
        var lines: [String] = []
        for _ in 0..<7 {
            Thread.sleep(forTimeInterval: 0.25)
            try capture(temp.path)
            let recognition = VNRecognizeTextRequest()
            recognition.recognitionLevel = .accurate
            try VNImageRequestHandler(url: temp, options: [:]).perform([recognition])
            lines = []
            for result in recognition.results ?? [] {
                guard let text = result.topCandidates(1).first?.string else { continue }
                lines.append(text)
                if text.localizedCaseInsensitiveContains(sought) {
                    let rect = result.boundingBox
                    return CGPoint(x: screen.minX + rect.midX * screen.width, y: screen.minY + (1 - rect.midY) * screen.height)
                }
            }
        }
        if proof != "-" { try capture(proof) }
        key(53) // Leave menu tracking before the test uses native actions without a click.
        fail("The π menu did not show '\(sought)' after a click on the status item at \(point). Visible text: \(lines.joined(separator: " | "))")
    }
    _ = try waitForText(badge)
    if submenu != "-" { pointAt(try waitForText(submenu), click: false) }
    if other != "-" { _ = try waitForText(other) }
    let item = try waitForText(select)
    if proof != "-" { try capture(proof) }
    pointAt(item, click: true)
}

if operation == "tray" {
    var anchor: CGPoint?
    if args.count > 9, let x = Double(args[8]), let y = Double(args[9]) { anchor = CGPoint(x: x, y: y) }
    try useStatusMenu(badge: title, submenu: args[4], select: args[5], proof: args[6], other: args[7], anchor: anchor)
    Thread.sleep(forTimeInterval: 0.25)
    exit(0)
}

if operation == "foreground" {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { fail("The dictation pill took focus from the test editor.") }
    exit(0)
}
if operation == "peek-text" || operation == "peek-words" || operation == "shot-without-focus" {
    let app = AXUIElementCreateApplication(pid)
    func pill() -> AXUIElement? {
        (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first { hasName($0, title) }
    }
    if operation == "peek-text" || operation == "peek-words" {
        // The panel can order out and back in when results arrive. Resolve its AX element each time.
        _ = waitForElement("'\(args[4])' in the dictation pill", timeout: 20) {
            guard let panel = pill() else { return nil }
            return named([panel], args[4], prefix: true, anywhere: operation == "peek-words")
        }
    } else {
        let panel = waitForElement("the floating dictation pill", timeout: 20, observe: pill)
        guard let area = bounds(panel)?.insetBy(dx: -4, dy: -4).integral else { fail("The pill has no screen bounds.") }
        try capture(["-R", "\(Int(area.minX)),\(Int(area.minY)),\(Int(area.width)),\(Int(area.height))", args[4]])
    }
    exit(0)
}

if operation == "minimize" || operation == "expect-front" {
    guard AXIsProcessTrusted() else { fail("The app's input driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)
    func titled() -> AXUIElement? {
        (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first { hasName($0, title) }
    }
    let owner = waitForElement("the '\(title)' window", timeout: 15, observe: titled)
    if operation == "minimize" {
        AXUIElementSetAttributeValue(owner, kAXMinimizedAttribute as CFString, kCFBooleanTrue)
        _ = waitForElement("a minimized '\(title)' window", timeout: 5) {
            guard let found = titled(), attribute(found, kAXMinimizedAttribute) as? Bool == true else { return nil }
            return found
        }
        exit(0)
    }
    // Back must end on a shown, restored window that has the focus, without help from the driver.
    _ = waitForElement("'\(title)' as the visible, restored, focused window", timeout: 10) {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid, window() != nil,
            let focused = elementAttribute(app, kAXFocusedWindowAttribute), hasName(focused, title),
            attribute(focused, kAXMinimizedAttribute) as? Bool != true else { return nil }
        return focused
    }
    exit(0)
}

if operation == "wait-closed" {
    guard AXIsProcessTrusted() else { fail("The app's input driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)
    for _ in 0..<60 {
        if let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement],
           !windows.contains(where: { hasName($0, title) }) { exit(0) }
        Thread.sleep(forTimeInterval: 0.3)
    }
    fail("The installed app did not close '\(title)'.")
}
if operation == "count" {
    print(visibleWindows().count)
    exit(0)
}
if operation == "front-text" {
    guard AXIsProcessTrusted() else { fail("The app's input driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)
    _ = waitForElement("'\(args[4])' in the front window", timeout: 15) {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
            let front = elementAttribute(app, kAXFocusedWindowAttribute), hasName(front, title) else { return nil }
        return named([front], args[4])
    }
    exit(0)
}
if ["wait-full-screen", "shot-full-screen", "close-after-full-screen"].contains(operation) {
    let fullScreen = operation != "close-after-full-screen"
    if !fullScreen { requirePostEvent() }
    let (state, focused) = waitForWindowState(fullScreen: fullScreen, content: args[4])
    if operation == "shot-full-screen" {
        // Quartz can list a window from the other Space during the switch. Capture
        // the screen region of the verified key window, not an ID from that list.
        guard let rect = bounds(focused)?.integral, !rect.isEmpty else { fail("The full-screen view has no screen bounds.") }
        let region = "\(Int(rect.minX)),\(Int(rect.minY)),\(Int(rect.width)),\(Int(rect.height))"
        try capture(["-R", region, args[5]])
        exit(0)
    }
    print("\(fullScreen ? "Full Screen entered" : "Before Cmd+W"): \(state)")
    if !fullScreen {
        // During a Space change, the hosted desktop can drop a globally posted key even
        // after Accessibility reports the right focused view. Send the physical key code
        // to the verified foreground process, not directly to the Close action.
        // A key posted to the process while the Space animation still runs can be dropped before AppKit sees it
        // (the app logged no key at all). Post it again only while the verified window is still open, so a second
        // key never closes the window behind it. Accessibility can list only some windows during the Space change,
        // so follow the focused window's own element: it is open while it still has a role and keeps the focus.
        let app = AXUIElementCreateApplication(pid)
        func open() -> Bool {
            guard attribute(focused, kAXRoleAttribute) as? String != nil,
                let now = elementAttribute(app, kAXFocusedWindowAttribute) else { return false }
            return CFEqual(now, focused)
        }
        for attempt in 1...3 {
            print("Post Cmd+W to Pi Pocket at uptime \(ProcessInfo.processInfo.systemUptime) (attempt \(attempt)).")
            key(13, flags: .maskCommand, recipient: pid)
            let deadline = ProcessInfo.processInfo.systemUptime + 2.5
            while open() && ProcessInfo.processInfo.systemUptime < deadline { Thread.sleep(forTimeInterval: 0.1) }
            if !open() { break }
        }
    }
    exit(0)
}

let (number, rect) = waitForWindow()
switch operation {
case "find": break
case "activate-fixture-editor":
    requirePostEvent()
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
        // The editor moved its window forward without taking keyboard focus.
        pointAt(CGPoint(x: rect.maxX - 60, y: rect.minY + 13), click: true)
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        while NSWorkspace.shared.frontmostApplication?.processIdentifier != pid &&
            ProcessInfo.processInfo.systemUptime < deadline {
            Thread.sleep(forTimeInterval: 0.1)
        }
    }
    prepareInput()
case "shot":
    try capture(args[4], window: number)
case "context":
    try usePageContext(target: args[4], command: args[5], proof: args[6], paste: args.count > 7 ? args[7] : nil)
case "menu":
    prepareInput()
    let app = AXUIElementCreateApplication(pid)
    guard let bar = elementAttribute(app, kAXMenuBarAttribute) else { fail("The app has no accessible menu bar.") }
    let group = waitForNamed([bar], args[4], role: kAXMenuBarItemRole)
    press(group)
    press(waitForNamed([group], args[5], role: kAXMenuItemRole))
case "dictation-keys":
    prepareInput()
    guard let hold = Int(args[4]) else { fail("Invalid dictation input.") }
    dictationKeys(hold: hold, chord: args[5].split(separator: ",").map {
        guard let code = CGKeyCode($0) else { fail("Invalid dictation key code.") }
        return code
    })
case "dictation-space":
    prepareInput()
    guard AXIsProcessTrusted() else { fail("The app's input driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)
    let name = args[4]
    _ = waitForElement("the focused '\(name)' field in '\(title)'", timeout: 5) {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
            let front = elementAttribute(app, kAXFocusedWindowAttribute), hasName(front, title),
            let field = elementAttribute(app, kAXFocusedUIElementAttribute),
            let role = attribute(field, kAXRoleAttribute) as? String,
            role == kAXTextFieldRole || role == kAXTextAreaRole,
            hasName(field, name) || elementAttribute(field, kAXTitleUIElementAttribute).map({ hasName($0, name) }) == true
        else { return nil }
        return field
    }
    dictationKeys(hold: 35, chord: [49]) // Space
case "dictation-menu":
    prepareInput()
    key(109, flags: [.maskControl, .maskShift]) // Ctrl+Shift+F10 in the isolated fixture profile.
    Thread.sleep(forTimeInterval: 0.6)
    let proof = args[4]
    try capture(proof)
    if args.count > 5 {
        guard AXIsProcessTrusted() else { fail("The dictation menu driver needs Accessibility permission.") }
        let label = args[5]
        let app = AXUIElementCreateApplication(pid)
        func shownMenus(_ bar: AXUIElement?) -> [AXUIElement] {
            let items = bar.flatMap { attribute($0, kAXChildrenAttribute) as? [AXUIElement] } ?? []
            return items.compactMap { elementAttribute($0, "AXShownMenuUIElement") }
        }
        let item = waitForElement("the '\(label)' item in the open π menu", timeout: 5) {
            let bar = elementAttribute(app, "AXExtrasMenuBar")
            let focused = elementAttribute(app, kAXFocusedUIElementAttribute)
            let roots = shownMenus(bar) + [bar, focused, app].compactMap { $0 }
            return named(roots, label, role: kAXMenuItemRole)
        }
        let clicked = AXUIElementPerformAction(item, kAXPressAction as CFString) != .success
        if clicked { clickCenter(item) }
        if args.count > 6 {
            Thread.sleep(forTimeInterval: 1)
            try capture(args[6]) // AXPress can keep the menu open after it runs the action.
        }
        if clicked, !shownMenus(elementAttribute(app, "AXExtrasMenuBar")).isEmpty {
            fail("The π menu stayed open after clicking Copy Last Dictation.")
        }
    } else {
        pointAt(CGPoint(x: rect.midX, y: rect.maxY - 45), click: true) // End mouse tracking.
    }
case "click":
    prepareInput()
    // Points are in the page. Seamless draws the page from the window's top edge and a System title bar puts it
    // below, so measure where the page's web area starts. Without Accessibility, assume the System title bar.
    let frame = NSWindow.frameRect(forContentRect: NSRect(x: 0, y: 0, width: 930, height: 710),
        styleMask: [.titled, .closable, .miniaturizable, .resizable])
    var origin = CGPoint(x: rect.minX, y: rect.minY + frame.height - 710)
    if AXIsProcessTrusted() {
        // WebKit can publish its web area a moment after the window.
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        repeat {
            let windows = attribute(AXUIElementCreateApplication(pid), kAXWindowsAttribute) as? [AXUIElement] ?? []
            if let owner = windows.first(where: { hasName($0, title) }),
                let page = firstRole([owner], "AXWebArea"),
                let area = bounds(page) {
                origin = area.origin
                break
            }
            Thread.sleep(forTimeInterval: 0.2)
        } while ProcessInfo.processInfo.systemUptime < deadline
    }
    let point = CGPoint(x: origin.x + Double(args[4])!, y: origin.y + Double(args[5])!)
    pointAt(point, click: true)
case "press", "press-button", "expect-text", "expect-prefix", "focus-field", "click-button", "toggle-check":
    prepareInput()
    guard AXIsProcessTrusted() else { fail("The app's input driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)
    if operation == "click-button" {
        // Do not select a similarly named label or native menu action in another accessibility root.
        let owner = waitForElement("the \(title) accessibility window", timeout: 5) {
            let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
            return windows.first { hasName($0, title) }
        }
        clickCenter(waitForNamed([owner], args[4], role: kAXButtonRole))
    } else if operation == "focus-field" {
        // Match the editable control, not the adjacent static text with the same name.
        let field = waitForElement("the editable field '\(args[4])'", timeout: 15) {
            named([app], args[4], role: kAXTextFieldRole) ?? named([app], args[4], role: kAXTextAreaRole)
        }
        clickCenter(field)
        if let focused = elementAttribute(app, kAXFocusedUIElementAttribute), CFEqual(focused, field) { break }
        guard AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else {
            fail("Could not focus '\(args[4])'.")
        }
        if title == editorTitle {
            _ = waitForElement("focus in '\(args[4])'", timeout: 5) {
                guard let focused = elementAttribute(app, kAXFocusedUIElementAttribute),
                    CFEqual(focused, field) || hasName(focused, args[4]) else { return nil }
                return focused
            }
        }
    } else if operation == "press-button" {
        // Wait for a real button, not a menu item with the same title or a disabled button.
        let button = waitForElement("the enabled '(args[4])' button", timeout: 15) {
            guard let item = named([app], args[4], role: kAXButtonRole),
                attribute(item, kAXEnabledAttribute) as? Bool == true else { return nil }
            return item
        }
        press(button)
    } else if operation == "toggle-check" {
        press(waitForNamed([app], args[4], role: kAXCheckBoxRole))
    } else {
        let item = waitForNamed([app], args[4], prefix: operation == "expect-prefix")
        if operation == "press" { press(item) }
    }
case "front-press", "modified":
    prepareInput()
    guard AXIsProcessTrusted() else { fail("The app's input driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)
    guard let front = elementAttribute(app, kAXFocusedWindowAttribute), hasName(front, title)
    else { fail("The requested window is not focused.") }
    if operation == "front-press" {
        // AppKit may resize the page when its native loading strip disappears. Press the
        // focused accessibility control instead of clicking its earlier screen position.
        press(waitForNamed([front], args[4]))
    } else {
        guard let link = bounds(waitForNamed([front], args[4], role: "AXLink")) else { fail("The link has no screen bounds.") }
        pointAt(CGPoint(x: link.midX, y: link.midY), click: true, flags: args[5] == "shift" ? .maskShift : .maskCommand)
    }
case "new-window", "back", "forward", "zoom-out", "full-screen":
    prepareInput()
    switch operation {
    case "new-window": key(45, flags: [.maskCommand, .maskShift])
    case "back": key(33, flags: .maskCommand) // Cmd+[
    case "forward": key(30, flags: .maskCommand) // Cmd+]
    case "zoom-out": key(27, flags: .maskCommand)
    default: key(3, flags: [.maskCommand, .maskControl])
    }
case "new":
    prepareInput()
    key(45, flags: .maskCommand) // Cmd+N
case "reload":
    prepareInput()
    key(15, flags: .maskCommand) // Cmd+R
case "settings":
    prepareInput()
    key(43, flags: .maskCommand) // Cmd+Comma
case "escape":
    prepareInput()
    key(53)
case "tab":
    prepareInput()
    key(48) // Leaves a field, so the page commits its change.
case "page-down":
    prepareInput()
    key(121) // Page Down.
case "selectAll":
    prepareInput()
    key(0, flags: .maskCommand) // Cmd+A
case "chooseNext":
    prepareInput()
    key(125) // Down
    key(36) // Return
case "choose-option":
    prepareInput()
    guard AXIsProcessTrusted() else { fail("The app's input driver needs Accessibility permission.") }
    let app = AXUIElementCreateApplication(pid)
    let popup = waitForElement("the enabled '\(args[4])' control", timeout: 15) {
        // Do not click through a folder sheet while AppKit is dismissing it.
        let main = elementAttribute(app, kAXFocusedWindowAttribute)
        let sheets = main.flatMap { attribute($0, "AXSheets") as? [AXUIElement] } ?? []
        guard sheets.isEmpty, let item = named([app], args[4], role: kAXPopUpButtonRole),
            (attribute(item, kAXEnabledAttribute) as? Bool) != false else { return nil }
        return item
    }
    clickCenter(popup)
    Thread.sleep(forTimeInterval: 0.5) // Let WebKit open its menu.
    if let option = named([popup, app], args[5], role: kAXMenuItemRole) {
        press(option)
    } else {
        // Some hosted desktops do not expose the open menu in AX. Move to the option by its
        // direction from the current one: the next option unless the caller says "up".
        key(args.count > 6 && args[6] == "up" ? 126 : 125)
        Thread.sleep(forTimeInterval: 0.25)
        key(36)
    }
case "type":
    prepareInput()
    // Paste the fixture address as one edit. WKWebView can delay individual Quartz key events while checking spelling.
    let pasteboard = NSPasteboard.general
    pasteboard.clearContents()
    guard pasteboard.setString(args[4], forType: .string) else { fail("Cannot copy the test address.") }
    key(9, flags: .maskCommand) // Cmd+V
case "type-private":
    prepareInput()
    guard let code = readLine(), code.range(of: "^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$", options: .regularExpression) != nil else {
        fail("Expected a disposable code on stdin.")
    }
    for character in code { key(0, text: String(character)) }
case "expect-field":
    prepareInput()
    waitForFocusedField(args[4])
case "read-field":
    let view = waitForNamed([AXUIElementCreateApplication(pid)], args[4], role: kAXTextFieldRole)
    print(attribute(view, kAXValueAttribute) as? String ?? "", terminator: "")
case "select-file":
    selectFile(args[4])
case "close":
    prepareInput()
    key(13, flags: .maskCommand) // Cmd+W
default: fail("Unknown test operation.")
}
Thread.sleep(forTimeInterval: 0.25)
