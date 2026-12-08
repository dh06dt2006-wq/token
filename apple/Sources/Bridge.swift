import Foundation
import WebKit

/// Small helpers shared by the native side. Everything here runs on the main thread.
enum Prefs {
    static let defaults = UserDefaults.standard
    static var baseURL: String { defaults.string(forKey: "baseUrl").flatMap { $0.isEmpty ? nil : $0 } ?? "https://token-api.fpt.ai/v1" }
    static var lockOn: Bool { defaults.bool(forKey: "lockOn") }
    static var hapticsOn: Bool { defaults.object(forKey: "haptics") as? Bool ?? true }
}

/// Native → JS events (window.__native.emit) and content handed to the page from Siri,
/// Shortcuts, the Share Extension or URLs, buffered until the page says it's ready.
final class Bridge {
    static let shared = Bridge()

    private final class Weak { weak var value: WebCoordinator?; init(_ v: WebCoordinator) { value = v } }
    private var coordinators: [Weak] = []
    private var pending: [(String, [String: Any])] = []

    private var live: [WebCoordinator] {
        coordinators = coordinators.filter { $0.value != nil }
        return coordinators.compactMap { $0.value }
    }
    private var ready: [WebCoordinator] { live.filter { $0.isReady } }

    func register(_ c: WebCoordinator) { coordinators.append(Weak(c)) }

    /// Called when a page finished booting (JS sent "ready").
    func pageReady(_ c: WebCoordinator) {
        c.isReady = true
        collectSharedContent()
        let queued = pending
        pending.removeAll()
        for (name, payload) in queued { emit(name, payload) }
    }

    /// Send an event to the frontmost page, or queue it until a page is ready.
    func emit(_ name: String, _ payload: [String: Any] = [:]) {
        guard let target = ready.last else {
            pending.append((name, payload))
            return
        }
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        target.webView?.evaluateJavaScript("window.__native && window.__native.emit(\"\(name)\", \(json))")
    }

    /// Broadcast to every open page (e.g. "new task results").
    func broadcast(_ name: String) {
        for c in ready { c.webView?.evaluateJavaScript("window.__native && window.__native.emit(\"\(name)\", {})") }
    }

    func compose(text: String, images: [String] = [], send: Bool = false) {
        emit("compose", ["text": text, "images": images, "send": send])
    }

    /// Text/images saved by the Share Extension in the shared App Group container.
    func collectSharedContent() {
        if let shared = SharedStore.takeCompose() {
            compose(text: shared.text, images: shared.images, send: false)
        }
    }

    /// fptchat-app://ask?q=…  ·  fptchat-app://new
    func handle(url: URL) {
        guard url.scheme == "fptchat-app" else { return }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let q = items.first { $0.name == "q" }?.value ?? ""
        // Any web page can open a fptchat-app:// link, so a link only fills in the box: the user
        // decides whether to send (send=1 is ignored on purpose). Siri/Shortcuts may still send.
        switch url.host {
        case "ask": compose(text: String(q.prefix(20_000)), send: false)
        default: emit("newChat")
        }
    }
}
