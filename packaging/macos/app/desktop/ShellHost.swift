import Cocoa
import WebKit

struct ShellPage {
    let generation: Int
    let address: URL
    let local: Bool
    let bridge: Bool
    let downloadVerified: Bool
    let allowed: [String]

    init?(_ state: [String: Any]) {
        guard let raw = state["address"] as? String, let url = URL(string: raw), let generation = state["generation"] as? Int else { return nil }
        self.generation = generation
        address = url
        local = state["mode"] as? String == "local"
        let kind = state["kind"] as? String
        bridge = kind == "pocket"
        downloadVerified = bridge || kind == "legacy"
        allowed = state["allowedOrigins"] as? [String] ?? []
    }
}

func pageOrigin(_ url: URL?) -> String? {
    guard let url = url, let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
        let host = url.host?.lowercased(), url.user == nil, url.password == nil else { return nil }
    let name = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
    let port = url.port == (scheme == "http" ? 80 : 443) ? nil : url.port

    return "\(scheme)://\(name)\(port.map { ":\($0)" } ?? "")"
}

// Keep WebKit's own gestures and page previews for page history. Only track a gesture
// ourselves when its destination is the other native view (Settings or the session).
final class DesktopHistoryWebView: WKWebView {
    var settingsStep: ((_ forward: Bool, _ perform: Bool) -> Bool)?

    override func swipe(with event: NSEvent) {
        if event.deltaX != 0, settingsStep?(event.deltaX < 0, true) == true { return }
        super.swipe(with: event)
    }

    override func scrollWheel(with event: NSEvent) {
        let x = event.scrollingDeltaX
        let forward = x < 0
        if event.phase == .began, abs(x) > abs(event.scrollingDeltaY),
            NSEvent.isSwipeTrackingFromScrollEventsEnabled, settingsStep?(forward, false) == true {
            event.trackSwipeEvent(options: [.lockDirection, .clampGestureAmount],
                dampenAmountThresholdMin: forward ? -1 : 0, max: forward ? 0 : 1) { [weak self] amount, _, complete, _ in
                if complete, abs(amount) >= 1 { _ = self?.settingsStep?(forward, true) }
            }
            return
        }
        super.scrollWheel(with: event)
    }
}

// Owned by one view, even when several views share the same server and cookie store.
final class PageRecovery {
    let generation: Int
    let entry: URL
    let strip: NSStackView
    let label: NSTextField
    let reload: NSButton
    var timer: Timer?
    var navigation: WKNavigation?
    var target: PageRecoveryTarget
    var address: URL { target.address }
    var committedOrigin: String?
    var status = "loading"
    var attempt: Int
    var epoch = 0
    var started = 0.0
    var answered = 0.0
    var lastTick = 0.0
    var readySince: TimeInterval?
    var loaded = false
    var sawReady = false
    var checking = false
    var exited = false
    var blocked = false
    var serverError = false
    var previewChecking = false
    var nextPreviewCheck = 0.0

    init(page: ShellPage, strip: NSStackView, label: NSTextField, reload: NSButton, attempt: Int) {
        generation = page.generation
        entry = page.address
        target = PageRecoveryTarget(entry)
        self.strip = strip
        self.label = label
        self.reload = reload
        self.attempt = attempt
    }
}

extension AppDelegate {
    var prefs: [String: Any] { snapshot["preferences"] as? [String: Any] ?? [:] }
    var devTools: Bool { windowPrefs.developerTools }
    var closeToTray: Bool { windowPrefs.closeToTray }
    var activeHome: [String: Any] { snapshot["home"] as? [String: Any] ?? [:] }
    var assets: URL { Bundle.main.resourceURL!.appendingPathComponent("desktop-assets") }
    var stateFolder: URL {
        let custom = ProcessInfo.processInfo.environment["PI_POCKET_DESKTOP_STATE"]

        return custom.flatMap { $0.hasPrefix("/") ? URL(fileURLWithPath: $0, isDirectory: true) : nil }
            ?? appFolder.appendingPathComponent("desktop")
    }

    func startShell() {
        let files = FileManager.default
        let existing = ProcessInfo.processInfo.environment["PI_POCKET_DESKTOP_STATE"] == nil &&
            [logFile, appFolder.appendingPathComponent("desktop-upgrade.txt")].contains { files.fileExists(atPath: $0.path) }
        let fresh = !existing && !files.fileExists(atPath: stateFolder.appendingPathComponent("desktop.json").path)

        do {
            controller = try ShellController(folder: stateFolder, assets: assets, existing: existing,
                receive: { [weak self] in self?.controllerPacket($0) }, disconnected: { [weak self] in self?.controllerFailed() })
            startUiHeartbeat()
            dictation.installKeys()
            if openWhenReady && fresh { openSettings("home") }
            controller?.call("subscribe") { [weak self] answer in
                guard let self = self, !self.quitting else { return }
                if case .success(let state) = answer, let state = state as? [String: Any] { self.applySnapshot(state) }
                if self.openWhenReady, !fresh, (self.prefs["home"] as? [String: Any])?["mode"] as? String != "local", self.page == nil {
                    self.openSettings("home")
                }
            }
        } catch { controllerFailed() }
    }

    #if DESKTOP_STATUS_SMOKE
    var diagnosticFixture: Bool {
        let environment = ProcessInfo.processInfo.environment
        return environment["PI_POCKET_DIAGNOSTICS_SMOKE"] == "1" && environment["PI_POCKET_DESKTOP_STATE"] != nil
    }
    #endif

    private func startUiHeartbeat() {
        let workspace = NSWorkspace.shared.notificationCenter
        let distributed = DistributedNotificationCenter.default()
        func watch(_ center: NotificationCenter, _ notice: Notification.Name, _ reason: String, _ pause: Bool) {
            let token = center.addObserver(forName: notice, object: nil, queue: .main) { [weak self] _ in
                guard let self = self else { return }
                if pause { self.heartbeatPauses.insert(reason) }
                else { self.heartbeatPauses.remove(reason) }
                if pause { self.dictation.cancelAnywhere() }
                self.report("diagnostics.beat", false)
            }
            heartbeatObservers.append((center, token))
        }
        watch(workspace, NSWorkspace.willSleepNotification, "power", true)
        watch(workspace, NSWorkspace.didWakeNotification, "power", false)
        watch(workspace, NSWorkspace.screensDidSleepNotification, "display", true)
        watch(workspace, NSWorkspace.screensDidWakeNotification, "display", false)
        watch(workspace, NSWorkspace.sessionDidResignActiveNotification, "session", true)
        watch(workspace, NSWorkspace.sessionDidBecomeActiveNotification, "session", false)
        // Screen lock is separate from fast user switching and sleeping displays.
        watch(distributed, Notification.Name("com.apple.screenIsLocked"), "lock", true)
        watch(distributed, Notification.Name("com.apple.screenIsUnlocked"), "lock", false)
        report("diagnostics.action", "ui.start")
        report("diagnostics.beat", true)
        let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
            guard let self = self, self.heartbeatPauses.isEmpty else { return }
            #if DESKTOP_STATUS_SMOKE
            if self.diagnosticFixture, FileManager.default.fileExists(atPath: self.stateFolder.appendingPathComponent("pause-heartbeat").path) { return }
            #endif
            self.report("diagnostics.beat", true)
        }
        RunLoop.main.add(timer, forMode: .common)
        uiHeartbeat = timer
    }

    func stopUiHeartbeat() {
        uiHeartbeat?.invalidate()
        uiHeartbeat = nil
        for (center, token) in heartbeatObservers { center.removeObserver(token) }
        heartbeatObservers.removeAll()
    }

    func recordView(_ kind: String, _ view: WKWebView) {
        report("diagnostics.view", [kind, view === webView ? "main" : "extra"])
    }

    func controllerFailed() {
        guard !quitting else { return }
        stopUiHeartbeat()
        dictation.close()
        log("Desktop controller stopped.")
        if openWhenReady { openSettings("home") }
    }

    func controllerPacket(_ packet: [String: Any]) {
        if quitting { return }
        if packet["type"] as? String == "state", let next = packet["state"] as? [String: Any] { applySnapshot(next) }
        if packet["type"] as? String == "host", let id = packet["id"] as? Int, let action = packet["action"] as? String {
            handleOperation(action, packet["data"] as? [String: Any] ?? [:]) { [weak self] answer in
                switch answer {
                case .success(let result): self?.controller?.call("host.result", ["id": id, "ok": true, "value": result])
                case .failure(let error): self?.controller?.call("host.result", ["id": id, "ok": false,
                    "error": ["code": "native", "message": error.localizedDescription]])
                }
            }
        }
    }

    func applySnapshot(_ next: [String: Any]) {
        if (next["revision"] as? Int ?? -1) < (snapshot["revision"] as? Int ?? -1) { return }
        let first = snapshot.isEmpty
        let oldPalette = savedWindowPalette
        snapshot = next
        dictation.applyPreferences()
        if oldPalette != savedWindowPalette { applyStatusTheme() }
        let notices = prefs["notifications"] as? [String: Any] ?? [:]
        sessionBridge.notices.configure(enabled: notices["enabled"] as? Bool ?? true,
            sound: notices["sound"] as? Bool ?? true, mode: notices["approve"] as? String ?? "full",
            limit: notices["commandLimit"] as? Int ?? 120)
        applySavedWindowPreferences(first: first)
        settings?.send(["v": 1, "type": "state", "state": next])
        let active = activeHome["active"] as? [String: Any] ?? [:]
        let nextPage = ShellPage(active)
        let status = active["status"] as? String
        let previousStatus = pageStatus
        pageStatus = status

        if page?.generation != nextPage?.generation {
            let wasOpen = openWhenReady || settings?.window.isVisible == true

            closeSessionWindows(keepUnboundNewSession: page == nil && nextPage != nil)
            page = nextPage
            checkedSignIn = false
            pageCommitted = false
            setBadge(0)
            if wasOpen, page != nil { backToPage() }
            else if wasOpen { openSettings("home") }
        } else if previousStatus != status {
            let windows = [window].compactMap { $0 } + Array(popups.keys)
            for each in windows {
                guard let view = (each as? PocketNativeWindow)?.chrome?.webView, let recovery = recovery(for: view) else { continue }
                if status == "reconnecting", recovery.status == "ready" || recovery.status == "loading" {
                    pageNotice("Connection lost. Pi Pocket will retry. Open Desktop Settings to retry now.", in: view)
                } else if previousStatus == "reconnecting", status == "connected", !recovery.blocked {
                    if recovery.status == "ready" { showPageReady(view, recovery) }
                    else { reloadPage(view) }
                }
            }
        }
        if openWhenReady, page == nil, (activeHome["local"] as? [String: Any])?["status"] as? String == "error" { openSettings("home") }
    }

    func closeSessionWindows(keepUnboundNewSession: Bool = false) {
        clearSettingsHistory()
        sessionBridge.reset(keepUnboundNewSession: keepUnboundNewSession)
        for extra in Array(popups.keys) {
            if let observer = popups.removeValue(forKey: extra) { NotificationCenter.default.removeObserver(observer) }
            releasePage((extra as? PocketNativeWindow)?.chrome?.webView)
            extra.delegate = nil
            extra.close()
        }
        releasePage(webView)
        window?.delegate = nil
        window?.close()
        window = nil
        webView = nil
        lastPageWindow = nil
        applyWindowOptions()
    }

    func releasePage(_ view: WKWebView?) {
        guard let view = view else { return }
        if view === settingsPage { clearSettingsHistory() }
        recoveries.removeValue(forKey: ObjectIdentifier(view))?.timer?.invalidate()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.stopLoading()
        dictation.detach(view)
        sessionBridge.remove(view)
        let messages = view.configuration.userContentController
        // A WebKit-created pop-up can share the opener's content controller.
        let others = [window].compactMap { $0 } + Array(popups.keys)
        if others.contains(where: { candidate in
            guard let other = (candidate as? PocketNativeWindow)?.chrome?.webView else { return false }
            return other !== view && recoveries[ObjectIdentifier(other)] != nil && other.configuration.userContentController === messages
        }) { return }
        messages.removeScriptMessageHandler(forName: "pocketWindow")
        messages.removeScriptMessageHandler(forName: "pocket")
    }

    func shellAction(_ action: String, data: Any? = nil) {
        if quitting { return }
        if action == "window.open" { openWindow(); return }
        if action == "app.quit" { NSApp.terminate(nil); return }
        if action == "settings.open" { openSettings((data as? [String: Any])?["section"] as? String); return }
        // Close the actual key window, not a responder left over from the full-screen Space.
        if action == "window.close" {
            let target = NSApp.keyWindow
            traceWindowClose("File > Close: performClose", target: target)
            target?.performClose(nil)
            return
        }
        if action == "window.back" || action == "window.forward" { navigateHistory(forward: action == "window.forward"); return }
        var value: [String: Any] = ["id": action]

        if let data = data { value["data"] = data }
        controller?.call("action", value) { [weak self] answer in
            #if DESKTOP_STATUS_SMOKE
            if let self = self { StatusMenuFixture.acknowledgeAnswer(action, answer, for: self) }
            #endif
            if case .failure(let error) = answer, self?.quitting == false {
                let alert = NSAlert()
                alert.messageText = error.localizedDescription
                if let window = NSApp.keyWindow { alert.beginSheetModal(for: window) }
                else { alert.runModal() }
            }
        }
    }

    func report(_ event: String, _ data: Any) {
        if !quitting { controller?.call("host.report", ["event": event, "data": data]) }
    }

    var recoveryTarget: WKWebView? {
        for owner in [NSApp.keyWindow, lastPageWindow, window] + NSApp.orderedWindows.map({ Optional($0) }) {
            if let view = (owner as? PocketNativeWindow)?.chrome?.webView, recovery(for: view) != nil { return view }
        }
        return nil
    }

    func reportSelectedPage() {
        guard let page = page else { return }
        let current = recoveryTarget.flatMap { recovery(for: $0) }
        report("page", ["generation": page.generation, "committedOrigin": current?.committedOrigin as Any? ?? NSNull(),
            "recovery": current?.status ?? "none"])
    }

    func reportPins(feed: String?, pins: [BridgePin]) {
        guard let page = page else { return }
        let items = pins.map { pin in
            ["id": String(pin.path.dropFirst(3)), "title": pin.title, "state": pin.state, "label": pin.label, "url": pin.path]
        }
        report("pins", ["generation": page.generation, "feed": feed as Any? ?? NSNull(), "items": items])
    }

    func handleOperation(_ action: String, _ data: [String: Any], reply: @escaping ShellController.Reply) {
        switch action {
        case "dictation.toggle", "dictation.copy", "dictation.event", "dictation.showFolder",
            "dictation.anywhere.event", "dictation.anywhere.cancel", "dictation.anywhere.ask",
            "dictation.anywhere.systemSettings", "dictation.anywhere.copy":
            do { try dictation.operation(String(action.dropFirst("dictation.".count)), data) }
            catch { reply(.failure(error)); return }
        case "settings.open": openSettings(data["section"] as? String)
        case "settings.back": report("diagnostics.action", action); backToPage()
        case "window.open": openWindow()
        case "window.reload": reload()
        case "window.newSession": report("diagnostics.action", action); newSession()
        case "window.newWindow": report("diagnostics.action", action); newSessionWindow()
        case "window.pinned":
            if let id = data["id"] as? String, let feed = data["feed"] as? String {
                sessionBridge.openPin("/s/\(id)", feed: feed)
            }
        case "window.back": navigateHistory(forward: false)
        case "window.forward": navigateHistory(forward: true)
        case "window.actualSize": actualSize()
        case "window.zoomIn": zoomIn()
        case "window.zoomOut": zoomOut()
        case "window.minimize": NSApp.keyWindow?.miniaturize(nil)
        case "window.fullScreen": report("diagnostics.action", action); NSApp.keyWindow?.toggleFullScreen(nil)
        case "window.close": NSApp.keyWindow?.performClose(nil)
        case "window.shortcut":
            do { try setWindowHotkey(data["enabled"] as? Bool == true, data["shortcut"] as? String ?? "") }
            catch { reply(.failure(error)); return }
        case "window.login.set": WindowLogin.set(data["enabled"] as? Bool == true, completion: reply); return
        case "window.login.prepare": WindowLogin.prepare(completion: reply); return
        case "notifications.refresh": sessionBridge.notices.refreshPermission()
        case "notifications.systemSettings":
            let pane = "x-apple.systempreferences:" + (ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 13
                ? "com.apple.Notifications-Settings.extension" : "com.apple.preference.notifications")
            if let url = URL(string: pane) { NSWorkspace.shared.open(url) }
        case "window.devTools": pageNotice("To inspect this view, use the Web Inspector from its context menu.")
        case "app.quit": NSApp.terminate(nil)
        case "help.repository": openHelp("https://github.com/vitalNohj/pi-pocket")
        case "help.documentation": openHelp("https://github.com/vitalNohj/pi-pocket/blob/desktop-native/docs/desktop-app.md")
        case "help.releases": openHelp("https://github.com/vitalNohj/pi-pocket/releases")
        case "preferences.open", "logs.open", "local.log":
            let file = action == "local.log" ? logFile : stateFolder.appendingPathComponent(action == "preferences.open" ? "desktop.json" : "diagnostics.log")
            if !FileManager.default.fileExists(atPath: file.path) { reply(.failure(shellError("There is no file to show yet."))); return }
            if action == "logs.open" || action == "local.log" { report("diagnostics.action", action) }
            NSWorkspace.shared.activateFileViewerSelecting([file])
            #if DESKTOP_STATUS_SMOKE
            if diagnosticFixture {
                try? file.path.write(to: stateFolder.appendingPathComponent("opened-file"), atomically: true, encoding: .utf8)
            }
            #endif
        case "updates.openDownload", "updates.pickInstaller":
            handleUpdateOperation(action, data, reply: reply)
            return
        case "local.pickFolder": pickLocalFolder(data, reply: reply); return
        case "local.inspect", "local.open", "local.stop", "local.restart":
            if action != "local.inspect" { report("diagnostics.action", action) }
            if action == "local.restart", local?.pid != launcher?.processIdentifier {
                let alert = NSAlert()
                alert.messageText = "Restart the server started by the console or another launcher?"
                alert.addButton(withTitle: "Restart Server")
                alert.addButton(withTitle: "Cancel")
                if alert.runModal() != .alertFirstButtonReturn { reply(.success(NSNull())); return }
            }
            localQueue.async {
                let outcome: Result<Any, Error>
                do {
                    switch action {
                    case "local.inspect":
                        guard let path = data["data"] as? String, path.hasPrefix("/") else { throw shellError("Choose a data folder.") }
                        outcome = .success(self.inspectLocal(data: URL(fileURLWithPath: path, isDirectory: true)))
                    case "local.open":
                        let wanted = try LocalLaunchSettings(data["settings"] as? [String: Any] ?? [:])
                        outcome = .success(try self.openLocal(wanted, replace: data["replace"] as? Bool == true))
                    case "local.stop": try self.stopLocal(); outcome = .success(self.localSnapshot("stopped"))
                    default:
                        guard let local = self.local else { throw shellError("The local server is not running.") }
                        _ = try verifiedOwnerRequest(local, "api/restart")
                        outcome = .success(NSNull())
                    }
                } catch {
                    outcome = .failure(action == "local.restart" ? shellError("Could not restart the verified local server.") : error)
                }
                DispatchQueue.main.async { reply(outcome) }
            }
            return
        default: reply(.failure(shellError("This action is not available yet."))); return
        }
        reply(.success(NSNull()))
    }

    func openHelp(_ address: String) {
        if let url = URL(string: address) { NSWorkspace.shared.open(url) }
    }

    @objc func openSettingsMenu() { openSettings(nil) }

    func openSettings(_ section: String?) {
        if quitting { return }
        report("diagnostics.action", "settings.open")
        report("settings.opened", true)
        if let source = (NSApp.keyWindow as? PocketNativeWindow)?.chrome?.webView, recovery(for: source) != nil {
            settingsPage = source
            settingsReturnItem = nil
        }
        refreshWindowLogin()
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        if settings == nil {
            settings = ShellSettings(assets: assets.appendingPathComponent("settings"), prefs: windowPrefs, call: { [weak self] command, value, reply in
                if let controller = self?.controller { controller.call(command, value, reply: reply) }
                else { reply(.failure(shellError("The desktop controller is not available."))) }
            }, onClose: { [weak self] in
                self?.settings = nil
                self?.clearSettingsHistory()
                if self?.window?.isVisible != true, self?.popups.isEmpty == true { NSApp.setActivationPolicy(.accessory) }
            })
            if let view = settings?.view { installSettingsStep(in: view) }
        }
        settings?.open(section)
        sessionBridge.notices.refreshPermission()
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if settings?.window.isVisible == true { sessionBridge.notices.refreshPermission() }
    }

    // Back always leaves a visible Pi Pocket window in front. With no page to return to,
    // Settings stays; otherwise the page is restored and focused before Settings closes.
    func backToPage() {
        if let settings = settings, let source = settingsPage, recovery(for: source) != nil, let owner = source.window {
            // The hidden view retains the section picked in Settings. No page URL is loaded to
            // implement this step; the originating page and its own history stay as they were.
            settingsReturnItem = source.backForwardList.currentItem
            NSApp.unhide(nil)
            NSApp.activate(ignoringOtherApps: true)
            if owner.isMiniaturized { owner.deminiaturize(nil) }
            owner.makeKeyAndOrderFront(nil)
            settings.window.orderOut(nil)
            return
        }
        guard page != nil else {
            if let settings = settings {
                NSApp.unhide(nil)
                NSApp.activate(ignoringOtherApps: true)
                settings.open(nil)
            } else { openSettings(nil) }
            return
        }
        openWindow()
        settings?.window.close()
    }

    func clearSettingsHistory() {
        settingsPage = nil
        settingsReturnItem = nil
        if let settings = settings, !settings.window.isVisible { settings.window.close() }
    }

    func pageHistoryChanged(_ view: WKWebView) {
        if view === settingsPage, settings?.window.isVisible == false, let item = settingsReturnItem,
            view.backForwardList.currentItem !== item, !view.backForwardList.forwardList.contains(item) {
            clearSettingsHistory()
        }
    }

    private var historyView: WKWebView? {
        if let settings = settings, settings.window.isKeyWindow { return settings.view }
        return (NSApp.keyWindow as? PocketNativeWindow)?.chrome?.webView
    }

    func canNavigateHistory(forward: Bool) -> Bool {
        guard let view = historyView else { return false }
        if hasSettingsStep(forward: forward, from: view) { return true }
        guard recovery(for: view) != nil else { return false }
        return forward ? view.canGoForward : view.canGoBack
    }

    private func hasSettingsStep(forward: Bool, from view: WKWebView) -> Bool {
        guard let settings = settings, let source = settingsPage, recovery(for: source) != nil else { return false }
        if !forward { return view === settings.view }
        return view === source && !settings.window.isVisible && source.backForwardList.currentItem === settingsReturnItem
    }

    private func takeSettingsStep(forward: Bool) {
        if forward {
            settings?.window.makeKeyAndOrderFront(nil)
            report("settings.opened", true)
        } else { backToPage() }
    }

    private func navigateHistory(forward: Bool) {
        guard let view = historyView else { return }
        if hasSettingsStep(forward: forward, from: view) { takeSettingsStep(forward: forward) }
        else if recovery(for: view) != nil {
            if forward { view.goForward() }
            else { view.goBack() }
        }
    }

    private func installSettingsStep(in view: DesktopHistoryWebView) {
        view.settingsStep = { [weak self, weak view] forward, perform in
            guard let self = self, let view = view, self.historyView === view,
                self.hasSettingsStep(forward: forward, from: view) else { return false }
            if perform { self.takeSettingsStep(forward: forward) }
            return true
        }
    }

    func pageNotice(_ text: String?, in requested: WKWebView? = nil) {
        guard let view = requested ?? webView, let recovery = recovery(for: view),
            let chrome = (view.window as? PocketNativeWindow)?.chrome else { return }
        recovery.label.stringValue = text ?? (pagePreview ? "Sign in here, or use your browser." : "")
        recovery.strip.isHidden = text == nil && !pagePreview
        chrome.needsLayout = true
    }

    func makeSessionView(_ configuration: WKWebViewConfiguration) -> WKWebView {
        let view = DesktopHistoryWebView(frame: .zero, configuration: configuration)
        installSettingsStep(in: view)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        view.allowsMagnification = true
        if #available(macOS 13.3, *) { view.isInspectable = devTools }
        return view
    }

    func watchPage(_ view: WKWebView, in owner: PocketNativeWindow, page: ShellPage, attempt: Int = 0) {
        let text = NSTextField(labelWithString: "")
        let reload = NSButton(title: "Reload", target: self, action: #selector(reloadNotice(_:)))
        let settings = NSButton(title: "Desktop Settings…", target: self, action: #selector(openSettingsMenu))
        let browser = NSButton(title: "Open in browser", target: self, action: #selector(openPreviewInBrowser))
        let strip = NSStackView(views: pagePreview ? [settings, browser, reload, text] : [settings, reload, text])
        text.lineBreakMode = .byTruncatingTail
        text.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        strip.edgeInsets = NSEdgeInsets(top: 4, left: 8, bottom: 4, right: 8)
        strip.distribution = .fill
        owner.chrome?.notice = strip
        let recovery = PageRecovery(page: page, strip: strip, label: text, reload: reload, attempt: attempt)
        recoveries[ObjectIdentifier(view)] = recovery
        beginPageAttempt(view, recovery)
        if page.bridge { sessionBridge.add(view, address: page.address) }
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self, weak view] _ in
            if let view = view { self?.checkPage(view) }
        }
        RunLoop.main.add(timer, forMode: .common)
        recovery.timer = timer
    }

    func recovery(for view: WKWebView) -> PageRecovery? {
        guard !quitting, let recovery = recoveries[ObjectIdentifier(view)], page?.generation == recovery.generation else { return nil }
        return recovery
    }

    func beginPageAttempt(_ view: WKWebView, _ recovery: PageRecovery) {
        recovery.epoch += 1
        recovery.started = ProcessInfo.processInfo.systemUptime
        recovery.answered = recovery.started
        recovery.readySince = nil
        recovery.navigation = nil
        recovery.loaded = false
        recovery.sawReady = false
        recovery.checking = false
        recovery.exited = false
        recovery.blocked = false
        recovery.serverError = false
        recovery.previewChecking = false
        recovery.nextPreviewCheck = 0
        presentPage(view, recovery, recovery.attempt == 0 ? "loading" : "recovering",
            recovery.attempt == 0 ? nil : "Trying to recover the page…")
    }

    func safeRecoveryAddress(_ address: URL?, _ recovery: PageRecovery) -> URL? {
        guard let address = address, sameOrigin(address), address.fragment == nil,
            address.query == nil || address.query == "pip=1",
            BridgeProtocol.page(address, basePath: BridgeProtocol.basePath(recovery.entry)) else { return nil }
        return address
    }

    func presentPage(_ view: WKWebView, _ recovery: PageRecovery, _ status: String, _ text: String?) {
        let changed = recovery.status != status
        recovery.status = status
        recovery.reload.isHidden = status != "hung" && status != "failed"
        if changed || recovery.label.stringValue != (text ?? "") { pageNotice(text, in: view) }
        if changed {
            if status == "hung" || status == "failed" { recordView(status, view) }
            if recoveryTarget === view { reportSelectedPage() }
        }
    }

    func showPageReady(_ view: WKWebView, _ recovery: PageRecovery) {
        presentPage(view, recovery, "ready", pageStatus == "reconnecting"
            ? "Connection lost. Pi Pocket will retry. Open Desktop Settings to retry now."
            : pagePreview ? "Sign in here, or use your browser."
            : page?.bridge != true || !sameOrigin(view.url) ? "Sign in on this page to use Pi Pocket" : nil)
    }

    @objc func reloadNotice(_ sender: NSButton) {
        if let view = (sender.window as? PocketNativeWindow)?.chrome?.webView { reloadPage(view) }
    }

    func reloadPage(_ view: WKWebView) {
        guard let recovery = recovery(for: view) else { return }
        recovery.attempt = 0
        retryPageNavigation(view, recovery)
    }

    private func retryPageNavigation(_ view: WKWebView, _ recovery: PageRecovery) {
        // WKWebView.url can be the provisional URL. Reload needs a current history item.
        let reloadInPlace = safeRecoveryAddress(view.backForwardList.currentItem?.url, recovery) == recovery.address &&
            safeRecoveryAddress(view.url, recovery) == recovery.address
        beginPageAttempt(view, recovery)
        view.stopLoading()
        // Keep the native history for a loaded page. Do not replay an SSO or one-time sign-in URL.
        if reloadInPlace, view.reload() != nil { return }
        view.load(URLRequest(url: recovery.address))
    }

    private func replacePage(_ view: WKWebView, _ recovery: PageRecovery) {
        guard let page = page, let owner = view.window as? PocketNativeWindow else { return }
        let replacement = makeSessionView(pageConfig(page))
        replacement.pageZoom = view.pageZoom
        let chrome = WindowChrome(view: replacement, prefs: windowPrefs)
        chrome.onEffect = owner.chrome?.onEffect
        let main = view === webView
        releasePage(view)
        if main {
            webView = replacement
            pageCommitted = false
        }
        owner.contentView = chrome
        chrome.apply(windowPrefs)
        watchPage(replacement, in: owner, page: page, attempt: 2)
        if owner.isKeyWindow {
            owner.makeFirstResponder(replacement)
            sessionBridge.focus(replacement)
        }
        if recoveryTarget === replacement { reportSelectedPage() }
        replacement.load(URLRequest(url: recovery.address))
    }

    private func checkPage(_ view: WKWebView) {
        guard let recovery = recovery(for: view), !recovery.blocked, let owner = view.window else { return }
        let now = ProcessInfo.processInfo.systemUptime
        let interrupted = now - recovery.lastTick > 10
        recovery.lastTick = now
        if !recovery.exited && (interrupted || !owner.isVisible || owner.isMiniaturized || NSApp.isHidden) {
            recovery.started = now
            recovery.answered = now
            recovery.readySince = nil
            return
        }
        let silent = now - recovery.answered
        if recovery.loaded, silent >= 10 {
            recovery.readySince = nil
            if recovery.status != "failed" {
                presentPage(view, recovery, "hung", "The page is not responding. Reload it or open Desktop Settings.")
            }
        }
        let expired = (!recovery.sawReady && now - recovery.started >= 15) || (recovery.loaded && silent >= 15)
        if pageStatus != "reconnecting", recovery.exited || expired, recovery.status != "failed" {
            let role = view === webView ? "main" : "extra"
            switch recovery.attempt {
            case 0:
                recovery.attempt = 1
                recordView("reload", view)
                log("Page recovery (\(role)): reloading.")
                retryPageNavigation(view, recovery)
            case 1:
                recordView("recreate", view)
                log("Page recovery (\(role)): recreating.")
                replacePage(view, recovery)
            default:
                log("Page recovery (\(role)): stopped.")
                presentPage(view, recovery, "failed", "The page could not recover. Reload it or open Desktop Settings to check the connection.")
            }
            return
        }
        if recovery.loaded, !recovery.checking { checkPageDocument(view, recovery) }
    }

    private func checkPageDocument(_ view: WKWebView, _ recovery: PageRecovery) {
        let token = recovery.epoch
        recovery.checking = true
        var script = page?.bridge == true && sameOrigin(view.url)
            ? "[...document.querySelectorAll('[data-part=boot]')].some(e => !e.classList.contains('inline')) ? 'boot' : 'ready'"
            : "'ready'"
        #if DESKTOP_STATUS_SMOKE
        if ProcessInfo.processInfo.environment["PI_POCKET_RECOVERY_SMOKE"] == "1",
            ProcessInfo.processInfo.environment["PI_POCKET_DESKTOP_STATE"] != nil,
            page?.local == false, recovery.entry.host == "127.0.0.1" {
            script = "document.body?.hasAttribute('data-fixture-exit') ? 'exit' : (\(script))"
        }
        #endif
        // One read-only check in the current top document, even if it never replies.
        view.evaluateJavaScript(script, in: nil, in: .defaultClient) { [weak self, weak view] result in
            guard let self = self, let view = view, let current = self.recovery(for: view), current.epoch == token else { return }
            current.checking = false
            // A failure shown while the check ran (a refused popup) stays until the next navigation.
            guard !current.blocked, case .success(let value) = result, let answer = value as? String else { return }
            #if DESKTOP_STATUS_SMOKE
            if answer == "exit" {
                // Test build only. Exercise the real WKNavigationDelegate callback.
                let terminate = NSSelectorFromString("_killWebContentProcess")
                if view.responds(to: terminate) { _ = view.perform(terminate) }
                return
            }
            #endif
            guard answer == "ready" || answer == "boot" else { return }
            current.answered = ProcessInfo.processInfo.systemUptime
            if answer == "boot" {
                if current.sawReady { current.started = current.answered }
                current.sawReady = false
                current.readySince = nil
                return
            }
            current.sawReady = true
            if let address = self.safeRecoveryAddress(view.url, current) { current.target.ready(at: address) }
            let since = current.readySince ?? current.answered
            current.readySince = since
            if current.answered - since >= 5 { current.attempt = 0 }
            self.showPageReady(view, current)
            self.checkPreviewIdentity(view, current)
        }
    }

    func pageConfig(_ page: ShellPage) -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = page.local ? localStore : .default()
        configuration.applicationNameForUserAgent = "PiPocketMac/\(appVersion)"
        configuration.preferences.isElementFullscreenEnabled = true
        // macOS lets scripts open windows without a click by default. A sign-in preview opens
        // none, and a popup on load must not take the page's way out before the identity check.
        if !page.downloadVerified { configuration.preferences.javaScriptCanOpenWindowsAutomatically = false }
        if page.bridge {
            sessionBridge.install(configuration, address: page.address, speechScript: dictation.script(for: page.address))
            if let origin = pageOrigin(page.address) {
                installWindowScript(in: configuration.userContentController, origin: origin,
                    initial: "{side:'none',width:0,height:0,tint:null,nativeDragContext:true}")
            }
        }
        return configuration
    }

    func newSession() { sessionBridge.newSession() }

    func newSessionWindow() {
        if let page = page { popup(pageConfig(page), page: page).load(URLRequest(url: page.address)) }
    }

    func bridgeAction(_ action: String) {
        if quitting { return }
        switch action {
        case "new-session": newSession()
        case "new-window": newSessionWindow()
        case "server-settings": openSettings(nil)
        default: break
        }
    }

}
