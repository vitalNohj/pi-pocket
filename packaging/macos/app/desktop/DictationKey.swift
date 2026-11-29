import Cocoa
import WebKit

// Do not intercept or save typing. Install the global monitor only with the opt-in and permission.
final class DictationKey {
    private static let tapSeconds: TimeInterval = 0.3
    // Device-specific flags distinguish the two sides even if both keys in a pair are down.
    // Slot order matches controller/dictation/keys.mjs.
    private static let names = ["ControlLeft", "ControlRight", "AltLeft", "AltRight",
        "MetaLeft", "MetaRight", "ShiftLeft", "ShiftRight"]
    private static let codes: [UInt16] = [59, 62, 58, 61, 55, 54, 56, 60]
    private static let masks: [UInt] = [0x01, 0x2000, 0x20, 0x40, 0x08, 0x10, 0x02, 0x04]
    private static let keys: [String: UInt16] = {
        let letters: [UInt16] = [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46,
            45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6]
        let digits: [UInt16] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25]
        let function: [UInt16] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109,
            103, 111, 105, 107, 113, 106, 64, 79, 80, 90]
        var keys: [String: UInt16] = ["Space": 49]
        for (letter, code) in zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ", letters) { keys["Key\(letter)"] = code }
        for (number, code) in digits.enumerated() { keys["Digit\(number)"] = code }
        for (index, code) in function.enumerated() { keys["F\(index + 1)"] = code }
        return keys
    }()

    private let target: () -> (AnyObject, String)?
    private let prefs: () -> [String: Any]
    private let send: (AnyObject, String, String) -> Void
    private var monitor: Any?
    private var global: Any?
    private var resign: NSObjectProtocol?
    private weak var route: AnyObject?
    private var scope: String?
    private var frontPid: pid_t?
    // Only currently depressed key codes for chord matching; cleared on context change.
    private var down = Set<UInt16>()
    private var timer: Timer?
    private var keySetting: String?
    private var mainKey: UInt16?
    private var modifiers = 0
    private var legacy = false
    private var activeModifiers = 0
    private var pressedAt: TimeInterval?
    private var began = false
    private var mode = "both"

    init(target: @escaping () -> (AnyObject, String)?, prefs: @escaping () -> [String: Any],
        send: @escaping (AnyObject, String, String) -> Void) {
        self.target = target
        self.prefs = prefs
        self.send = send
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp, .flagsChanged]) { [weak self] event in
            self?.update(event)
            return event
        }
        resign = NotificationCenter.default.addObserver(forName: NSWindow.didResignKeyNotification, object: nil, queue: .main) { [weak self] note in
            if let self = self, note.object as? NSWindow === (self.route as? WKWebView)?.window { self.blur() }
        }
    }

    deinit {
        if let monitor = monitor { NSEvent.removeMonitor(monitor) }
        if let global = global { NSEvent.removeMonitor(global) }
        if let resign = resign { NotificationCenter.default.removeObserver(resign) }
        reset()
    }

    func setGlobal(_ enabled: Bool) -> Bool {
        if enabled, global == nil {
            global = NSEvent.addGlobalMonitorForEvents(matching: [.keyDown, .keyUp, .flagsChanged]) { [weak self] event in
                self?.update(event)
            }
        } else if !enabled, let global = global {
            NSEvent.removeMonitor(global)
            self.global = nil
            if !NSApp.isActive { blur() }
        }
        return global != nil
    }

    private var foreground: pid_t? { NSWorkspace.shared.frontmostApplication?.processIdentifier }

    private func reset() {
        timer?.invalidate()
        timer = nil
        pressedAt = nil
        began = false
    }

    private func blur() {
        interrupt()
        down.removeAll()
        route = nil
        scope = nil
        frontPid = nil
    }

    private func interrupt() {
        let held = began
        reset()
        if held, let route = route, let scope = scope { send(route, scope, "interrupt") }
    }

    private func setBinding(_ setting: String?) {
        keySetting = setting
        modifiers = 0
        mainKey = nil
        legacy = setting == "primary-shift-d"
        if legacy { mainKey = Self.keys["KeyD"]; return }
        if setting == "default" { modifiers = 8; return } // Right Option
        guard let setting = setting, setting != "none" else { return }
        for part in setting.split(separator: "+").map(String.init) {
            if let slot = Self.names.firstIndex(of: part) { modifiers |= 1 << slot }
            else if let code = Self.keys[part] { mainKey = code }
            else { modifiers = 0; mainKey = nil; return }
        }
    }

    private static func composing(_ route: AnyObject) -> Bool {
        ((route as? WKWebView)?.window?.firstResponder as? NSTextInputClient)?.hasMarkedText() == true
    }

    private func update(_ event: NSEvent) {
        guard let (front, currentScope) = target() else { blur(); return }
        let pid = foreground
        if front !== route || scope != currentScope || pid != frontPid {
            blur()
            route = front
            scope = currentScope
            frontPid = pid
        }

        let preferences = prefs()
        let setting = preferences["key"] as? String
        let nextMode = preferences["keyMode"] as? String ?? "both"
        if nextMode != mode || setting != keySetting {
            interrupt()
            mode = nextMode
            setBinding(setting)
        }

        let flags = event.modifierFlags.intersection([.command, .shift, .control, .option])
        // Some AppKit responder paths handle Escape before the page sees it. Let the
        // normal key-down proceed, then cancel any recording still active on release.
        if event.type == .keyUp, event.keyCode == 53, flags.isEmpty, !Self.composing(front) {
            send(front, currentScope, "escape")
        }
        if front is WKWebView, event.type == .keyDown, event.keyCode == 109, flags == [.control, .shift], !event.isARepeat {
            send(front, currentScope, "fixture-menu")
        }

        let vk = event.keyCode
        let bit = Self.codes.firstIndex(of: vk).map { 1 << $0 } ?? 0
        let actual = Self.masks.enumerated().reduce(0) { result, item in
            event.modifierFlags.rawValue & item.element != 0 ? result | (1 << item.offset) : result
        }
        let press = event.type == .keyDown || (event.type == .flagsChanged && (bit == 0 || actual & bit != 0))
        let release = event.type == .keyUp || (event.type == .flagsChanged && bit != 0 && actual & bit == 0)
        let newPress = press && (event.type != .keyDown || (!event.isARepeat && !down.contains(vk)))
        let otherKey = !down.isEmpty
        if event.type == .keyDown { down.insert(vk) }
        if event.type == .keyUp { down.remove(vk) }
        // AppKit can omit ordinary key-up events while Command is down.
        if release && bit & 0x30 != 0 { down.removeAll() }

        if let started = pressedAt {
            if newPress {
                interrupt()
            } else if release && (vk == mainKey || activeModifiers & bit != 0) {
                if began { send(front, currentScope, "release") }
                else if !Self.composing(front), mode == "tap" || (mode == "both" && event.timestamp - started < Self.tapSeconds) {
                    send(front, currentScope, "toggle")
                }
                reset()
            }
            return
        }

        guard newPress, !otherKey, mainKey.map({ vk == $0 }) ?? (modifiers & bit != 0), !Self.composing(front) else { return }
        // Check both device flags and modifier families. Extra modifiers never count.
        let expectedFlags: [NSEvent.ModifierFlags] = [.control, .option, .command, .shift]
        let consistent = expectedFlags.enumerated().allSatisfy { flags.contains($0.element) == (actual & (3 << (2 * $0.offset)) != 0) }
        let match = legacy ? actual & ~0xF0 == 0 && actual & 0x30 != 0 && actual & 0xC0 != 0 : actual == modifiers
        guard consistent, match else { return }
        pressedAt = event.timestamp
        activeModifiers = actual
        if mode != "tap" {
            timer = Timer.scheduledTimer(withTimeInterval: Self.tapSeconds, repeats: false) { [weak self, weak front] _ in
                guard let self = self, let front = front, let (current, scope) = self.target(), current === front,
                    scope == self.scope, self.foreground == self.frontPid, !Self.composing(front) else { return }
                let preferences = self.prefs()
                guard preferences["key"] as? String == self.keySetting,
                    (preferences["keyMode"] as? String ?? "both") == self.mode else { return }
                self.began = true
                self.send(front, scope, "hold")
            }
        }
    }
}
