import Foundation
import WebKit

// The sign-in preview's identity check. A fetch from the page could get its answer from a service
// worker that the gateway's page installed, and WebKit has no way to skip one. So the app asks the
// network itself, with the preview's cookies for the address, the system's certificate checks, and
// no redirects. Cookies that the reply sets go back to the preview's store before the result counts.

final class PreviewIdentityRequest: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

func previewIdentityEndpoint(_ address: URL) -> URL? {
    guard var parts = URLComponents(url: address, resolvingAgainstBaseURL: false) else { return nil }
    var path = parts.percentEncodedPath
    while path.hasSuffix("/") { path.removeLast() }
    parts.percentEncodedPath = path + "/api/pocket/info"
    parts.fragment = nil
    return parts.url
}

func previewIdentityBridge(_ data: Data?, _ response: URLResponse?, endpoint: URL) -> Int? {
    guard let response = response as? HTTPURLResponse, response.statusCode == 200,
        response.url?.absoluteString == endpoint.absoluteString, response.mimeType?.lowercased() == "application/json",
        let data = data, data.count <= 16 * 1024,
        let identity = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
        identity["name"] as? String == "pi-pocket",
        let number = identity["bridge"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
        let value = Int(exactly: number.doubleValue), (0...1000).contains(value) else { return nil }
    return value
}

private func cookieKey(_ cookie: HTTPCookie) -> String { "\(cookie.name)\n\(cookie.domain)\n\(cookie.path)" }

/// Calls `done` on the main queue with the server's bridge version, or nil when the answer is not Pi Pocket's.
func fetchPreviewIdentity(_ address: URL, store: WKHTTPCookieStore, done: @escaping (Int?) -> Void) {
    store.getAllCookies { cookies in
        let configuration = URLSessionConfiguration.ephemeral
        guard let endpoint = previewIdentityEndpoint(address), let jar = configuration.httpCookieStorage else {
            return done(nil)
        }
        // The session's own in-memory cookie store picks only the cookies that apply to the endpoint.
        configuration.httpCookieAcceptPolicy = .always
        jar.cookieAcceptPolicy = .always
        for cookie in cookies { jar.setCookie(cookie) }
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.urlCache = nil
        let before = jar.cookies(for: endpoint) ?? []
        let session = URLSession(configuration: configuration, delegate: PreviewIdentityRequest(), delegateQueue: nil)
        var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.mainDocumentURL = endpoint // A top-level, same-site request: SameSite cookies apply.

        session.dataTask(with: request) { data, response, error in
            session.finishTasksAndInvalidate()
            let bridge = error == nil ? previewIdentityBridge(data, response, endpoint: endpoint) : nil
            let after = jar.cookies(for: endpoint) ?? []
            DispatchQueue.main.async {
                // A gateway can renew its session cookie in any reply. Give the preview the same cookies,
                // or the reopened page would send the old one.
                let kept = Dictionary(after.map { (cookieKey($0), $0) }, uniquingKeysWith: { $1 })
                let sent = Dictionary(before.map { (cookieKey($0), $0) }, uniquingKeysWith: { $1 })
                let synced = DispatchGroup()
                for (key, cookie) in kept where sent[key]?.value != cookie.value || sent[key]?.expiresDate != cookie.expiresDate {
                    synced.enter()
                    store.setCookie(cookie) { synced.leave() }
                }
                for (key, cookie) in sent where kept[key] == nil {
                    synced.enter()
                    store.delete(cookie) { synced.leave() }
                }
                synced.notify(queue: .main) { done(bridge) }
            }
        }.resume()
    }
}
