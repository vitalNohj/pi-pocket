import ApplicationServices
import Cocoa

// Compiled only into the macOS smoke installer. Test input and output stay in the
// disposable state directory. Only the loopback and offline dictation fixtures enable these commands.
@MainActor
final class StatusMenuFixture: NSObject {
    private enum Action: String {
        case firstPin, secondPin, newSession, settings, dictate, cancelDictation, copyDictation

        var id: String {
            switch self {
            case .firstPin, .secondPin: return "window.pinned"
            case .newSession: return "window.newSession"
            case .settings: return "settings.open"
            case .dictate: return "dictation.toggle"
            case .cancelDictation: return "dictation.anywhere.cancel"
            case .copyDictation: return "dictation.copyLast"
            }
        }
    }

    private weak var app: AppDelegate?
    private let request: URL
    private let evidence: URL
    private var lastReport: Data?

    private init(app: AppDelegate, folder: URL) {
        self.app = app
        request = folder.appendingPathComponent("status-menu-action.txt")
        evidence = folder.appendingPathComponent("status-menu-model.json")
    }

    static func start(for app: AppDelegate) {
        let environment = ProcessInfo.processInfo.environment
        guard environment["PI_POCKET_TEST_STATUS_MENU"] == "1",
            environment["PI_POCKET_DESKTOP_STATE"]?.hasPrefix("/") == true else { return }
        let probe = StatusMenuFixture(app: app, folder: app.stateFolder)
        // The default run-loop mode does not run this timer during user menu tracking.
        _ = Timer.scheduledTimer(timeInterval: 0.2, target: probe, selector: #selector(StatusMenuFixture.poll(_:)),
            userInfo: nil, repeats: true)
    }

    @objc private func poll(_ timer: Timer) {
        guard let app = app, !app.quitting else { timer.invalidate(); return }
        let offlineDictation = app.page == nil &&
            ProcessInfo.processInfo.environment["PI_POCKET_DICTATION_ANYWHERE_PCM"]?.hasPrefix("/") == true
        let loopback = app.page.map { !$0.local && $0.address.scheme == "http" &&
            $0.address.host == "127.0.0.1" && $0.address.path == "/pocket" } ?? false
        guard offlineDictation || loopback, let item = app.statusItem, item.menu != nil, let button = item.button else { return }

        // Build real NSMenuItems with the status menu builder, without touching a live menu.
        let menu = NSMenu()
        menu.autoenablesItems = false
        app.fillMenu(menu, key: "tray")
        var model: [String: Any] = [
            "badge": button.title,
            "hidden": app.window?.isVisible == false,
            "tray": describe(menu),
            "dock": app.applicationDockMenu(NSApp).map(describe) ?? [],
        ]
        if offlineDictation {
            let dictation = app.snapshot["dictation"] as? [String: Any]
            model["permissions"] = dictation?["permissions"]
            model["microphoneOn"] = app.dictation.recordingAnywhere
            model["pastePermission"] = AXIsProcessTrusted()
        }
        if let screen = NSScreen.screens.first, let window = button.window {
            let bounds = window.convertToScreen(button.convert(button.bounds, to: nil))
            model["anchor"] = ["x": Double(bounds.midX), "y": Double(screen.frame.maxY - bounds.midY)]
        }
        if let data = try? JSONSerialization.data(withJSONObject: model, options: [.prettyPrinted, .sortedKeys]), data != lastReport {
            if (try? data.write(to: evidence, options: .atomic)) != nil { lastReport = data }
        }

        guard let value = try? String(contentsOf: request, encoding: .utf8),
            (try? FileManager.default.removeItem(at: request)) != nil else { return }
        let editorCommand = "activate-editor:"
        if offlineDictation && value.hasPrefix(editorCommand) {
            let pid = Int32(value.dropFirst(editorCommand.count))
            if NSApp.isActive, let pid = pid, let target = NSRunningApplication(processIdentifier: pid),
                target.executableURL?.lastPathComponent == "desktop-input" {
                if #available(macOS 14.0, *) {
                    NSApp.yieldActivation(to: target)
                    _ = target.activate()
                } else {
                    _ = target.activate(options: [.activateIgnoringOtherApps])
                }
            }
            return
        }
        guard let action = Action(rawValue: value), let (owner, index) = find(action, in: menu) else { return }
        owner.performActionForItem(at: index)
    }

    private func describe(_ menu: NSMenu) -> [[String: Any]] {
        menu.items.filter { !$0.isSeparatorItem }.map { item in
            var row: [String: Any] = ["title": item.title, "enabled": item.isEnabled]
            if let id = (item.representedObject as? [String: Any])?["id"] as? String { row["action"] = id }
            if let submenu = item.submenu { row["items"] = describe(submenu) }
            return row
        }
    }

    private func find(_ action: Action, in menu: NSMenu) -> (NSMenu, Int)? {
        for (index, item) in menu.items.enumerated() where item.isEnabled {
            if let submenu = item.submenu, let found = find(action, in: submenu) { return found }
            guard let entry = item.representedObject as? [String: Any], entry["id"] as? String == action.id else { continue }
            let data = entry["data"] as? [String: Any]
            switch action {
            case .firstPin where data?["id"] as? String == "4": return (menu, index)
            case .secondPin where data?["id"] as? String == "17": return (menu, index)
            case .newSession: return (menu, index)
            case .settings where data == nil: return (menu, index)
            case .dictate, .cancelDictation, .copyDictation: return (menu, index)
            default: continue
            }
        }
        return nil
    }
}
