import Foundation

/// Fallback for answers still being written when iOS is about to suspend Luna (the silent-audio
/// keep-alive did not work): the rest of the answer is asked for again as a background upload,
/// which iOS completes itself even if the app is suspended or quit. The result is kept on disk
/// until the page collects it (native "takeHandoffs") and a notification says it is ready.
enum HandoffText {
    static let continuePrompt = "Tiếp tục chính xác từ chỗ bạn vừa dừng. Không lặp lại phần đã viết, không thêm lời dẫn."

    /// The answer text that already arrived on a streamed response (OpenAI-compatible or Claude SSE).
    static func partialText(_ received: Data, anthropic: Bool) -> String {
        guard let text = String(data: received, encoding: .utf8) else { return "" }
        var out = ""
        for line in text.split(whereSeparator: \.isNewline) {
            guard line.hasPrefix("data:") else { continue }
            let payload = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            guard payload != "[DONE]", let data = payload.data(using: .utf8),
                  let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
            if anthropic {
                if json["type"] as? String == "content_block_delta",
                   let delta = json["delta"] as? [String: Any], delta["type"] as? String == "text_delta",
                   let t = delta["text"] as? String { out += t }
            } else if let choice = (json["choices"] as? [[String: Any]])?.first,
                      let delta = choice["delta"] as? [String: Any], let t = delta["content"] as? String {
                out += t
            }
        }
        return out
    }

    /// The same request, not streamed, asking the model to go on after `partial` without tools.
    static func continuationBody(original: Data, partial: String, anthropic: Bool) -> Data? {
        guard var body = (try? JSONSerialization.jsonObject(with: original)) as? [String: Any],
              var messages = body["messages"] as? [[String: Any]] else { return nil }
        let soFar = TaskRunner.stripThinking(partial)
        if !soFar.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            messages.append(["role": "assistant", "content": soFar])
            messages.append(["role": "user", "content": continuePrompt])
        }
        body["messages"] = messages
        body["stream"] = false
        if let tools = body["tools"] as? [Any], !tools.isEmpty {
            if anthropic { body["tool_choice"] = ["type": "none"] } else { body["tool_choice"] = "none" }
        }
        return try? JSONSerialization.data(withJSONObject: body)
    }

    /// Text and finish reason of a non-streamed reply.
    static func answer(_ data: Data, anthropic: Bool) -> (text: String, finish: String?, error: String?) {
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if let err = json?["error"] as? [String: Any] {
            return ("", nil, (err["message"] as? String) ?? "Lỗi không rõ")
        }
        if anthropic {
            let blocks = json?["content"] as? [[String: Any]] ?? []
            let text = blocks.filter { $0["type"] as? String == "text" }.compactMap { $0["text"] as? String }.joined()
            let stop = json?["stop_reason"] as? String
            return (text, stop == "end_turn" ? "stop" : stop == "max_tokens" ? "length" : stop, nil)
        }
        let choice = (json?["choices"] as? [[String: Any]])?.first
        let text = (choice?["message"] as? [String: Any])?["content"] as? String ?? ""
        return (TaskRunner.stripThinking(text), choice?["finish_reason"] as? String, nil)
    }
}

#if os(iOS)
final class Handoff: NSObject, URLSessionDataDelegate {
    static let shared = Handoff()
    static let sessionID = "com.local.fptchat.handoff"

    struct Result: Codable {
        let conv: String
        let node: String
        let partial: String
        let rest: String
        let finish: String?
        let error: String?
        let at: Double
    }

    private struct Meta: Codable {
        let conv: String
        let node: String
        let partial: String
        let anthropic: Bool
        let file: String
    }

    /// Set by AppDelegate when iOS relaunches us in the background for finished transfers.
    var backgroundCompletion: (() -> Void)?
    private var bodies: [Int: Data] = [:]
    private lazy var session: URLSession = {
        let cfg = URLSessionConfiguration.background(withIdentifier: Self.sessionID)
        cfg.sessionSendsLaunchEvents = true
        cfg.isDiscretionary = false
        return URLSession(configuration: cfg, delegate: self, delegateQueue: .main)
    }()
    private let dir: URL = {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("FPTChat", isDirectory: true) // same folder as tasks.json
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()
    private var resultsFile: URL { dir.appendingPathComponent("handoffs.json") }

    /// Reconnects to transfers started before the app was suspended or quit.
    func attach() { _ = session }

    /// Hand the rest of a streamed answer to iOS. `turn` is "<convId>/<nodeId>".
    func start(request: URLRequest, received: Data, turn: String) {
        guard let url = request.url, let original = request.httpBody else { return }
        let parts = turn.split(separator: "/", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return }
        let anthropic = url.path.hasSuffix("/messages")
        let partial = HandoffText.partialText(received, anthropic: anthropic)
        guard let body = HandoffText.continuationBody(original: original, partial: partial, anthropic: anthropic) else { return }
        let file = dir.appendingPathComponent("handoff-\(UUID().uuidString).json")
        do { try body.write(to: file, options: .atomic) } catch { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        for (k, v) in request.allHTTPHeaderFields ?? [:] where k.lowercased() != "accept" { req.setValue(v, forHTTPHeaderField: k) }
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let task = session.uploadTask(with: req, fromFile: file)
        let meta = Meta(conv: parts[0], node: parts[1], partial: partial, anthropic: anthropic, file: file.lastPathComponent)
        task.taskDescription = (try? JSONEncoder().encode(meta)).flatMap { String(data: $0, encoding: .utf8) }
        task.resume()
    }

    // MARK: URLSession

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        bodies[dataTask.taskIdentifier, default: Data()].append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let data = bodies.removeValue(forKey: task.taskIdentifier) ?? Data()
        guard let desc = task.taskDescription?.data(using: .utf8),
              let meta = try? JSONDecoder().decode(Meta.self, from: desc) else { return }
        try? FileManager.default.removeItem(at: dir.appendingPathComponent(meta.file))
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        let result: Result
        if let error {
            result = Result(conv: meta.conv, node: meta.node, partial: meta.partial, rest: "", finish: nil,
                            error: "Không hoàn tất được câu trả lời khi Luna ở nền: \(error.localizedDescription)", at: Date().timeIntervalSince1970 * 1000)
        } else {
            let a = HandoffText.answer(data, anthropic: meta.anthropic)
            let err = a.error.map { "HTTP \(status): \($0)" } ?? (status == 200 ? nil : "HTTP \(status)")
            result = Result(conv: meta.conv, node: meta.node, partial: meta.partial, rest: a.text, finish: a.finish,
                            error: err, at: Date().timeIntervalSince1970 * 1000)
        }
        var all = load()
        all.append(result)
        save(all)
        let snippet = result.error ?? (meta.partial + result.rest).trimmingCharacters(in: .whitespacesAndNewlines)
        Notifier.post(title: result.error == nil ? "Luna đã trả lời xong" : "Luna chưa trả lời xong", body: snippet)
        Bridge.shared.emit("handoffResults")
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async {
            let done = self.backgroundCompletion
            self.backgroundCompletion = nil
            done?()
        }
    }

    // MARK: Results for the page

    func take() -> [[String: Any]] {
        let all = load()
        if all.isEmpty { return [] }
        save([])
        return all.compactMap { r in
            (try? JSONEncoder().encode(r)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        }
    }

    private func load() -> [Result] {
        (try? Data(contentsOf: resultsFile)).flatMap { try? JSONDecoder().decode([Result].self, from: $0) } ?? []
    }

    private func save(_ all: [Result]) {
        if let data = try? JSONEncoder().encode(all) { try? data.write(to: resultsFile, options: .atomic) }
    }
}
#endif
