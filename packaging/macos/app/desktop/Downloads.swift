import Cocoa
import WebKit

final class WindowDownloads: NSObject, WKDownloadDelegate {
    struct Link {
        let url: URL
        let name: String
        let epoch: Int
        let generation: Int
    }

    private struct Request {
        weak var window: NSWindow?
        var link: Link?
        let current: () -> Bool
        var folder: URL?
        var temporary: URL?
        var destination: URL?
    }

    private var requests: [WKDownload: Request] = [:]
    private let activeGeneration: () -> Int?
    private let saved: () -> Void

    init(activeGeneration: @escaping () -> Int?, saved: @escaping () -> Void) {
        self.activeGeneration = activeGeneration
        self.saved = saved
    }

    static func fileLink(_ url: URL, base: URL, epoch: Int, generation: Int) -> Link? {
        let prefix = BridgeProtocol.basePath(base)
        guard let origin = pageOrigin(url), origin == pageOrigin(base),
            let parts = URLComponents(url: url, resolvingAgainstBaseURL: true), parts.fragment == nil,
            parts.percentEncodedPath.hasPrefix(prefix + "/"),
            parts.percentEncodedPath.dropFirst(prefix.count).range(of: #"\A/api/c/[0-9]+/download\z"#, options: .regularExpression) != nil,
            let items = parts.queryItems, items.count == 1, items[0].name == "path",
            let path = items[0].value, !path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return nil }
        return Link(url: url, name: safeName(path), epoch: epoch, generation: generation)
    }

    private static func safeName(_ path: String) -> String {
        let leaf = path.components(separatedBy: CharacterSet(charactersIn: "/\\")).last ?? ""
        let name = leaf.components(separatedBy: CharacterSet.controlCharacters.union(CharacterSet(charactersIn: ":")))
            .joined(separator: "_").trimmingCharacters(in: .whitespacesAndNewlines)
        return ["", ".", ".."].contains(name) ? "download" : name
    }

    func attach(_ download: WKDownload, to window: NSWindow?, link: Link?, current: @escaping () -> Bool) {
        let original: URLRequest? = download.originalRequest
        requests[download] = Request(window: window, link: original?.url == link?.url ? link : nil, current: current)
        download.delegate = self
    }

    func download(
        _ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse, newRequest: URLRequest,
        decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void
    ) {
        requests[download]?.link = nil
        decisionHandler(.allow)
    }

    func download(
        _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        guard let request = requests[download] else { completionHandler(nil); return }
        let folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        let http = response as? HTTPURLResponse
        let disposition = http?.value(forHTTPHeaderField: "Content-Disposition")?.components(separatedBy: ";").first
        // The verified file route sends an attachment only after the server authorizes the request.
        // A download attribute or a suggestion from an error response does not prove that.
        if let link = request.link, request.current(), link.url == response.url, http?.statusCode == 200,
            disposition?.trimmingCharacters(in: .whitespaces).lowercased() == "attachment", let folder = folder {
            prepare(download, destination: folder.appendingPathComponent(link.name), completion: completionHandler)
            return
        }

        requests[download]?.link = nil
        let panel = NSSavePanel()
        panel.directoryURL = folder
        panel.nameFieldStringValue = Self.safeName(suggestedFilename)
        let choose: (NSApplication.ModalResponse) -> Void = { answer in
            if answer == .OK, let path = panel.url {
                self.prepare(download, destination: path, completion: completionHandler)
            } else {
                self.requests.removeValue(forKey: download)
                completionHandler(nil)
            }
        }

        if let window = request.window, window.isVisible, !window.isMiniaturized {
            panel.beginSheetModal(for: window, completionHandler: choose)
        } else {
            panel.begin(completionHandler: choose)
        }
    }

    private func prepare(_ download: WKDownload, destination: URL, completion: (URL?) -> Void) {
        let parent = destination.deletingLastPathComponent()
        var template = Array(parent.appendingPathComponent(".pi-pocket-download-XXXXXX").path.utf8CString)
        guard var request = requests[download], mkdtemp(&template) != nil else {
            requests.removeValue(forKey: download)
            log("Could not reserve a location for the download.")
            completion(nil)
            return
        }
        let folder = URL(fileURLWithPath: String(cString: template), isDirectory: true)
        let temporary = folder.appendingPathComponent(destination.lastPathComponent)
        request.folder = folder
        request.temporary = temporary
        request.destination = destination
        requests[download] = request
        completion(temporary)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let request = requests.removeValue(forKey: download), let stage = request.temporary,
            let destination = request.destination
        else { return }
        defer { clean(request) }

        if let direct = request.link {
            // The same server can complete an authorized download after an ordinary reload or navigation.
            guard activeGeneration() == direct.generation else {
                log("Download canceled because the server connection changed.")
                return
            }
            let directory = destination.deletingLastPathComponent()
            let stem = destination.deletingPathExtension().lastPathComponent
            let suffix = destination.pathExtension.isEmpty ? "" : "." + destination.pathExtension

            for number in 1...1000 {
                let path = number == 1 ? destination : directory.appendingPathComponent("\(stem) (\(number))\(suffix)")
                // The destination must not exist, even if another download saved the same name a moment ago.
                if link(stage.path, path.path) == 0 {
                    NSWorkspace.shared.activateFileViewerSelecting([path])
                    saved()
                    return
                }
                if errno != EEXIST { break }
            }
        } else if rename(stage.path, destination.path) == 0 {
            // The Save dialog authorized replacement at this path.
            saved()
            return
        }
        log("Could not save the download.")
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let request = requests.removeValue(forKey: download) { clean(request) }
    }

    func close() {
        for (download, request) in requests {
            download.delegate = nil
            download.cancel { _ in self.clean(request) }
        }
        requests.removeAll()
    }

    private func clean(_ request: Request) {
        if let folder = request.folder { try? FileManager.default.removeItem(at: folder) }
    }
}
