import Cocoa
import CryptoKit
import UserNotifications

final class NoticesMac: NSObject, UNUserNotificationCenterDelegate {
    private static let group = "finishes"
    private static let launcherSlot = "launcher-exit"
    private var launcherActions: [String: () -> Void] = [:]
    private let center = UNUserNotificationCenter.current()
    private let activate: (NoticeTicket?, String) -> Void
    private let report: (String, String) -> Void
    private var tickets: [String: NoticeTicket] = [:]
    private var dedup: [Data: Date] = [:]
    private var finishes: [NoticeData] = []
    private var shownFinishes: [NoticeData] = []
    private var latestLease: String?
    private var latestAuth = 0
    private var held = false
    private var suspended = false
    private var locked = false
    private var timer: Timer?
    private var observers: [NSObjectProtocol] = []
    private var enabled = true
    private var sound = true
    private var allowMode = "full"
    private var commandLimit = 120
    private var permission = "unknown"
    private var lastDecision: String?
    private var unavailable: String?

    init(activate: @escaping (NoticeTicket?, String) -> Void, report: @escaping (String, String) -> Void) {
        self.activate = activate
        self.report = report
        super.init()
        let deny = UNNotificationAction(identifier: "deny", title: "Deny", options: [.foreground])
        let allow = UNNotificationAction(identifier: "allow", title: "Allow", options: [.foreground])
        let showLog = UNNotificationAction(identifier: "log", title: "Show log", options: [.foreground])
        let startNow = UNNotificationAction(identifier: "start", title: "Start now", options: [.foreground])
        center.setNotificationCategories([
            UNNotificationCategory(identifier: Self.launcherSlot, actions: [showLog, startNow], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: "deny-only", actions: [deny], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: "allow-deny", actions: [allow, deny], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: Self.group, actions: [], intentIdentifiers: [], options: [.customDismissAction]),
        ])
        center.delegate = self
        let workspace = NSWorkspace.shared.notificationCenter
        observers = [
            workspace.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in self?.suspended = true },
            workspace.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
                self?.suspended = false; self?.recheck()
            },
            workspace.addObserver(forName: NSWorkspace.sessionDidResignActiveNotification, object: nil, queue: .main) { [weak self] _ in self?.locked = true },
            workspace.addObserver(forName: NSWorkspace.sessionDidBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
                self?.locked = false; self?.recheck()
            },
        ]
    }

    deinit {
        timer?.invalidate()
        observers.forEach { NSWorkspace.shared.notificationCenter.removeObserver($0) }
    }

    private var away: Bool {
        // Read elapsed time only, never input events, key identifiers or text. Sleep and session changes are separate.
        let input: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel, .keyDown, .flagsChanged]
        return suspended || locked || input.allSatisfy {
            CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) >= 120
        }
    }

    private func setUnavailable(_ reason: String?) {
        if unavailable != reason {
            unavailable = reason
            log(reason ?? "macOS notifications are available.")
        }
    }

    func configure(enabled: Bool, sound: Bool, mode: String, limit: Int) {
        // Remove cards and invalidate action tickets made under the previous policy.
        if (self.enabled && !enabled) || allowMode != mode || commandLimit != limit { clear(remember: enabled, launcher: !enabled) }
        self.enabled = enabled
        self.sound = sound
        allowMode = mode
        commandLimit = limit
    }

    private static func permissionState(_ settings: UNNotificationSettings) -> String {
        switch settings.authorizationStatus {
        case .notDetermined: return "prompt"
        case .authorized, .provisional: return settings.alertSetting == .disabled ? "blocked" : "allowed"
        case .denied: return "blocked"
        default: return "unknown"
        }
    }

    func refreshPermission() {
        center.getNotificationSettings { [weak self] settings in
            DispatchQueue.main.async { self?.setPermission(Self.permissionState(settings)) }
        }
    }

    private func setPermission(_ next: String) {
        guard permission != next else { return }
        permission = next
        report("permission", next)
    }

    // Diagnose policy without recording titles, destinations, approval IDs or commands.
    private func decision(_ code: String) {
        guard lastDecision != code else { return }
        lastDecision = code
        report("decision", code)
    }

    func receive(_ data: NoticeData, lease: String, auth: Int, modern: Bool) {
        guard enabled else {
            if data.approval != nil { decision("suppressed") }
            return
        }
        prune()
        let fingerprint = Self.digest([data.tag, data.stamp, data.path, data.title, data.body, data.call].joined(separator: "\n"))
        guard dedup[fingerprint] == nil else { return }
        if dedup.count >= 256, let oldest = dedup.min(by: { $0.value < $1.value }) { dedup.removeValue(forKey: oldest.key) }
        dedup[fingerprint] = Date().addingTimeInterval(600)
        if !data.finish {
            let slot = Self.digest(data.tag).prefix(12).map { String(format: "%02x", $0) }.joined()
            show(slot: slot, title: data.title, body: data.body, path: data.path, notice: data, lease: lease, auth: auth, modern: modern)
            return
        }
        finishes.removeAll { $0.tag == data.tag }
        if finishes.count >= 100 { finishes.removeFirst() }
        finishes.append(data)
        latestLease = lease
        latestAuth = auth
        if away {
            held = true
            if timer == nil {
                let timer = Timer(timeInterval: 5, repeats: true) { [weak self] _ in self?.recheck() }
                RunLoop.main.add(timer, forMode: .common)
                self.timer = timer
            }
        } else {
            showFinishes()
        }
    }

    private static func digest(_ text: String) -> Data { Data(SHA256.hash(data: Data(text.utf8))) }

    private func recheck() { if held && !away { showFinishes() } }

    private func showFinishes() {
        held = false
        timer?.invalidate()
        timer = nil
        guard let summary = NoticeData.group(finishes) else { return }
        shownFinishes = finishes
        show(slot: Self.group, title: summary.title, body: summary.body,
            path: summary.path, notice: nil, lease: latestLease, auth: latestAuth, modern: false)
    }

    func local(_ body: String) {
        show(slot: "local", title: "Pi Pocket", body: body, path: "/", notice: nil, lease: nil, auth: 0, modern: false)
    }

    func launcherStopped(showLog: @escaping () -> Void, startNow: @escaping () -> Void, openHome: @escaping () -> Void) {
        guard enabled else { return }
        launcherActions = ["log": showLog, "start": startNow, UNNotificationDefaultActionIdentifier: openHome]
        show(slot: Self.launcherSlot, title: "Local Pi Pocket stopped", body: "The local launcher stopped unexpectedly. Open Desktop Settings for recovery status.",
            path: "/", notice: nil, lease: nil, auth: 0, modern: false)
    }

    func clearLauncherWarning() { remove(Self.launcherSlot) }

    private func show(slot: String, title: String, body: String, path: String, notice: NoticeData?, lease: String?, auth: Int, modern: Bool) {
        guard enabled else { return }
        let approval = modern ? notice?.approval : nil
        let command = notice?.approval != nil ? notice?.command(mode: allowMode, limit: commandLimit) : nil
        let ticket = NoticeTicket(token: UUID().uuidString, lease: lease, auth: auth, path: path,
            approval: approval, allow: approval != nil && command?.allow == true, expires: Date().addingTimeInterval(600))
        if tickets.count >= 128, let oldest = tickets.min(by: { $0.value.expires < $1.value.expires }) { remove(oldest.key) }
        tickets[slot] = ticket
        let content = UNMutableNotificationContent()
        content.title = title.isEmpty ? "Pi Pocket" : title
        content.body = command?.body ?? body
        content.sound = sound ? .default : nil
        content.userInfo = ["token": ticket.token]
        if slot == Self.group || slot == Self.launcherSlot { content.categoryIdentifier = slot }
        else { content.categoryIdentifier = approval == nil ? "" : ticket.allow ? "allow-deny" : "deny-only" }
        content.threadIdentifier = "pi-pocket"
        let notification = UNNotificationRequest(identifier: slot, content: content, trigger: nil)
        if command != nil {
            let actions = ticket.allow ? "allow-deny" : approval != nil ? "deny" : "no-actions"
            decision("\(content.sound == nil ? "silent" : "sound").\(actions)")
        }
        center.getNotificationSettings { [weak self] settings in
            DispatchQueue.main.async {
                guard let self = self, self.tickets[slot]?.token == ticket.token else { return }
                let status = Self.permissionState(settings)
                self.setPermission(status)
                switch status {
                case "prompt":
                    self.center.requestAuthorization(options: [.alert, .sound]) { [weak self] granted, _ in
                        DispatchQueue.main.async {
                            self?.refreshPermission()
                            self?.post(notification, ticket, granted: granted)
                        }
                    }
                case "allowed":
                    self.post(notification, ticket, granted: true)
                default:
                    self.post(notification, ticket, granted: false)
                }
            }
        }
    }

    private func post(_ request: UNNotificationRequest, _ ticket: NoticeTicket, granted: Bool) {
        guard let current = tickets[request.identifier], current.token == ticket.token,
            Date() < current.expires, enabled else { return }
        guard granted else {
            setUnavailable("Pi Pocket notifications are disabled in macOS System Settings → Notifications.")
            return
        }
        setUnavailable(nil)
        center.add(request) { [weak self] error in
            guard error != nil else { return }
            DispatchQueue.main.async { self?.setUnavailable("macOS could not show a Pi Pocket notification.") }
        }
    }

    private func remove(_ slot: String) {
        tickets.removeValue(forKey: slot)
        if slot == Self.launcherSlot { launcherActions = [:] }
        center.removePendingNotificationRequests(withIdentifiers: [slot])
        center.removeDeliveredNotifications(withIdentifiers: [slot])
    }

    func seen() {
        finishes.removeAll()
        shownFinishes.removeAll()
        remove(Self.group)
        timer?.invalidate()
        timer = nil
        held = false
    }

    func clear(remember: Bool, launcher: Bool = false) {
        seen()
        latestLease = nil
        // A local launcher warning belongs to the app, not the page or the signed-in account.
        Array(tickets.keys).filter { launcher || $0 != Self.launcherSlot }.forEach { remove($0) }
        if !remember { dedup.removeAll() }
    }

    private func prune() {
        let now = Date()
        tickets.filter { $0.value.expires <= now }.keys.forEach { remove($0) }
        dedup = dedup.filter { $0.value > now }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void) {
        let request = response.notification.request
        let action = response.actionIdentifier
        DispatchQueue.main.async {
            defer { completionHandler() }
            self.prune()
            let token = request.content.userInfo["token"] as? String
            let ticket = self.tickets[request.identifier].flatMap { $0.token == token ? $0 : nil }
            if request.identifier == Self.launcherSlot {
                guard self.enabled, ticket != nil, let work = self.launcherActions[action] else { return }
                self.remove(Self.launcherSlot)
                work()
                return
            }
            if action == UNNotificationDismissActionIdentifier {
                if ticket != nil && request.identifier == Self.group {
                    self.remove(Self.group)
                    self.finishes.removeAll { self.shownFinishes.contains($0) }
                    self.shownFinishes.removeAll()
                }
                return
            }
            guard self.enabled, [UNNotificationDefaultActionIdentifier, "allow", "deny"].contains(action) else { return }
            if ticket != nil {
                if request.identifier == Self.group { self.seen() } else { self.remove(request.identifier) }
            }
            self.activate(ticket, action == UNNotificationDefaultActionIdentifier ? "open" : action)
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let request = notification.request
        DispatchQueue.main.async {
            guard self.enabled, let ticket = self.tickets[request.identifier], ticket.expires > Date(),
                request.content.userInfo["token"] as? String == ticket.token else { completionHandler([]); return }
            completionHandler(request.content.sound == nil ? [.banner, .list] : [.banner, .list, .sound])
        }
    }
}
