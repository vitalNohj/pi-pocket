import Cocoa

extension AppDelegate: NSMenuDelegate, NSMenuItemValidation {
    func menuAction(_ title: String, _ id: String, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: #selector(performMenuAction(_:)), keyEquivalent: key)

        item.target = self
        item.representedObject = ["id": id]
        item.keyEquivalentModifierMask = modifiers
        return item
    }

    func mainMenu() -> NSMenu {
        let bar = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let submenu = NSMenu(title: title)

            items.forEach { submenu.addItem($0) }
            holder.submenu = submenu
            bar.addItem(holder)
            return submenu
        }
        func item(_ title: String, _ action: Selector, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let made = NSMenuItem(title: title, action: action, keyEquivalent: key)

            made.keyEquivalentModifierMask = modifiers
            return made
        }

        _ = menu("Pi Pocket", [
            item("About Pi Pocket", #selector(NSApplication.orderFrontStandardAboutPanel(_:))), .separator(),
            menuAction("Desktop Settings…", "settings.open", ","),
            menuAction("Restart Server", "home.local.restart"), .separator(),
            item("Hide Pi Pocket", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:))), .separator(),
            item("Quit Pi Pocket", #selector(NSApplication.terminate(_:)), "q"),
        ])
        _ = menu("File", [
            menuAction("New Session", "window.newSession", "n"),
            menuAction("New Window", "window.newWindow", "n", [.command, .shift]), .separator(),
            menuAction("Close", "window.close", "w"),
        ])
        _ = menu("Edit", [
            item("Undo", Selector(("undo:")), "z"),
            item("Redo", Selector(("redo:")), "z", [.command, .shift]), .separator(),
            item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a"),
        ])
        _ = menu("View", [
            menuAction("Back", "window.back", "["), menuAction("Forward", "window.forward", "]"),
            menuAction("Reload", "window.reload", "r"), menuAction("Developer Tools", "window.devTools"), .separator(),
            menuAction("Actual Size", "window.actualSize", "0"), menuAction("Zoom In", "window.zoomIn", "+"),
            menuAction("Zoom Out", "window.zoomOut", "-"), .separator(),
            item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        NSApp.windowsMenu = menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Zoom", #selector(NSWindow.performZoom(_:))),
            item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))), .separator(),
        ])
        NSApp.helpMenu = menu("Help", [
            menuAction("Fork on GitHub", "help.repository"), menuAction("Documentation", "help.documentation"),
            menuAction("Desktop Releases", "help.releases"), menuAction("Open Diagnostics Log", "logs.open"),
        ])
        return bar
    }

    func makeStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let menu = NSMenu()

        statusItem = item
        menu.autoenablesItems = false
        fillMenu(menu, key: "tray")
        menu.delegate = self
        item.menu = menu
        setBadge(0)
    }

    var savedWindowPalette: WindowPalette? {
        guard let state = snapshot["window"] as? [String: Any], let theme = state["theme"] as? [String: Any] else { return nil }
        return WindowPalette(theme)
    }

    func setBadge(_ count: Int) {
        NSApp.dockTile.badgeLabel = count > 0 ? String(count) : nil
        refreshDictationStatusItem()
    }

    func refreshDictationStatusItem() {
        let count = Int(NSApp.dockTile.badgeLabel ?? "") ?? 0
        let base = dictation.recordingAnywhere ? "Pi Pocket (Microphone on)" : "Pi Pocket"
        let label = count > 0 ? "\(base) (\(count) need you)" : base
        statusItem?.button?.toolTip = label
        statusItem?.button?.setAccessibilityLabel(label)
        applyStatusTheme()
    }

    func applyStatusTheme() {
        guard let button = statusItem?.button else { return }
        let count = Int(NSApp.dockTile.badgeLabel ?? "") ?? 0
        let suffix = count > 99 ? "99+" : count > 0 ? String(count) : ""
        if dictation.recordingAnywhere {
            button.image = nil
            button.imagePosition = .noImage
            let title = suffix.isEmpty ? "π" : "π \(suffix)"
            button.attributedTitle = NSAttributedString(string: title, attributes: [.foregroundColor: NSColor.systemRed])
            return
        }
        // Clear the recording tint before applying the normal theme or system style.
        button.attributedTitle = NSAttributedString(string: "")
        guard !NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast,
            let palette = savedWindowPalette, let ink = palette.markInk
        else {
            button.image = nil
            button.imagePosition = .noImage
            button.title = suffix.isEmpty ? "π" : "π \(suffix)"
            return
        }

        // Only the Pi Pocket mark takes the palette. The menu and count stay in the system style.
        let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { rect in
            let circle = NSBezierPath(ovalIn: rect.insetBy(dx: 1, dy: 1))
            palette.panel.setFill()
            circle.fill()
            ink.setStroke()
            circle.stroke()
            let mark = NSAttributedString(string: "π", attributes: [.font: NSFont.boldSystemFont(ofSize: 13), .foregroundColor: ink])
            let size = mark.size()
            mark.draw(at: NSPoint(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2))
            return true
        }
        image.isTemplate = false
        button.image = image
        button.title = suffix
        button.imagePosition = suffix.isEmpty ? .imageOnly : .imageLeft
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()

        menu.autoenablesItems = false
        fillMenu(menu, key: "dock")
        return menu
    }

    func fillMenu(_ menu: NSMenu, key: String) {
        menu.removeAllItems()
        let menus = snapshot["menus"] as? [String: Any]
        let entries = menus?[key] as? [[String: Any]] ?? [
            ["id": "window.open", "label": "Open Pi Pocket", "enabled": true],
            ["id": "settings.open", "label": "Desktop Settings…", "enabled": true],
            ["id": "app.quit", "label": "Quit Pi Pocket", "enabled": true],
        ]

        for entry in entries { menu.addItem(statusEntry(entry)) }
    }

    func statusEntry(_ entry: [String: Any]) -> NSMenuItem {
        if entry["separator"] as? Bool == true { return .separator() }
        let label = entry["label"] as? String ?? ""

        if let children = entry["items"] as? [[String: Any]] {
            let submenu = NSMenu(title: label)
            let holder = NSMenuItem(title: label, action: nil, keyEquivalent: "")

            submenu.autoenablesItems = false
            children.forEach { submenu.addItem(statusEntry($0)) }
            holder.submenu = submenu
            return holder
        }
        let item = menuAction(label, entry["id"] as? String ?? "")

        item.isEnabled = entry["enabled"] as? Bool == true
        item.representedObject = entry
        return item
    }

    @objc func performMenuAction(_ item: NSMenuItem) {
        if let entry = item.representedObject as? [String: Any], let id = entry["id"] as? String {
            #if DESKTOP_STATUS_SMOKE
            StatusMenuFixture.acknowledge(id, for: self)
            #endif
            shellAction(id, data: entry["data"])
        }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        let action = (item.representedObject as? [String: Any])?["id"] as? String

        switch action {
        case "home.local.restart": return page?.local == true && (activeHome["local"] as? [String: Any])?["verified"] as? Bool == true
        case "window.newSession": return page?.bridge == true
        case "window.newWindow", "window.reload", "window.zoomIn", "window.zoomOut", "window.actualSize": return page != nil
        case "window.close":
            let enabled = NSApp.keyWindow?.styleMask.contains(.closable) == true
            traceWindowClose("validate Close enabled=\(enabled)")
            return enabled
        case "window.back": return canNavigateHistory(forward: false)
        case "window.forward": return canNavigateHistory(forward: true)
        case "window.devTools": return devTools && frontView != nil
        default: return true
        }
    }
}
