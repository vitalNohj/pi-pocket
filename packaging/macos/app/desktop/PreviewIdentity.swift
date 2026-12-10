import Foundation

// The sign-in preview's identity check. A fetch from the page could get its answer from a service
// worker that the gateway's page installed, and WebKit has no way to skip one. So the app asks the
// network itself, with this web view's cookies for the address, the system's certificate checks,
// and no redirects.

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

/// Calls `done` on the main queue with the server's bridge version, or nil when the answer is not Pi Pocket's.
func fetchPreviewIdentity(_ address: URL, cookies: [HTTPCookie], done: @escaping (Int?) -> Void) {
    let configuration = URLSessionConfiguration.ephemeral
    guard let endpoint = previewIdentityEndpoint(address), let jar = configuration.httpCookieStorage else {
        return DispatchQueue.main.async { done(nil) }
    }
    // The session's own in-memory cookie store picks only the cookies that apply to the endpoint.
    configuration.httpCookieAcceptPolicy = .always
    jar.cookieAcceptPolicy = .always
    for cookie in cookies { jar.setCookie(cookie) }
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.urlCache = nil
    let session = URLSession(configuration: configuration, delegate: PreviewIdentityRequest(), delegateQueue: nil)
    var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.mainDocumentURL = endpoint // A top-level, same-site request: SameSite cookies apply.

    session.dataTask(with: request) { data, response, error in
        session.finishTasksAndInvalidate()
        var bridge: Int?
        if error == nil, let response = response as? HTTPURLResponse, response.statusCode == 200,
            response.url?.absoluteString == endpoint.absoluteString, response.mimeType?.lowercased() == "application/json",
            let data = data, data.count <= 16 * 1024,
            let identity = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            identity["name"] as? String == "pi-pocket",
            let number = identity["bridge"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
            let value = Int(exactly: number.doubleValue), (0...1000).contains(value) {
            bridge = value
        }
        DispatchQueue.main.async { done(bridge) }
    }.resume()
}
