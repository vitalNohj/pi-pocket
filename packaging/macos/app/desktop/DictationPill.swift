import Cocoa

final class DictationPill: NSPanel {
    private let caption = NSTextField(labelWithString: "")
    private let words = NSTextField(wrappingLabelWithString: "")
    private let meter = NSLevelIndicator()

    init() {
        super.init(contentRect: NSRect(x: 0, y: 0, width: 510, height: 104),
            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        title = "Pi Pocket Dictation"
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = false
        ignoresMouseEvents = true
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        let body = NSView()
        body.wantsLayer = true
        body.layer?.cornerRadius = 18
        body.layer?.backgroundColor = NSColor(calibratedWhite: 0.13, alpha: 1).cgColor
        body.setAccessibilityLabel("Pi Pocket Dictation")
        contentView = body

        for label in [caption, words] {
            label.textColor = .white
            label.alignment = .center
            label.lineBreakMode = .byTruncatingTail
        }
        caption.font = .boldSystemFont(ofSize: 13)
        caption.maximumNumberOfLines = 2
        words.font = .systemFont(ofSize: 14)
        words.maximumNumberOfLines = 2
        meter.levelIndicatorStyle = .continuousCapacity
        meter.minValue = 0
        meter.maxValue = 100
        meter.fillColor = .systemRed
        meter.setAccessibilityLabel("Microphone level")

        for child in [caption as NSView, words, meter] {
            child.translatesAutoresizingMaskIntoConstraints = false
            body.addSubview(child)
            NSLayoutConstraint.activate([
                child.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 22),
                child.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -22),
            ])
        }
        NSLayoutConstraint.activate([
            caption.topAnchor.constraint(equalTo: body.topAnchor, constant: 9),
            words.topAnchor.constraint(equalTo: caption.bottomAnchor, constant: 5),
            words.bottomAnchor.constraint(lessThanOrEqualTo: meter.topAnchor, constant: -2),
            meter.bottomAnchor.constraint(equalTo: body.bottomAnchor, constant: -8),
            meter.heightAnchor.constraint(equalToConstant: 8),
        ])
    }

    required init?(coder: NSCoder) { fatalError("The dictation pill is not loaded from a nib.") }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    func present(_ status: String) {
        caption.stringValue = status
        if !isVisible {
            let pointer = NSEvent.mouseLocation
            if let screen = NSScreen.screens.first(where: { $0.frame.contains(pointer) }) ?? NSScreen.main {
                let area = screen.visibleFrame
                let width = min(510, area.width - 24)
                let y = pointer.y < area.midY ? area.maxY - 120 : area.minY + 16
                setFrame(NSRect(x: area.midX - width / 2, y: y, width: width, height: 104), display: true)
            }
            orderFrontRegardless()
        }
    }

    func transcript(_ text: String) { words.stringValue = text }
    func amplitude(_ value: Double) { meter.doubleValue = value }
}
