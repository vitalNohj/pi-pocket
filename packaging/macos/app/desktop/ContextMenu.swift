import Cocoa

// WKUIDelegate context menu hooks are not available on macOS. Keep WebKit's spelling and editing
// menu intact. The title bar and the page's drag strip offer the app commands in a native menu.
extension AppDelegate {
    func showWindowContextMenu() {
        guard let window = NSApp.keyWindow else { return }
        let menu = NSMenu(title: "Window options")
        menu.addItem(menuAction("Desktop Settings…", "settings.open"))
        menu.addItem(.separator())
        addWindowOptions(to: menu)
        menu.popUp(positioning: nil, at: window.mouseLocationOutsideOfEventStream, in: window.contentView)
    }
}
