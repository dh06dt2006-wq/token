import Foundation
import UserNotifications
#if os(iOS)
import BackgroundTasks
#endif

enum Notifier {
    static func requestAuthorization() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    static func post(title: String, body: String, id: String = UUID().uuidString) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = String(body.prefix(240))
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
    }
}

/// Runs scheduled tasks natively so they work while the page isn't running:
/// macOS: a 60 s timer while the app is open (including menu-bar only).
/// iOS: BGAppRefreshTask (iOS decides when) + reminders at the exact time + a catch-up run
/// whenever the app becomes active. Results are queued until the page collects them.
final class TaskRunner {
    static let shared = TaskRunner()
    static let refreshID = "com.local.fptchat.refresh"

    struct NativeTask: Codable {
        let id: String
        let name: String
        let model: String
        let times: [Double] // ms since 1970, computed by JS
        let messages: [[String: String]]
    }

    private struct State: Codable {
        var tasks: [NativeTask] = []
        var lastRun: [String: Double] = [:]
        var results: [Result] = []
    }

    struct Result: Codable {
        let taskId: String
        let at: Double
        let content: String
        let error: String?
    }

    private var state = State()
    private var running = false
    private let file: URL = {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("FPTChat", isDirectory: true) // old name kept: existing task data lives here
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("tasks.json")
    }()

    init() {
        if let data = try? Data(contentsOf: file), let s = try? JSONDecoder().decode(State.self, from: data) { state = s }
    }

    private func save() {
        if let data = try? JSONEncoder().encode(state) { try? data.write(to: file, options: .atomic) }
    }

    // MARK: JS bridge

    func sync(_ raw: Any) {
        guard let data = try? JSONSerialization.data(withJSONObject: raw),
              let tasks = try? JSONDecoder().decode([NativeTask].self, from: data) else { return }
        state.tasks = tasks
        state.lastRun = state.lastRun.filter { id, _ in tasks.contains { $0.id == id } }
        save()
        if !tasks.isEmpty { Notifier.requestAuthorization() }
        scheduleReminders()
        scheduleRefresh()
    }

    func takeResults() -> [[String: Any]] {
        let out = state.results.map { r -> [String: Any] in
            var d: [String: Any] = ["taskId": r.taskId, "at": r.at, "content": r.content]
            if let e = r.error { d["error"] = e }
            return d
        }
        state.results.removeAll()
        save()
        return out
    }

    // MARK: Running

    func runDue() async {
        if running { return }
        running = true
        defer { running = false }
        let now = Date().timeIntervalSince1970 * 1000
        var ran = false
        for task in state.tasks {
            let last = state.lastRun[task.id] ?? 0
            guard let due = task.times.filter({ $0 <= now && $0 > last }).max() else { continue }
            state.lastRun[task.id] = due
            save()
            let (content, error) = await complete(task)
            state.results.append(Result(taskId: task.id, at: due, content: content, error: error))
            save()
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [reminderID(task.id, due)])
            Notifier.post(title: "⏰ " + task.name, body: error.map { "Lỗi: " + $0 } ?? content)
            ran = true
        }
        if ran { DispatchQueue.main.async { Bridge.shared.broadcast("taskResults") } }
        scheduleRefresh()
    }

    /// Which source a model key belongs to: "p_xxxx:model" is an extra source, anything else the main one.
    private func route(_ model: String) -> (base: String, key: String?, kind: String, model: String) {
        if let r = model.range(of: "^p_[a-z0-9]+:", options: .regularExpression) {
            let pid = String(model[model.startIndex..<model.index(before: r.upperBound)])
            let providers = Prefs.defaults.string(forKey: "providers")
                .flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [[String: Any]] } ?? []
            if let p = providers.first(where: { $0["id"] as? String == pid }), let base = p["baseUrl"] as? String {
                let keys = Keychain.get("providerKeys")
                    .flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: String] } ?? [:]
                return (base, keys[pid], (p["kind"] as? String) ?? "openai", String(model[r.upperBound...]))
            }
        }
        let base = Prefs.baseURL
        return (base, Keychain.get("apiKey"), base.contains("anthropic.com") ? "anthropic" : "openai", model)
    }

    private func complete(_ task: NativeTask) async -> (String, String?) {
        let allowed = Prefs.defaults.stringArray(forKey: "allowedModels") ?? []
        if !allowed.isEmpty && !allowed.contains(task.model) { return ("", "Model “\(task.model)” không nằm trong danh sách được phép") }
        let src = route(task.model)
        let local = src.base.hasPrefix("http://localhost") || src.base.hasPrefix("http://127.0.0.1")
        let key = src.key ?? ""
        if key.isEmpty && !local { return ("", "Chưa có API key") }
        let anthropic = src.kind == "anthropic"
        let base = src.base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: base + (anthropic ? "/messages" : "/chat/completions")) else { return ("", "Base URL không hợp lệ") }
        var req = URLRequest(url: url, timeoutInterval: 120)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any]
        if anthropic {
            req.setValue(key, forHTTPHeaderField: "x-api-key")
            req.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
            let system = task.messages.filter { $0["role"] == "system" }.compactMap { $0["content"] }.joined(separator: "\n\n")
            var b: [String: Any] = ["model": src.model, "max_tokens": 16000, "messages": task.messages.filter { $0["role"] != "system" }]
            if !system.isEmpty { b["system"] = system }
            body = b
        } else {
            if !key.isEmpty { req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
            body = ["model": src.model, "messages": task.messages, "stream": false]
        }
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            guard status == 200 else {
                let msg = ((json?["error"] as? [String: Any])?["message"] as? String) ?? String(data: data, encoding: .utf8) ?? ""
                return ("", "HTTP \(status): \(msg.prefix(300))")
            }
            if anthropic {
                let blocks = json?["content"] as? [[String: Any]] ?? []
                let text = blocks.filter { $0["type"] as? String == "text" }.compactMap { $0["text"] as? String }.joined()
                return (text, nil)
            }
            let choice = (json?["choices"] as? [[String: Any]])?.first
            let text = (choice?["message"] as? [String: Any])?["content"] as? String ?? ""
            return (Self.stripThinking(text), nil)
        } catch {
            return ("", error.localizedDescription)
        }
    }

    static func stripThinking(_ s: String) -> String {
        guard let r = s.range(of: "</think>") else { return s }
        return String(s[r.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: Scheduling

    private func reminderID(_ id: String, _ t: Double) -> String { "task-\(id)-\(Int(t))" }

    /// iOS can't promise to run on time in the background, so remind the user at the exact time.
    private func scheduleReminders() {
        #if os(iOS)
        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { pending in
            center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier).filter { $0.hasPrefix("task-") })
            let now = Date().timeIntervalSince1970 * 1000
            let upcoming = self.state.tasks
                .flatMap { t in t.times.filter { $0 > now }.prefix(10).map { (t, $0) } }
                .sorted { $0.1 < $1.1 }
                .prefix(40) // iOS keeps at most 64 pending notifications
            for (task, time) in upcoming {
                let content = UNMutableNotificationContent()
                content.title = "⏰ " + task.name
                content.body = "Đến giờ chạy tác vụ — chạm để mở Luna và xem kết quả."
                content.sound = .default
                let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, (time - now) / 1000), repeats: false)
                center.add(UNNotificationRequest(identifier: self.reminderID(task.id, time), content: content, trigger: trigger))
            }
        }
        #endif
    }

    func scheduleRefresh() {
        #if os(iOS)
        let now = Date().timeIntervalSince1970 * 1000
        let next = state.tasks.flatMap { t in t.times.filter { $0 > (state.lastRun[t.id] ?? 0) } }.min()
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.refreshID)
        guard let next else { return }
        let req = BGAppRefreshTaskRequest(identifier: Self.refreshID)
        req.earliestBeginDate = Date(timeIntervalSince1970: max(next, now) / 1000)
        try? BGTaskScheduler.shared.submit(req)
        #endif
    }
}
