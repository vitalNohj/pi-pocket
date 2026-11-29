import ApplicationServices
import AVFoundation
import Cocoa

final class DictationAnywhere {
    private unowned let owner: AppDelegate
    private lazy var pill = DictationPill()
    private var session: Session?
    private var permissionTimer: Timer?
    private var hideTimer: Timer?
    private var previousPermission: [String: String] = [:]
    private var enabled = false

    private final class Session {
        let id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let clipboardVersion = NSPasteboard.general.changeCount
        let target = DictationTarget.capture()
        let sound: Bool
        var stopping = false
        var micOn = false
        var capture: DictationCapture?
        var data: [String: Any] { ["id": id] }
        init(sound: Bool) { self.sound = sound }
    }

    init(_ owner: AppDelegate) { self.owner = owner }

    var active: Bool { session != nil }
    var recording: Bool { session?.micOn == true }
    var enabledForKeys: Bool { enabled && AXIsProcessTrusted() && CGPreflightListenEventAccess() }
    private var prefs: [String: Any] { owner.prefs["dictation"] as? [String: Any] ?? [:] }
    private var state: [String: Any] { owner.snapshot["dictation"] as? [String: Any] ?? [:] }

    func apply(_ requested: Bool, check: @escaping () -> Void) {
        guard enabled != requested else { return }
        enabled = requested
        previousPermission.removeAll()
        check()
        permissionTimer?.invalidate()
        permissionTimer = nil
        if requested {
            permissionTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in check() }
        } else { cancel() }
    }

    func permissions(globalMonitor: Bool) {
        let key = enabledForKeys ? (globalMonitor ? "ready" : "unavailable") : "permission"
        let report = ["key": key, "microphone": microphone]
        if previousPermission != report {
            previousPermission = report
            owner.report("dictation.anywhere.permissions", report)
        }
    }

    private var microphone: String {
        if fixtureBlocked { return "blocked" }
        if fixture != nil { return "ready" }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return "ready"
        case .notDetermined: return "prompt"
        case .restricted, .denied: return "blocked"
        @unknown default: return "unknown"
        }
    }

    func ask() {
        guard enabled else { return }
        if !AXIsProcessTrusted() {
            let prompt = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(prompt)
            openSettings("Accessibility")
        } else if !CGPreflightListenEventAccess() {
            _ = CGRequestListenEventAccess()
            openSettings("ListenEvent")
        }
    }

    func openSettings(_ section: String? = nil) {
        guard enabled else { return }
        let pane = section ?? (microphone == "blocked" ? "Microphone" : !AXIsProcessTrusted() ? "Accessibility" : "ListenEvent")
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_\(pane)") {
            NSWorkspace.shared.open(url)
        }
    }

    func key(_ op: String) {
        if op == "cancel" { cancel(); return }
        guard enabled else { return }
        if let current = session {
            if op == "toggle" || op == "release" { stop(current) }
        } else if op == "toggle" || op == "hold" { start() }
    }

    private func start() {
        guard state["anywhereReady"] as? Bool == true else { note("Select a speech model and finish any other recording first."); return }
        let microphone = self.microphone
        guard microphone == "ready" || microphone == "prompt" else { note(Self.microphoneProblem); return }
        let next = Session(sound: prefs["sound"] as? Bool ?? true)
        session = next
        hideTimer?.invalidate()
        pill.transcript("")
        pill.amplitude(0)
        pill.present("Starting offline dictation…")
        if microphone == "prompt" {
            AVCaptureDevice.requestAccess(for: .audio) { [weak self, weak next] allowed in
                DispatchQueue.main.async {
                    guard let self = self, let next = next, self.session === next else { return }
                    if allowed { self.warm(next) }
                    else { self.fail(Self.microphoneProblem) }
                }
            }
        } else { warm(next) }
    }

    private func warm(_ next: Session) {
        report("start", next.data) { [weak self, weak next] answer in
            guard let self = self, let next = next, self.session === next else { return }
            if case .failure(let error) = answer { self.fail(error.localizedDescription); return }
            if next.stopping { self.stop(next, warmed: true); return }
            let capture = DictationCapture(write: { [weak self, weak next] frame in
                guard let self = self, let next = next, self.session === next else { return }
                var bytes = next.data
                bytes["pcm"] = frame.base64EncodedString()
                if next.micOn { self.pill.amplitude(Self.amplitude(frame)) }
                self.report("frame", bytes) { [weak self, weak next] answer in
                    if case .failure = answer, let self = self, let next = next, self.session === next {
                        self.fail("The offline speech engine could not accept audio.")
                    }
                }
            }, failure: { [weak self, weak next] in
                if let self = self, let next = next, self.session === next { self.fail(Self.microphoneProblem) }
            })
            next.capture = capture
            do {
                try capture.start(fixture: self.fixture) { [weak self, weak next] in
                    if let next = next { self?.stop(next) }
                }
                next.micOn = true
                self.pill.present("●  Listening — offline dictation")
                self.owner.refreshDictationStatusItem()
                Self.tone(next, start: true)
            } catch { self.fail(Self.microphoneProblem) }
        }
    }

    private static func amplitude(_ frame: Data) -> Double {
        frame.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            var peak = 0
            for i in stride(from: 0, to: bytes.count - 1, by: 2) {
                let sample = Int16(bitPattern: UInt16(bytes[i]) | UInt16(bytes[i + 1]) << 8)
                peak = max(peak, abs(Int(sample)))
            }
            return min(100, Double(peak) * 300 / 32768)
        }
    }

    private func stop(_ current: Session, warmed: Bool = false) {
        guard session === current, !current.stopping || warmed else { return }
        current.stopping = true
        guard current.capture != nil || warmed else { return }
        endMic(current, flush: true)
        pill.present("Finishing offline dictation…")
        pill.amplitude(0)
        // DictationCapture queues its final padded frame on the main thread before this report.
        DispatchQueue.main.async { [weak self, weak current] in
            guard let self = self, let current = current, self.session === current else { return }
            self.report("stop", current.data) { [weak self, weak current] answer in
                if case .failure(let error) = answer, let self = self, let current = current, self.session === current {
                    self.fail(error.localizedDescription)
                }
            }
        }
    }

    func event(_ data: [String: Any]) {
        guard let current = session, current.id == data["id"] as? String, enabled else { return }
        switch data["type"] as? String {
        case "result":
            let parts = data["parts"] as? [[String: Any]] ?? []
            pill.transcript(parts.compactMap { $0["text"] as? String }.joined(separator: " "))
        case "stop": stop(current)
        case "error": fail(data["message"] as? String ?? "Offline dictation stopped.")
        case "empty": finish(); note("No speech heard.")
        case "end":
            finish()
            guard let text = data["text"] as? String, !text.isEmpty, text.utf16.count <= 6000 else { return }
            if prefs["destination"] as? String != "copy", current.target?.insert(text) == true { return }
            note(DictationTarget.copy(text, unchangedSince: current.clipboardVersion)
                ? "Dictation copied. Paste it where you want it."
                : "Clipboard unchanged. Use Copy Last Dictation in the π menu.")
        default: break
        }
    }

    private func report(_ op: String, _ data: [String: Any], _ reply: @escaping ShellController.Reply) {
        guard let controller = owner.controller else { reply(.failure(shellError("The offline speech engine is not available."))); return }
        controller.call("host.report", ["event": "dictation.anywhere.\(op)", "data": data], reply: reply)
    }

    private func note(_ message: String) {
        pill.transcript("")
        pill.amplitude(0)
        pill.present(message)
        hideTimer?.invalidate()
        hideTimer = Timer.scheduledTimer(withTimeInterval: 2.4, repeats: false) { [weak self] _ in self?.pill.orderOut(nil) }
    }

    private static var microphoneProblem: String { "Microphone unavailable. Check System Settings → Privacy & Security → Microphone." }

    private static func tone(_ current: Session, start: Bool) {
        if current.sound { NSSound(named: NSSound.Name(start ? "Tink" : "Pop"))?.play() }
    }

    private func endMic(_ current: Session, flush: Bool) {
        current.capture?.stop(flush: flush)
        if current.micOn {
            current.micOn = false
            owner.refreshDictationStatusItem()
            Self.tone(current, start: false)
        }
    }

    private func finish() {
        if let current = session { endMic(current, flush: false) }
        session = nil
        hideTimer?.invalidate()
        pill.transcript("")
        pill.orderOut(nil)
    }

    private func fail(_ message: String) { cancel(failed: true); note(message) }

    func cancel(failed: Bool = false) {
        if let current = session {
            finish()
            owner.report(failed ? "dictation.anywhere.fail" : "dictation.anywhere.cancel", current.data)
        } else if enabled { finish() }
    }

    func close() {
        enabled = false
        permissionTimer?.invalidate()
        permissionTimer = nil
        cancel()
        hideTimer?.invalidate()
        hideTimer = nil
    }

    private var fixture: URL? {
        #if DESKTOP_STATUS_SMOKE
        let env = ProcessInfo.processInfo.environment
        if env["PI_POCKET_DESKTOP_STATE"]?.hasPrefix("/") == true,
            let path = env["PI_POCKET_DICTATION_ANYWHERE_PCM"], path.hasPrefix("/") { return URL(fileURLWithPath: path) }
        #endif
        return nil
    }

    private var fixtureBlocked: Bool {
        fixture != nil && ProcessInfo.processInfo.environment["PI_POCKET_DICTATION_ANYWHERE_MIC"] == "blocked"
    }
}
