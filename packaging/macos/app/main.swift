// Pi Pocket.app: the macOS desktop app. A WKWebView window and a menu bar item around a `pi-pocket --desktop` launcher.
//
// The owner token goes only in a header of a request to this Mac: never on a command line, in a title, or in the log.
// A newer pi-pocket package replaces nothing here, so this app uses only --desktop, launcher-running.json,
// /api/pocket/info, /api/sign-in-link, and /api/restart.
import Cocoa
import CoreFoundation
import Darwin
import WebKit

let appVersion = "0.0.0-dev"  // build.sh puts the package's version here.
let openNotice = Notification.Name("io.github.tannermidd.pi-pocket.app.open")
let newSessionNotice = Notification.Name("io.github.tannermidd.pi-pocket.app.new-session")
let quitNotice = Notification.Name("io.github.tannermidd.pi-pocket.app.quit")
let home = FileManager.default.homeDirectoryForCurrentUser
let appFolder = home.appendingPathComponent("Library/Application Support/Pi Pocket")
let logFolder: URL = {
    #if DESKTOP_STATUS_SMOKE
    let environment = ProcessInfo.processInfo.environment
    if environment["PI_POCKET_DIAGNOSTICS_SMOKE"] == "1",
        let state = environment["PI_POCKET_DESKTOP_STATE"], state.hasPrefix("/") {
        return URL(fileURLWithPath: state, isDirectory: true)
    }
    #endif
    return home.appendingPathComponent("Library/Logs/Pi Pocket")
}()
let logFile = logFolder.appendingPathComponent("launcher.log")

/// Same order as compareVersions in place-app.mjs.
func compareVersions(_ a: String, _ b: String) -> Int {
    func parse(_ text: String) -> (core: [Int], pre: [String]) {
        let plain = String(text.split(separator: "+", maxSplits: 1, omittingEmptySubsequences: false)[0])
        let parts = plain.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
        let core = parts[0].split(separator: ".", omittingEmptySubsequences: false).map { Int($0) ?? 0 }
        let pre = parts.count > 1 ? parts[1].split(separator: ".", omittingEmptySubsequences: false).map(String.init) : []

        return (core, pre)
    }

    func digits(_ text: String) -> Bool {
        return !text.isEmpty && text.allSatisfy { $0 >= "0" && $0 <= "9" }
    }

    let left = parse(a)
    let right = parse(b)

    for index in 0..<3 {
        let x = index < left.core.count ? left.core[index] : 0
        let y = index < right.core.count ? right.core[index] : 0

        if x != y {
            return x < y ? -1 : 1
        }
    }

    if left.pre.isEmpty || right.pre.isEmpty {
        return left.pre.isEmpty == right.pre.isEmpty ? 0 : (left.pre.isEmpty ? 1 : -1)
    }

    for index in 0..<max(left.pre.count, right.pre.count) {
        if index >= left.pre.count || index >= right.pre.count {
            return index >= left.pre.count ? -1 : 1
        }

        let x = left.pre[index]
        let y = right.pre[index]
        let order: Int

        if digits(x), digits(y), let m = Int(x), let n = Int(y) {
            order = m < n ? -1 : m > n ? 1 : 0
        } else {
            order = x < y ? -1 : x > y ? 1 : 0
        }

        if order != 0 {
            return order
        }
    }

    return 0
}

/// An older package than this app is one the install did not replace: an older launcher refuses --desktop.
func packageProblem() -> (title: String, advice: String, log: String)? {
    let folder = appFolder.appendingPathComponent("app/lib/node_modules/pi-pocket")
    let again = "Install Pi Pocket \(appVersion) again: open its .pkg file. Your sessions and settings stay."

    guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("bin/pi-pocket.js").path),
        let data = try? Data(contentsOf: folder.appendingPathComponent("package.json")),
        let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let version = manifest["version"] as? String
    else {
        return ("Pi Pocket is not fully installed: \(folder.path) holds no pi-pocket package.", again,
            "Pi Pocket is not fully installed.")
    }

    // A desktop-only update leaves the full install's runtime version floor in place.
    let marker = appFolder.appendingPathComponent("runtime-floor.txt")
    let minimum = (try? String(contentsOf: marker, encoding: .utf8))?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? appVersion
    if minimum != "0.0.0-dev" && compareVersions(version, minimum) < 0 {
        return (
            "The pi-pocket package of Pi Pocket is version \(version), older than this app (\(minimum)).",
            "The install did not finish putting the package in place, so Pi Pocket cannot start. \(again)",
            "The installed pi-pocket package is older than this app."
        )
    }

    return nil
}

func ownerToken(_ folder: URL) throws -> String {
    let data = try Data(contentsOf: folder.appendingPathComponent("config.json"))

    guard let config = try JSONSerialization.jsonObject(with: data) as? [String: Any],
        let token = config["ownerToken"] as? String
    else {
        throw NSError(domain: "PiPocket", code: 1, userInfo: [NSLocalizedDescriptionKey: "config.json has no owner token"])
    }

    return token
}

// A verified token request must never follow a redirect, even to the original origin.
final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

func request(_ method: String, _ url: URL, token: String?) throws -> Data {
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)

    request.httpMethod = method
    request.httpShouldHandleCookies = false

    if let token = token {
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }

    if method != "GET" {
        request.setValue("1", forHTTPHeaderField: "X-Pocket")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
    }

    let configuration = URLSessionConfiguration.ephemeral

    configuration.connectionProxyDictionary = [:]
    let session = URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
    let done = DispatchSemaphore(value: 0)
    var result: Result<Data, Error> = .failure(URLError(.timedOut))

    session.dataTask(with: request) { data, response, error in
        if let error = error {
            result = .failure(error)
        } else if let response = response as? HTTPURLResponse, !(200..<300).contains(response.statusCode) {
            result = .failure(URLError(.badServerResponse, userInfo: [NSLocalizedDescriptionKey: "HTTP \(response.statusCode)"]))
        } else {
            result = .success(data ?? Data())
        }

        done.signal()
    }.resume()
    defer { session.invalidateAndCancel() }
    guard done.wait(timeout: .now() + 15) == .success else { throw URLError(.timedOut) }
    let data = try result.get()
    guard data.count <= 16 * 1024 else { throw URLError(.dataLengthExceedsMaximum) }
    return data
}

private let logQueue = DispatchQueue(label: "Pi Pocket launcher log", qos: .utility)
private let logSlots = DispatchSemaphore(value: 128)
private let logLimit = 2 * 1024 * 1024

// One writer, off the main thread. Only fixed messages and typed values reach this sink.
func log(_ line: String) {
    guard line.utf8.count <= 2048, logSlots.wait(timeout: .now()) == .success else { return }
    logQueue.async {
        defer { logSlots.signal() }
        let files = FileManager.default
        let bytes = Data("\(line)\n".utf8)
        do {
            try files.createDirectory(at: logFolder, withIntermediateDirectories: true)
            let size = (try? files.attributesOfItem(atPath: logFile.path)[.size] as? Int) ?? 0
            if size > logLimit {
                try files.removeItem(at: logFile)
            } else if size + bytes.count > logLimit {
                let old = logFolder.appendingPathComponent("launcher.old.log")
                guard rename(logFile.path, old.path) == 0 else { return }
            }
            let descriptor = open(logFile.path, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0o600)
            guard descriptor >= 0 else { return }
            let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
            try handle.write(contentsOf: bytes)
        } catch { /* A log failure must not affect the app. */ }
    }
}

private func launcherStatus(_ line: String, _ wanted: LocalLaunchSettings) -> String? {
    // Classify known launcher messages without retaining their paths, arguments or errors.
    if line.hasPrefix("✓ Pi Pocket is ready at ") { return "ready" }
    if line == "↻ Restarting the server…" { return "restarting" }
    if line == "✓ Server restarted. Running work continues." { return "restarted" }
    if line.hasPrefix("The server stopped (") { return "retrying" }
    if line.hasPrefix("Going back to the version before the update failed:") { return "rollback-failed" }
    if line.contains("so Pi Pocket went back to ") { return "rollback" }
    if line == "Pi Pocket could not start (see above)." || line.hasPrefix("Could not run the server:") { return "startup-failed" }
    if line.contains("EADDRINUSE") || line.contains("Port \(wanted.port) is already in use") { return "port-in-use" }
    if wanted.access == "tailscale", line.hasPrefix("Tailscale is not connected on this machine.") { return "tailscale-disconnected" }
    if wanted.access == "cloudflare", line.hasPrefix("cloudflared is not installed.") { return "cloudflared-missing" }
    return nil
}

private func readLauncher(_ stream: FileHandle, _ wanted: LocalLaunchSettings, _ startup: LocalStartup, report: @escaping (String) -> Void) {
    DispatchQueue.global(qos: .utility).async {
        defer {
            try? stream.close()
            startup.finished.leave()
        }
        var line = [UInt8]()
        var buffer = [UInt8](repeating: 0, count: 4096)
        var lastReport: TimeInterval = -.infinity
        func consume() {
            let text = String(decoding: line, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            line.removeAll(keepingCapacity: true)
            guard let status = launcherStatus(text, wanted) else { return }
            startup.record(status)
            log("Server: \(status).")
            // Bound the hand-off to the window thread, even if a child floods the pipe.
            let now = ProcessInfo.processInfo.systemUptime
            if ["restarting", "restarted", "retrying", "rollback", "rollback-failed"].contains(status),
                now - lastReport >= 0.25 {
                lastReport = now
                report(status)
            }
        }
        while true {
            let count = buffer.withUnsafeMutableBytes { Darwin.read(stream.fileDescriptor, $0.baseAddress, $0.count) }
            if count < 0 && errno == EINTR { continue }
            if count <= 0 { break }
            for byte in buffer.prefix(count) {
                if byte == 10 { consume() }
                else if line.count < 512 { line.append(byte) }
            }
        }
        if !line.isEmpty { consume() }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
    WKScriptMessageHandler
{
    var window: NSWindow?
    var webView: WKWebView?
    // Windows that pages opened (an artifact's "Open tab"), each kept until it closes, with its close observer.
    var popups: [NSWindow: NSObjectProtocol] = [:]
    var statusItem: NSStatusItem?
    var launcher: Process?
    var stoppingLauncher: Process?
    var localLaunch = 0
    var launcherSettings: LocalLaunchSettings?
    var launcherStartup: LocalStartup?
    var lifeline: Pipe?
    var controller: ShellController?
    var uiHeartbeat: Timer?
    var heartbeatPauses = Set<String>()
    var heartbeatObservers: [(NotificationCenter, NSObjectProtocol)] = []
    lazy var dictation = DictationHost(self)
    var snapshot: [String: Any] = [:]
    var settings: ShellSettings?
    weak var settingsPage: WKWebView?
    var settingsReturnItem: WKBackForwardListItem?
    var page: ShellPage?
    var pagePreview: Bool { page?.downloadVerified == false }
    private lazy var previewIdentityScript = try? String(contentsOf:
        assets.appendingPathComponent("controller/connection/preview-identity.js"), encoding: .utf8)
    var recoveries: [ObjectIdentifier: PageRecovery] = [:]
    weak var lastPageWindow: NSWindow?
    var pageStatus: String?
    var pageCommitted = false
    private var shellStarted = false
    private var initialNewSession = CommandLine.arguments.dropFirst().contains(where: BridgeProtocol.isNewLink)
    let localStore = WKWebsiteDataStore.nonPersistent()
    let localQueue = DispatchQueue(label: "Pi Pocket local launcher")
    var local: LocalServer?
    var windowPrefs = WindowPreferences()
    var windowHotkey: WindowHotkey?
    var windowEffect: String?
    var readingWindowLogin = false
    lazy var windowDownloads = WindowDownloads(activeGeneration: { [weak self] in self?.page?.generation }) { [weak self] in
        self?.sessionBridge.notices.local("Download complete.")
    }
    let windowKey = UUID().uuidString
    let loginLaunch = CommandLine.arguments.contains("--login") && !CommandLine.arguments.contains("--hidden")
    var openWhenReady = !CommandLine.arguments.contains("--hidden") && !CommandLine.arguments.contains("--login")
    var quitting = false
    var unattendedQuit = false
    var confirmingRunnerQuit = false
    var checkedSignIn = false
    var termSource: DispatchSourceSignal?
    lazy var sessionBridge = BridgeMac(showMain: { [weak self] in self?.openWindow() }, badge: { [weak self] count in
        self?.setBadge(count)
        if let self = self, let generation = self.page?.generation {
            self.report("badge", ["generation": generation, "count": count])
        }
    }, action: { [weak self] action in self?.bridgeAction(action) }, reportPins: { [weak self] feed, pins in
        self?.reportPins(feed: feed, pins: pins)
    }, reportNotices: { [weak self] key, value in self?.report("notifications", [key: value]) },
        dictation: { [weak self] view, data in self?.dictation.receive(view, data) })

    func applicationWillFinishLaunching(_ notification: Notification) {
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "")
            // LaunchServices can list one that just quit for a moment: only a live process counts.
            .filter { $0.processIdentifier != getpid() && !$0.isTerminated && kill($0.processIdentifier, 0) == 0 }
        let center = DistributedNotificationCenter.default()

        if CommandLine.arguments.contains("--quit") {
            center.postNotificationName(quitNotice, object: nil, userInfo: nil, deliverImmediately: true)
            exit(0)
        }

        if let other = others.first {
            if initialNewSession || openWhenReady {
                center.postNotificationName(initialNewSession ? newSessionNotice : openNotice, object: nil, userInfo: nil, deliverImmediately: true)
                other.activate(options: [])
            }

            exit(0)
        }

        center.addObserver(forName: openNotice, object: nil, queue: .main) { [weak self] _ in self?.openWindow() }
        center.addObserver(forName: newSessionNotice, object: nil, queue: .main) { [weak self] _ in self?.requestNewSession() }
        center.addObserver(forName: quitNotice, object: nil, queue: .main) { [weak self] _ in self?.requestUnattendedQuit() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if takeStagedDesktopUpdate(hidden: !openWhenReady) {
            NSApp.terminate(nil)
            return
        }

        NSApp.setActivationPolicy(openWhenReady ? .regular : .accessory)
        NSApp.mainMenu = mainMenu()
        if windowCloseTraceEnabled {
            // Trace delivery to the app without changing the event.
            _ = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                if event.keyCode == 13 {
                    let flags = String(event.modifierFlags.rawValue, radix: 16)
                    traceWindowClose("local W key: flags=0x\(flags), closeShortcut=\(isWindowCloseShortcut(event))", target: event.window)
                }
                return event
            }
        }
        makeStatusItem()
        #if DESKTOP_STATUS_SMOKE
        StatusMenuFixture.start(for: self)
        #endif
        _ = sessionBridge.notices
        startWindowActions()
        signal(SIGTERM, SIG_IGN)
        let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)

        term.setEventHandler { [weak self] in self?.requestUnattendedQuit() }
        term.resume()
        termSource = term

        if openWhenReady {
            NSApp.activate(ignoringOtherApps: true)
        }

        startShell()
        shellStarted = true
        if initialNewSession { newSession() }
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if urls.contains(where: { BridgeProtocol.isNewLink($0.absoluteString) }) { requestNewSession() }
    }

    private func requestNewSession() {
        if shellStarted { newSession() }
        else { initialNewSession = true }
    }

    func applicationDidHide(_ notification: Notification) { updateSessionVisibility(false) }
    func applicationDidUnhide(_ notification: Notification) { updateSessionVisibility() }

    private func updateSessionVisibility(_ shown: Bool? = nil) {
        visibilityChanged(visible: shown)
        for extra in popups.keys {
            if let view = (extra as? PocketNativeWindow)?.chrome?.webView { sessionBridge.visibility(view, shown: shown) }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openWindow()

        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return false
    }

    func startLauncher(_ settings: LocalLaunchSettings) throws {
        let script = appFolder.appendingPathComponent("pi-pocket")

        guard FileManager.default.isExecutableFile(atPath: script.path) else {
            throw NSError(domain: "PiPocket", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "Pi Pocket is not fully installed in \(appFolder.path). Install it again.",
            ])
        }

        let output = Pipe()

        // The user's login shell, as Terminal starts it, for the PATH of ~/.zprofile. Only shells that take sh's -c.
        var shell = "/bin/zsh"

        if let entry = getpwuid(getuid()), let path = entry.pointee.pw_shell {
            let own = String(cString: path)

            if ["zsh", "bash", "sh", "ksh", "dash"].contains((own as NSString).lastPathComponent),
                FileManager.default.isExecutableFile(atPath: own)
            {
                shell = own
            }
        }

        let process = Process()
        let input = Pipe()

        process.executableURL = URL(fileURLWithPath: shell)
        // The shell supplies the PATH, but never interprets the values from Desktop Settings.
        process.arguments = ["-l", "-c", "exec \"$0\" --desktop \"$@\"", script.path,
            "--data", settings.data, "--cwd", settings.folder, "--port", String(settings.port), "--access", settings.access]
        process.currentDirectoryURL = home
        process.standardInput = input
        process.standardOutput = output
        process.standardError = output
        var environment = ProcessInfo.processInfo.environment

        environment["NO_COLOR"] = "1"
        process.environment = environment
        localLaunch += 1
        let launch = localLaunch
        process.terminationHandler = { [weak self] ended in
            self?.localQueue.async { [weak self] in self?.launcherEnded(ended, launch: launch) }
        }
        // Before it runs: one that ends at once must still count as this app's launcher.
        let startup = LocalStartup()
        stoppingLauncher = nil
        launcher = process
        launcherSettings = settings
        launcherStartup = startup
        lifeline = input

        do {
            try process.run()
        } catch {
            launcher = nil
            launcherSettings = nil
            launcherStartup = nil
            lifeline = nil

            throw error
        }

        try? output.fileHandleForWriting.close()
        readLauncher(output.fileHandleForReading, settings, startup) { [weak self] status in
            DispatchQueue.main.async { self?.report("diagnostics.server", status) }
        }
    }

    func warnLauncherExit(launch: Int, status: Int32, signal: Bool, problem: String?) {
        guard !quitting else { return }
        var data: [String: Any] = ["launch": launch, "status": status, "signal": signal]
        if let problem = problem { data["problem"] = problem }
        controller?.call("host.report", ["event": "local.launcherExit", "data": data]) { [weak self] answer in
            guard let self = self, !self.quitting, case .success(let value) = answer, value as? Bool == true else { return }
            self.sessionBridge.notices.launcherStopped(
                showLog: { [weak self] in self?.shellAction("local.log") },
                startNow: { [weak self] in self?.shellAction("home.local.startNow", data: ["launch": launch]) },
                openHome: { [weak self] in self?.openSettings("home") })
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if quitting { return .terminateLater }
        guard confirmRunnerQuit() else { return .terminateCancel }
        if quitting { return .terminateLater }
        quitting = true
        stopUiHeartbeat()
        windowHotkey?.clear()
        windowDownloads.close()
        dictation.close()
        let ownedController = controller
        ownedController?.close()
        closeSessionWindows()
        settings?.window.close()
        let loop = CFRunLoopGetMain()
        let mode = RunLoop.Mode.modalPanel.rawValue as CFString
        localQueue.async {
            do { try self.stopLocal() }
            catch {
                // Only this app's own direct child. A borrowed launcher has no Process handle here.
                self.launcher?.terminate()
            }
            ownedController?.waitForExit()
            let flushed = DispatchSemaphore(value: 0)
            logQueue.async { flushed.signal() }
            _ = flushed.wait(timeout: .now() + 1)
            // AppKit waits in modal panel mode after .terminateLater. Use that mode for the reply.
            CFRunLoopPerformBlock(loop, mode) { sender.reply(toApplicationShouldTerminate: true) }
            CFRunLoopWakeUp(loop)
        }
        return .terminateLater
    }

    @objc func openFromMenu() {
        openWindow()
    }

    // The active page window, or the last-used page for actions from the status menu.
    var frontView: WKWebView? { recoveryTarget }

    var primaryEventView: WKWebView? {
        webView ?? NSApp.orderedWindows.lazy.compactMap { ($0 as? PocketNativeWindow)?.chrome?.webView }.first
    }

    @objc func reload() {
        report("diagnostics.action", "window.reload")
        if let view = recoveryTarget { reloadPage(view) }
        else { openWindow() }
    }

    private func zoomPage(_ change: (CGFloat) -> CGFloat) {
        guard let view = frontView else { return }
        view.pageZoom = change(view.pageZoom)
        // The native buttons keep their size in points, so their reservation in CSS pixels changes.
        (view.window as? PocketNativeWindow)?.chrome?.needsLayout = true
    }

    @objc func actualSize() {
        zoomPage { _ in 1 }
    }

    @objc func zoomIn() {
        zoomPage { min(3, $0 + 0.1) }
    }

    @objc func zoomOut() {
        zoomPage { max(0.5, $0 - 0.1) }
    }

    func openWindow() {
        report("diagnostics.action", "window.open")
        openWhenReady = true
        guard let page = page else { openSettings("home"); return }
        NSApp.setActivationPolicy(.regular)
        NSApp.unhide(nil)
        NSApp.activate(ignoringOtherApps: true)
        if let window = window {
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.makeKeyAndOrderFront(nil)
            visibilityChanged()
            return
        }
        let view = makeSessionView(pageConfig(page))
        let made = placeWebView(view, main: true)
        window = made
        webView = view
        watchPage(view, in: made, page: page)
        made.makeKeyAndOrderFront(nil)
        if page.local, let server = local { signIn(server, in: view) }
        else { view.load(URLRequest(url: page.address)) }
    }

    func signIn(_ server: LocalServer, in view: WKWebView) {
        guard let token = recovery(for: view)?.epoch else { return }
        DispatchQueue.global().async {
            var target = server.address
            if let answer = try? verifiedOwnerRequest(server, "api/sign-in-link"),
                let link = (try? JSONSerialization.jsonObject(with: answer)) as? [String: Any], let path = link["path"] as? String,
                path.range(of: #"^/login\?once=[A-Za-z0-9_-]{16,128}$"#, options: .regularExpression) != nil,
                let url = URL(string: path, relativeTo: server.address) {
                target = url.absoluteURL
            } else { log("No one-time sign-in link.") }
            let address = target
            DispatchQueue.main.async { [weak self, weak view] in
                if let view = view, self?.recovery(for: view)?.epoch == token { view.load(URLRequest(url: address)) }
            }
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        let hide = closeToTray && sender == window
        traceWindowClose("windowShouldClose allowed=\(!hide)", target: sender)
        if hide {
            sender.orderOut(nil)
            visibilityChanged(visible: false)
            if settings == nil, popups.isEmpty { NSApp.setActivationPolicy(.accessory) }
            return false
        }
        return true
    }

    func windowWillClose(_ notification: Notification) {
        guard let closing = notification.object as? PocketNativeWindow else { return }
        traceWindowClose("windowWillClose", target: closing)
        closing.stopWatchingCloseDuringFullScreenExit()
        releasePage(closing.chrome?.webView)
        if lastPageWindow === closing { lastPageWindow = nil }
        if closing === window {
            visibilityChanged(visible: false)
            closing.saveFrame(usingName: "Pi Pocket")
            webView = nil
            window = nil
            if popups.isEmpty && settings?.window.isVisible != true { NSApp.terminate(nil) }
        }
        reportSelectedPage()
    }

    func windowDidMiniaturize(_ notification: Notification) { windowVisibility(notification, shown: false) }
    func windowDidDeminiaturize(_ notification: Notification) { windowVisibility(notification) }
    func windowDidBecomeKey(_ notification: Notification) {
        report("focus", true)
        if let focused = notification.object as? PocketNativeWindow, let view = focused.chrome?.webView, recovery(for: view) != nil {
            lastPageWindow = focused
            sessionBridge.focus(view)
            reportSelectedPage()
        }
        windowVisibility(notification)
    }
    func windowDidResignKey(_ notification: Notification) { report("focus", false) }

    private func windowVisibility(_ notification: Notification, shown: Bool? = nil) {
        if let changed = notification.object as? NSWindow {
            if changed == window { visibilityChanged(visible: shown) }
            else if let view = (changed as? PocketNativeWindow)?.chrome?.webView { sessionBridge.visibility(view, shown: shown) }
        }
    }

    func visibilityChanged(visible: Bool? = nil) {
        let shown = visible ?? (window?.isVisible == true && window?.isMiniaturized == false)

        report("visibility", shown)
        if let view = webView { sessionBridge.visibility(view, shown: shown) }
    }

    func sameOrigin(_ url: URL?) -> Bool {
        guard let address = page?.address, let origin = pageOrigin(url) else { return false }
        return origin == pageOrigin(address)
    }

    func inApp(_ url: URL?, from: URL?) -> Bool {
        guard let origin = pageOrigin(url), !(from?.scheme == "https" && url?.scheme != "https") else { return false }
        return sameOrigin(url) || (page?.allowed.contains(origin) == true && (page?.address.scheme != "https" || url?.scheme == "https"))
    }

    private func isSessionLink(_ url: URL, on page: ShellPage) -> Bool {
        guard page.bridge, sameOrigin(url), let path = URLComponents(url: url, resolvingAgainstBaseURL: true)?.percentEncodedPath else { return false }
        let base = BridgeProtocol.basePath(page.address)
        return path.hasPrefix(base + "/s/") && BridgeProtocol.target(String(path.dropFirst(base.count)))
    }

    private func openExternalLink(_ url: URL) {
        if pageOrigin(url) != nil || url.scheme == "mailto" { NSWorkspace.shared.open(url) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let recovery = recovery(for: webView) else { decisionHandler(.cancel); return }
        let url = action.request.url
        if action.targetFrame?.isMainFrame != false, let chrome = (webView.window as? PocketNativeWindow)?.chrome {
            // Capture the first request while WebKit still knows the initiating document.
            chrome.firstDownload = downloadLink(action, recovery: recovery)
        }
        // WebKit does not always request a new view for a modified click. Handle the
        // main-frame case here and leave ordinary links and download actions alone.
        if let url = url, let page = page, action.navigationType == .linkActivated,
            action.sourceFrame.isMainFrame, action.targetFrame?.isMainFrame == true, !action.shouldPerformDownload,
            !action.modifierFlags.intersection([.command, .shift]).isEmpty,
            inApp(url, from: webView.url), isSessionLink(url, on: page) {
            decisionHandler(.cancel)
            popup(pageConfig(page), page: page).load(action.request)
            return
        }
        // A file the active Pi Pocket page made can use the Save dialog without navigating to its blob URL.
        if action.shouldPerformDownload, page?.bridge == true, sameOrigin(webView.url),
            isMainServerFrame(action.sourceFrame), let scheme = url?.scheme, scheme == "blob" || scheme == "data" {
            decisionHandler(.download)
            return
        }
        if action.targetFrame?.isMainFrame != false && !inApp(url, from: webView.url) {
            if !pagePreview, action.navigationType == .linkActivated, let url = url { openExternalLink(url) }
            else { blockedPage(webView, recovery) }
            decisionHandler(.cancel)
            return
        }
        if action.targetFrame?.isMainFrame == true, !action.shouldPerformDownload {
            recovery.target.allow(safeRecoveryAddress(url, recovery) ?? recovery.entry)
        }
        decisionHandler(action.shouldPerformDownload ? .download : .allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard let recovery = recovery(for: webView) else { decisionHandler(.cancel); return }
        if response.isForMainFrame, !inApp(response.response.url, from: webView.url) {
            blockedPage(webView, recovery)
            decisionHandler(.cancel)
            return
        }
        let http = response.response as? HTTPURLResponse
        if response.isForMainFrame { recovery.serverError = (http?.statusCode ?? 200) >= 500 }
        let disposition = http?.value(forHTTPHeaderField: "Content-Disposition") ?? ""

        decisionHandler(!response.canShowMIMEType || disposition.lowercased().hasPrefix("attachment") ? .download : .allow)
    }

    @objc func openPreviewInBrowser() {
        // Use the confirmed entry, not a provider URL that can contain a temporary sign-in code.
        if pagePreview, let address = page?.address { NSWorkspace.shared.open(address) }
    }

    private func isPreviewDocument(_ view: WKWebView, _ token: Int) -> Bool {
        guard view === webView, pagePreview, let recovery = recovery(for: view),
            recovery.epoch == token, recovery.loaded, !recovery.blocked, !view.isLoading,
            let committed = recovery.committedOrigin else { return false }
        return committed == pageOrigin(page?.address) && sameOrigin(view.url)
    }

    func checkPreviewIdentity(_ view: WKWebView, _ recovery: PageRecovery) {
        let token = recovery.epoch
        guard !recovery.previewChecking, recovery.answered >= recovery.nextPreviewCheck,
            isPreviewDocument(view, token), let address = page?.address, let origin = pageOrigin(address),
            let script = previewIdentityScript else { return }
        recovery.previewChecking = true
        recovery.nextPreviewCheck = recovery.answered + 5
        // No message handler for previews. Only an isolated script in the main frame can reply.
        view.callAsyncJavaScript(script + "\nreturn previewIdentity(address)",
            arguments: ["address": address.absoluteString], in: nil, in: .defaultClient
        ) { [weak self, weak view] result in
            guard let self = self, let view = view, let current = self.recovery(for: view), current.epoch == token else { return }
            current.previewChecking = false
            if self.isPreviewDocument(view, token), case .success(let value) = result,
                let bridge = value as? Int, (0...1000).contains(bridge) {
                current.previewChecking = true
                self.report("page.previewIdentity", ["generation": current.generation, "origin": origin, "bridge": bridge])
            }
        }
    }

    private func blockedPage(_ view: WKWebView, _ recovery: PageRecovery) {
        recovery.blocked = true
        presentPage(view, recovery, "failed", "This sign-in address is not allowed. Review allowed origins under Server.")
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard let recovery = recovery(for: webView) else { return }
        recovery.target.start()
        beginPageAttempt(webView, recovery)
        recovery.navigation = navigation
        recovery.committedOrigin = nil
        if recoveryTarget === webView { reportSelectedPage() }
        sessionBridge.started(webView, navigation)
        dictation.detach(webView)
        if webView === self.webView { pageCommitted = false }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard let recovery = recovery(for: webView), navigation === recovery.navigation else { return }
        (webView.window as? PocketNativeWindow)?.chrome?.reset()
        recovery.committedOrigin = pageOrigin(webView.url)
        pageHistoryChanged(webView)
        if webView === self.webView { pageCommitted = sameOrigin(webView.url) }
        if recoveryTarget === webView { reportSelectedPage() }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        pageLoadFailed(webView, navigation: navigation, error: error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        pageLoadFailed(webView, navigation: navigation, error: error)
    }

    private func pageLoadFailed(_ view: WKWebView, navigation: WKNavigation?, error: Error) {
        guard let recovery = recovery(for: view), navigation === recovery.navigation, !recovery.blocked else { return }
        sessionBridge.failed(view, navigation)
        if (error as NSError).code == NSURLErrorCancelled, inApp(view.url, from: nil) {
            // A cancelled download can leave the previous page in place.
            recovery.loaded = true
            recovery.answered = ProcessInfo.processInfo.systemUptime
        } else if (error as NSError).domain == NSURLErrorDomain,
            [NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateUntrusted,
             NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorServerCertificateNotYetValid]
                .contains((error as NSError).code) {
            // WebKit keeps strict TLS. Say why the page stopped, and keep the way out on screen.
            recordView("failed", view)
            recovery.blocked = true
            presentPage(view, recovery, "failed", "This computer does not trust this page's certificate.")
        } else {
            recordView("failed", view)
            if pagePreview {
                recovery.blocked = true
                presentPage(view, recovery, "failed", "Could not load this server. Check the address or try again.")
            } else { pageNotice("Could not load this server. Check the address or try again.", in: view) }
        }
    }

    func isMainServerFrame(_ frame: WKFrameInfo) -> Bool {
        guard frame.isMainFrame, let address = page?.address, let host = address.host, let scheme = address.scheme else { return false }
        let origin = frame.securityOrigin
        let clean = CharacterSet(charactersIn: "[]")
        let port = scheme == "https" ? 443 : 80
        return origin.protocol == scheme &&
            origin.host.trimmingCharacters(in: clean).lowercased() == host.trimmingCharacters(in: clean).lowercased() &&
            (origin.port == 0 ? port : origin.port) == (address.port ?? port)
    }

    private func downloadLink(_ action: WKNavigationAction, recovery: PageRecovery) -> WindowDownloads.Link? {
        guard let page = page, page.downloadVerified, recovery.committedOrigin == pageOrigin(page.address),
            action.navigationType == .linkActivated, isMainServerFrame(action.sourceFrame),
            let source = action.sourceFrame.request.url, sameOrigin(source),
            BridgeProtocol.page(source, basePath: BridgeProtocol.basePath(page.address)),
            let url = action.request.url else { return nil }
        return WindowDownloads.fileLink(url, base: page.address, epoch: recovery.epoch, generation: page.generation)
    }

    private func attachDownload(_ download: WKDownload, from view: WKWebView, url: URL?, mainFrame: Bool, provisional: Bool) {
        let chrome = (view.window as? PocketNativeWindow)?.chrome
        let first = chrome?.firstDownload
        chrome?.firstDownload = nil
        let epoch = recovery(for: view)?.epoch
        // A response converted to a download can have started its own provisional navigation.
        let link = mainFrame ? first.flatMap { candidate in
            candidate.url == url && (candidate.epoch == epoch || provisional && candidate.epoch + 1 == epoch) ? candidate : nil
        } : nil
        windowDownloads.attach(download, to: view.window, link: link) { [weak self, weak view] in
            guard let self = self, let view = view, let epoch = epoch else { return false }
            return self.recovery(for: view)?.epoch == epoch
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        attachDownload(download, from: webView, url: navigationAction.request.url,
            mainFrame: navigationAction.sourceFrame.isMainFrame && navigationAction.targetFrame?.isMainFrame != false, provisional: false)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        attachDownload(download, from: webView, url: navigationResponse.response.url, mainFrame: navigationResponse.isForMainFrame, provisional: true)
    }

    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        (webView.window as? PocketNativeWindow)?.chrome?.firstDownload = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let recovery = recovery(for: webView), navigation === recovery.navigation, !recovery.blocked else { return }
        if recovery.serverError {
            pageNotice("Could not load this server. Check the address or try again.", in: webView)
            return
        }
        recovery.loaded = true
        recovery.answered = ProcessInfo.processInfo.systemUptime
        sessionBridge.loaded(webView, navigation)
        if webView !== self.webView { return }
        visibilityChanged()

        if !checkedSignIn && page?.local == true && pageCommitted {
            checkedSignIn = true
            webView.callAsyncJavaScript(
                "return (await fetch('/api/me')).status", arguments: [:], in: nil, in: .page
            ) { result in
                if case .success(let status) = result {
                    log(status as? Int == 200 ? "The window is signed in." : "The window is not signed in (\(status)).")
                }
            }
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard let recovery = recovery(for: webView) else { return }
        sessionBridge.failed(webView, nil)
        dictation.detach(webView)
        if webView === self.webView { pageCommitted = false }
        recovery.epoch += 1
        recovery.navigation = nil
        recovery.committedOrigin = nil
        recovery.readySince = nil
        recovery.loaded = false
        if !recovery.exited {
            recordView("exit", webView)
            log("Page recovery (\(webView === self.webView ? "main" : "extra")): renderer exited.")
        }
        recovery.exited = true
        if recovery.status != "failed" {
            presentPage(webView, recovery, "hung", "The page is not responding. Reload it or open Desktop Settings.")
        }
    }

    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard let opener = recovery(for: webView), let page = page, let url = action.request.url else { return nil }
        if pagePreview {
            // A link with a target and a script's window.open() both need a window that a preview
            // does not open. WebKit gives a script popup as .other, and blocks one without a click
            // before it gets here (javaScriptCanOpenWindowsAutomatically is off), so each request
            // that arrives shows the way out.
            if !opener.blocked {
                opener.blocked = true // Keep the way out on screen until the next navigation.
                presentPage(webView, opener, "failed", "This sign-in page needs a separate window. Use your browser.")
            }
            return nil
        }
        if inApp(url, from: webView.url), !sameOrigin(url) || !windowPrefs.externalPages || isSessionLink(url, on: page) {
            let view = popup(configuration, page: page)
            if let recovery = recovery(for: view) {
                recovery.target = PageRecoveryTarget(safeRecoveryAddress(url, recovery) ?? page.address)
            }
            return view
        }
        openExternalLink(url)
        return nil
    }

    // A window of its own for a same-origin page: WebKit loads the page in the view it gets back, with the same session.
    func popup(_ configuration: WKWebViewConfiguration, page: ShellPage) -> WKWebView {
        let view = makeSessionView(configuration)
        let made = placeWebView(view, main: false)
        watchPage(view, in: made, page: page)
        popups[made] = NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification, object: made, queue: .main
        ) { [weak self] _ in
            // After the close: the window is not let go while it closes.
            DispatchQueue.main.async {
                if let observer = self?.popups.removeValue(forKey: made) {
                    NotificationCenter.default.removeObserver(observer)
                    if let self = self, !self.quitting, self.window == nil, self.settings?.window.isVisible != true, self.popups.isEmpty {
                        NSApp.terminate(nil)
                    }
                }
            }
        }
        made.makeKeyAndOrderFront(nil)

        return view
    }

    func webViewDidClose(_ webView: WKWebView) {
        if webView !== self.webView, recovery(for: webView) != nil { webView.window?.close() }
    }

    func webView(
        _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()

        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        panel.beginSheetModal(for: webView.window ?? window ?? NSWindow()) { answer in
            completionHandler(answer == .OK ? panel.urls : nil)
        }
    }

    func webView(
        _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()

        alert.messageText = message
        alert.runModal()
        completionHandler()
    }

    func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()

        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(
        _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))

        field.stringValue = defaultText ?? ""
        alert.messageText = prompt
        alert.accessoryView = field
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn ? field.stringValue : nil)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "pocketWindow", page?.bridge == true,
            isMainServerFrame(message.frameInfo),
            let view = message.webView, let state = recovery(for: view), state.committedOrigin != nil,
            (view === webView ? pageCommitted : (view.window.map { popups[$0] != nil } ?? false)),
            sameOrigin(view.url),
            let body = message.body as? [String: Any], let type = body["type"] as? String,
            let encoded = try? JSONSerialization.data(withJSONObject: body), encoded.count <= 16_384 else { return }
        windowMessage(message, body: body, type: type)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()

app.delegate = delegate
app.run()
