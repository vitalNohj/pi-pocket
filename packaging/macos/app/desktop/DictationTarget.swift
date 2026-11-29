import ApplicationServices
import Carbon
import Cocoa

// AXSelectedText replaces the selection (or inserts at the caret) in this specific element.
// Do not synthesize Command+V: it could go to a new focus and would require a temporary clipboard.
struct DictationTarget {
    private let app: AXUIElement
    private let field: AXUIElement
    private let pid: pid_t
    private let frame: CGRect

    static func capture() -> DictationTarget? {
        guard AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
            let process = NSWorkspace.shared.frontmostApplication else { return nil }
        let pid = process.processIdentifier
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        guard let field = focused(app) else { return nil }
        AXUIElementSetMessagingTimeout(field, 0.15)
        guard writable(field), let frame = bounds(field) else { return nil }
        return DictationTarget(app: app, field: field, pid: pid, frame: frame)
    }

    func insert(_ text: String) -> Bool {
        guard AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
            NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
            let current = Self.focused(app), CFEqual(current, field), Self.writable(field),
            Self.bounds(current) == frame,
            NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
        return AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute as CFString, text as CFString) == .success
    }

    // Some native editors reuse a field editor for several controls. A moved or resized
    // element is not proof of the original target, even if it has the same AX identity.
    private static func bounds(_ field: AXUIElement) -> CGRect? {
        var position: CFTypeRef?
        var size: CFTypeRef?
        guard AXUIElementCopyAttributeValue(field, kAXPositionAttribute as CFString, &position) == .success,
            AXUIElementCopyAttributeValue(field, kAXSizeAttribute as CFString, &size) == .success,
            let position = position, let size = size,
            CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var origin = CGPoint.zero
        var extent = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &origin),
            AXValueGetValue(size as! AXValue, .cgSize, &extent), extent.width > 0, extent.height > 0 else { return nil }
        return CGRect(origin: origin, size: extent)
    }

    private static func focused(_ app: AXUIElement) -> AXUIElement? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &value) == .success,
            let value = value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    private static func writable(_ field: AXUIElement) -> Bool {
        var role: CFTypeRef?
        var subrole: CFTypeRef?
        guard AXUIElementCopyAttributeValue(field, kAXRoleAttribute as CFString, &role) == .success,
            let role = role as? String, [kAXTextFieldRole, kAXTextAreaRole].contains(role) else { return false }
        let status = AXUIElementCopyAttributeValue(field, kAXSubroleAttribute as CFString, &subrole)
        guard status == .success || status == .noValue || status == .attributeUnsupported,
            subrole as? String != kAXSecureTextFieldSubrole else { return false }
        var enabled: CFTypeRef?
        guard AXUIElementCopyAttributeValue(field, kAXEnabledAttribute as CFString, &enabled) == .success,
            enabled as? Bool == true else { return false }
        var canWrite: DarwinBoolean = false
        return AXUIElementIsAttributeSettable(field, kAXSelectedTextAttribute as CFString, &canWrite) == .success && canWrite.boolValue
    }

    static func copy(_ text: String, unchangedSince version: Int? = nil) -> Bool {
        guard !text.isEmpty, text.utf16.count <= 6000 else { return false }
        let board = NSPasteboard.general
        if let version = version, board.changeCount != version { return false }
        board.clearContents()
        return board.setString(text, forType: .string)
    }
}
