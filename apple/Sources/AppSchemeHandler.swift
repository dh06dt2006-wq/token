import Foundation
import WebKit
#if os(iOS)
import UIKit
#endif

enum AppScheme {
    static let name = "fptchat"
    static let startURL = URL(string: "fptchat://app/index.html")!
}

/// Serves the bundled web app at fptchat://app/… and proxies API calls made to
/// fptchat://app/__proxy__?u=<https url>&b=<body id> through URLSession.
/// Going through native networking means the API's CORS policy does not matter,
/// and responses are streamed back to the page chunk by chunk (for SSE streaming).
final class AppSchemeHandler: NSObject, WKURLSchemeHandler, URLSessionDataDelegate {
    private lazy var session: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 600
        cfg.timeoutIntervalForResource = 3600
        return URLSession(configuration: cfg, delegate: self, delegateQueue: .main)
    }()

    // All access happens on the main thread (WebKit calls the handler on main; session delegate queue is main).
    private var sessionTaskFor: [ObjectIdentifier: URLSessionDataTask] = [:]
    private var schemeTaskFor: [Int: WKURLSchemeTask] = [:]
    private var stashedBodies: [String: Data] = [:]
    /// Proxy tasks whose response headers were already sent to the page.
    private var answered: Set<Int> = []
    /// Response bytes not yet handed to the page. URLSession delivers many small pieces; passing each
    /// one on floods WebKit's message queue ("Too many messages … URLSchemeTaskDidReceiveData") and the
    /// page stalls, so pieces are gathered and passed on every few milliseconds instead.
    private var pending: [Int: Data] = [:]
    private var flushScheduled: Set<Int> = []
    private static let flushBytes = 64 * 1024
    private static let flushDelay: DispatchTimeInterval = .milliseconds(30)
    #if os(iOS)
    /// Extra run time asked from iOS per proxy request, so an answer that is still streaming is not
    /// cut off the moment the user locks the phone or switches apps.
    private var backgroundTasks: [Int: UIBackgroundTaskIdentifier] = [:]
    /// Answer requests (tagged X-Luna-Turn by the page): what was asked and what came back so far,
    /// so the rest can be handed to iOS (Handoff) if we are about to be suspended mid-answer.
    private var turns: [Int: (task: URLSessionDataTask, request: URLRequest, turn: String)] = [:]
    private var received: [Int: Data] = [:]
    #endif

    private func keepAlive(_ id: Int) {
        #if os(iOS)
        backgroundTasks[id] = UIApplication.shared.beginBackgroundTask(withName: "luna.stream") { [weak self] in
            // Time is up: iOS will suspend us. If this is an answer, let iOS fetch the rest of it;
            // either way the page then reports the cut connection.
            guard let self else { return }
            if let t = self.turns[id] {
                Handoff.shared.start(request: t.request, received: self.received[id] ?? Data(), turn: t.turn)
                t.task.cancel()
            }
            self.release(id)
        }
        #endif
    }

    private func release(_ id: Int) {
        #if os(iOS)
        turns.removeValue(forKey: id)
        received.removeValue(forKey: id)
        if let bg = backgroundTasks.removeValue(forKey: id), bg != .invalid { UIApplication.shared.endBackgroundTask(bg) }
        #endif
    }

    /// Request bodies are handed over by JS via a script message first, because WebKit does
    /// not reliably pass fetch() bodies to custom-scheme handlers.
    func stash(body: String) -> String {
        let id = UUID().uuidString
        stashedBodies[id] = Data(body.utf8)
        return id
    }

    // MARK: WKURLSchemeHandler

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            respond(urlSchemeTask, status: 400, text: "Bad request")
            return
        }
        if url.path == "/__proxy__" {
            startProxy(urlSchemeTask, url: url)
        } else {
            serveFile(urlSchemeTask, url: url)
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        if let task = sessionTaskFor.removeValue(forKey: ObjectIdentifier(urlSchemeTask)) {
            schemeTaskFor.removeValue(forKey: task.taskIdentifier)
            dropPending(task.taskIdentifier)
            answered.remove(task.taskIdentifier)
            release(task.taskIdentifier)
            task.cancel()
        }
    }

    // MARK: Static files

    private func serveFile(_ task: WKURLSchemeTask, url: URL) {
        guard let root = Bundle.main.resourceURL?.standardizedFileURL else {
            respond(task, status: 500, text: "No bundle")
            return
        }
        var path = url.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let fileURL = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
        guard fileURL.path.hasPrefix(root.path.hasSuffix("/") ? root.path : root.path + "/"), let data = try? Data(contentsOf: fileURL) else {
            respond(task, status: 404, text: "Not found")
            return
        }
        let headers = [
            "Content-Type": Self.mimeType(for: fileURL.pathExtension),
            "Content-Length": String(data.count),
            "Cache-Control": "no-cache",
        ]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json", "webmanifest": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        default: return "application/octet-stream"
        }
    }

    // MARK: API proxy

    private func startProxy(_ task: WKURLSchemeTask, url: URL) {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard let target = items.first(where: { $0.name == "u" })?.value,
              let targetURL = URL(string: target),
              Self.allowedTarget(targetURL)
        else {
            respond(task, status: 400, text: "Chỉ cho phép địa chỉ https:// (hoặc http://localhost cho Ollama / LM Studio)")
            return
        }
        let original = task.request
        var req = URLRequest(url: targetURL)
        req.httpMethod = original.httpMethod ?? "GET"
        for (key, value) in original.allHTTPHeaderFields ?? [:] {
            let k = key.lowercased()
            if ["authorization", "content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id",
                "x-api-key", "anthropic-version", "anthropic-beta", "anthropic-dangerous-direct-browser-access", "x-github-api-version"].contains(k) {
                req.setValue(value, forHTTPHeaderField: key)
            }
        }
        if let bodyID = items.first(where: { $0.name == "b" })?.value {
            req.httpBody = stashedBodies.removeValue(forKey: bodyID)
        } else if let body = original.httpBody {
            req.httpBody = body
        }

        let dataTask = session.dataTask(with: req)
        sessionTaskFor[ObjectIdentifier(task)] = dataTask
        schemeTaskFor[dataTask.taskIdentifier] = task
        #if os(iOS)
        // Not forwarded to the API (not in the list above): only tells us which answer this is.
        if let turn = original.value(forHTTPHeaderField: "X-Luna-Turn"), req.httpBody != nil {
            turns[dataTask.taskIdentifier] = (dataTask, req, turn)
        }
        #endif
        keepAlive(dataTask.taskIdentifier)
        dataTask.resume()
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let task = schemeTaskFor[dataTask.taskIdentifier], let pageURL = task.request.url else {
            completionHandler(.cancel)
            return
        }
        let http = response as? HTTPURLResponse
        var headers: [String: String] = [:]
        for (key, value) in http?.allHeaderFields ?? [:] {
            guard let k = key as? String, let v = value as? String else { continue }
            // URLSession already decoded the body, so these would be wrong for the page.
            if ["content-encoding", "content-length", "transfer-encoding"].contains(k.lowercased()) { continue }
            headers[k] = v
        }
        let out = HTTPURLResponse(url: pageURL, statusCode: http?.statusCode ?? 200,
                                  httpVersion: "HTTP/1.1", headerFields: headers)!
        answered.insert(dataTask.taskIdentifier)
        task.didReceive(out)
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let id = dataTask.taskIdentifier
        if schemeTaskFor[id] != nil {
            pending[id, default: Data()].append(data)
            if (pending[id]?.count ?? 0) >= Self.flushBytes {
                flush(id)
            } else if !flushScheduled.contains(id) {
                flushScheduled.insert(id)
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.flushDelay) { [weak self] in self?.flush(id) }
            }
        }
        #if os(iOS)
        if turns[dataTask.taskIdentifier] != nil { received[dataTask.taskIdentifier, default: Data()].append(data) }
        #endif
    }

    /// Hand the gathered bytes to the page in one message.
    private func flush(_ id: Int) {
        flushScheduled.remove(id)
        guard let data = pending.removeValue(forKey: id), !data.isEmpty, let task = schemeTaskFor[id] else { return }
        task.didReceive(data)
    }

    private func dropPending(_ id: Int) {
        pending.removeValue(forKey: id)
        flushScheduled.remove(id)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        release(task.taskIdentifier)
        flush(task.taskIdentifier) // the last bytes go before the end
        dropPending(task.taskIdentifier)
        guard let schemeTask = schemeTaskFor.removeValue(forKey: task.taskIdentifier) else { return }
        sessionTaskFor.removeValue(forKey: ObjectIdentifier(schemeTask))
        let hadAnswer = answered.remove(task.taskIdentifier) != nil
        if let error {
            // Before any answer, report why as an HTTP error: WebKit would only say "Load failed".
            if !hadAnswer, (error as? URLError)?.code != .cancelled {
                let host = task.originalRequest?.url?.host ?? "API"
                let body = ["error": ["message": Self.explain(error, host: host)]]
                let data = (try? JSONSerialization.data(withJSONObject: body)) ?? Data()
                let url = schemeTask.request.url ?? AppScheme.startURL
                schemeTask.didReceive(HTTPURLResponse(url: url, statusCode: 502, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json; charset=utf-8"])!)
                schemeTask.didReceive(data)
                schemeTask.didFinish()
            } else {
                schemeTask.didFailWithError(error)
            }
        } else {
            schemeTask.didFinish()
        }
    }

    // MARK: Helpers

    /// Why a request failed, in words the user (and the model) can act on.
    static func explain(_ error: Error, host: String) -> String {
        let tls: [URLError.Code] = [.secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasUnknownRoot,
                                    .serverCertificateNotYetValid, .serverCertificateHasBadDate, .clientCertificateRejected]
        if let code = (error as? URLError)?.code, tls.contains(code) {
            return "Không mở được kết nối bảo mật tới \(host): chứng chỉ của trang không hợp lệ hoặc đã bị mạng bạn đang dùng "
                + "(tường lửa công ty/trường, Wi-Fi công cộng) thay thế — thường là mạng đang chặn trang này. "
                + "Thử mạng khác (ví dụ 4G) hoặc hỏi quản trị mạng."
        }
        return "Không kết nối được tới \(host): \(error.localizedDescription)"
    }

    /// https anywhere; plain http only to this device (Ollama, LM Studio).
    static func allowedTarget(_ url: URL) -> Bool {
        switch url.scheme?.lowercased() {
        case "https": return true
        case "http": return ["localhost", "127.0.0.1", "::1"].contains(url.host?.lowercased() ?? "")
        default: return false
        }
    }

    private func respond(_ task: WKURLSchemeTask, status: Int, text: String) {
        let url = task.request.url ?? AppScheme.startURL
        let headers = ["Content-Type": "text/plain; charset=utf-8"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(Data(text.utf8))
        task.didFinish()
    }
}
