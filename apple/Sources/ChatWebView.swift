import SwiftUI
import WebKit
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
#else
import AppKit
#endif

#if os(iOS)
struct ChatWebView: UIViewRepresentable {
    func makeCoordinator() -> WebCoordinator { WebCoordinator() }
    func makeUIView(context: Context) -> WKWebView { context.coordinator.makeWebView() }
    func updateUIView(_ webView: WKWebView, context: Context) {}
}
#else
struct ChatWebView: NSViewRepresentable {
    func makeCoordinator() -> WebCoordinator { WebCoordinator() }
    func makeNSView(context: Context) -> WKWebView { context.coordinator.makeWebView() }
    func updateNSView(_ webView: WKWebView, context: Context) {}
}
#endif

/// Avoids the retain cycle WKUserContentController -> handler -> web view.
private final class WeakReplyHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: WebCoordinator?
    init(_ target: WebCoordinator) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let target else { replyHandler(nil, "gone"); return }
        target.handle(message, reply: replyHandler)
    }
}

final class WebCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
    let schemeHandler = AppSchemeHandler()
    weak var webView: WKWebView?
    var isReady = false

    override init() {
        super.init()
        Bridge.shared.register(self)
    }

    func makeWebView() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(schemeHandler, forURLScheme: AppScheme.name)
        config.websiteDataStore = .default()
        config.userContentController.addScriptMessageHandler(WeakReplyHandler(self), contentWorld: .page, name: "native")
        #if os(iOS)
        config.allowsInlineMediaPlayback = true
        // The silent keep-alive sound (js/features/background.js) may start without a tap.
        config.mediaTypesRequiringUserActionForPlayback = []
        #endif

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = false
        #if os(iOS)
        web.isOpaque = false
        web.backgroundColor = .appBackground
        web.scrollView.backgroundColor = .appBackground
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        #endif
        if #available(iOS 16.4, macOS 13.3, *) {
            web.isInspectable = true // Safari ▸ Develop menu, handy for debugging
        }
        web.load(URLRequest(url: AppScheme.startURL))
        webView = web
        return web
    }

    // MARK: Messages from JS: window.webkit.messageHandlers.native.postMessage({action, …})

    func handle(_ message: WKScriptMessage, reply: @escaping (Any?, String?) -> Void) {
        // Only the app's own top-level page may use the bridge: never an artifact preview, the code
        // runner or any other frame (they could read the API key or change the API address).
        let frame = message.frameInfo
        guard frame.isMainFrame, frame.securityOrigin.protocol == AppScheme.name, frame.securityOrigin.host == "app" else {
            reply(nil, "not allowed")
            return
        }
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else {
            reply(nil, "bad message")
            return
        }
        switch action {
        case "stashBody":
            reply(schemeHandler.stash(body: body["body"] as? String ?? ""), nil)
        case "ready":
            Bridge.shared.pageReady(self)
            reply(true, nil)
        case "copy":
            let text = body["text"] as? String ?? ""
            #if os(iOS)
            UIPasteboard.general.string = text
            #else
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            #endif
            reply(true, nil)
        case "export":
            let data = (body["base64"] as? String).flatMap { Data(base64Encoded: $0) } ?? Data((body["text"] as? String ?? "").utf8)
            exportFile(name: body["filename"] as? String ?? "export.json", data: data)
            reply(true, nil)
        case "getSecret":
            reply(Keychain.get(body["name"] as? String ?? "") ?? NSNull(), nil)
        case "setSecret":
            Keychain.set(body["name"] as? String ?? "", body["value"] as? String)
            reply(true, nil)
        case "syncConfig":
            if let v = body["baseUrl"] as? String { Prefs.defaults.set(v, forKey: "baseUrl") }
            if let v = body["lockOn"] as? Bool { Prefs.defaults.set(v, forKey: "lockOn") }
            if let v = body["haptics"] as? Bool { Prefs.defaults.set(v, forKey: "haptics") }
            if let v = body["allowedModels"] as? [String] { Prefs.defaults.set(v, forKey: "allowedModels") }
            if let v = body["providersJSON"] as? String { Prefs.defaults.set(v, forKey: "providers") }
            reply(true, nil)
        case "haptic":
            haptic(body["kind"] as? String ?? "light")
            reply(true, nil)
        case "notify":
            Notifier.requestAuthorization()
            Notifier.post(title: body["title"] as? String ?? "Luna", body: body["body"] as? String ?? "")
            reply(true, nil)
        case "print":
            printPage()
            reply(true, nil)
        case "dictateStart":
            Dictation.shared.start(
                lang: body["lang"] as? String ?? "vi-VN",
                onText: { [weak self] text, final in self?.emit("dictation", ["text": text, "final": final]) },
                onEnd: { [weak self] in self?.emit("dictationEnd", [:]) },
                completion: { ok, error in reply(ok, error) })
        case "dictateStop":
            Dictation.shared.stop()
            reply(true, nil)
        case "syncTasks":
            TaskRunner.shared.sync(body["tasks"] ?? [])
            Task { await TaskRunner.shared.runDue() }
            reply(true, nil)
        case "takeResults":
            reply(TaskRunner.shared.takeResults(), nil)
        case "fsPick":
            let finish: (URL?) -> Void = { url in
                guard let url else { return reply(NSNull(), nil) }
                do {
                    let ref = try WorkspaceStore.remember(url)
                    reply(["ref": ref, "name": url.lastPathComponent, "path": url.path], nil)
                } catch {
                    reply(nil, error.localizedDescription)
                }
            }
            #if os(iOS)
            FolderPicker.shared.pick(from: topViewController(), finish)
            #else
            FolderPicker.shared.pick(from: webView?.window, finish)
            #endif
        case "fsForget":
            WorkspaceStore.forget(body["ref"] as? String ?? "")
            reply(true, nil)
        case "fs":
            let ref = body["ref"] as? String ?? "", op = body["op"] as? String ?? ""
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let result = try WorkspaceFS.run(ref: ref, op: op, args: body)
                    DispatchQueue.main.async { reply(result, nil) }
                } catch {
                    DispatchQueue.main.async { reply(nil, error.localizedDescription) }
                }
            }
        case "keepAwake":
            #if os(iOS)
            KeepAwake.set(body["on"] as? Bool ?? false)
            #endif
            reply(true, nil)
        case "takeHandoffs":
            #if os(iOS)
            reply(Handoff.shared.take(), nil)
            #else
            reply([], nil)
            #endif
        case "toggleLoginItem":
            #if os(macOS)
            reply(MacSupport.toggleLoginItem(), nil)
            #else
            reply(false, nil)
            #endif
        default:
            reply(nil, "unknown action")
        }
    }

    /// Event to this page only (dictation belongs to the page that started it).
    private func emit(_ name: String, _ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload), let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.__native && window.__native.emit(\"\(name)\", \(json))")
    }

    private func haptic(_ kind: String) {
        #if os(iOS)
        guard Prefs.hapticsOn else { return }
        switch kind {
        case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
        default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
        #endif
    }

    private func printPage() {
        guard let web = webView else { return }
        #if os(iOS)
        let pc = UIPrintInteractionController.shared
        pc.printFormatter = web.viewPrintFormatter()
        pc.present(animated: true)
        #else
        let op = web.printOperation(with: NSPrintInfo.shared)
        op.view?.frame = web.bounds
        if let window = web.window {
            op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
        } else {
            op.run()
        }
        #endif
    }

    private func exportFile(name: String, data: Data) {
        #if os(iOS)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        do { try data.write(to: url, options: .atomic) } catch { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let pop = sheet.popoverPresentationController, let web = webView {
            pop.sourceView = web
            pop.sourceRect = CGRect(x: web.bounds.midX, y: web.bounds.midY, width: 1, height: 1)
        }
        topViewController()?.present(sheet, animated: true)
        #else
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        if let type = UTType(filenameExtension: (name as NSString).pathExtension) { panel.allowedContentTypes = [type] }
        let save = { (r: NSApplication.ModalResponse) in
            if r == .OK, let url = panel.url { try? data.write(to: url, options: .atomic) }
        }
        if let window = webView?.window { panel.beginSheetModal(for: window, completionHandler: save) } else { save(panel.runModal()) }
        #endif
    }

    // MARK: Navigation: keep the app inside fptchat://, open everything else in the browser

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased() else {
            decisionHandler(.cancel)
            return
        }
        if scheme == AppScheme.name || scheme == "about" || scheme == "blob" || scheme == "data" {
            decisionHandler(.allow)
        } else if !(navigationAction.targetFrame?.isMainFrame ?? true) && navigationAction.navigationType != .linkActivated {
            // A preview frame sending itself to a web address (location = "https://…?data") is a way to
            // leak data: refuse it. A link the user actually clicked still opens in the browser.
            decisionHandler(.cancel)
        } else {
            openExternally(url)
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { openExternally(url) }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.load(URLRequest(url: AppScheme.startURL))
    }

    private func openExternally(_ url: URL) {
        guard let s = url.scheme?.lowercased(), ["http", "https", "mailto", "tel"].contains(s) else { return }
        #if os(iOS)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
    }

    // MARK: alert() / confirm() / <input type=file> — WKWebView shows nothing unless we implement these

    #if os(iOS)
    private func topViewController() -> UIViewController? {
        var vc = webView?.window?.rootViewController
        while let presented = vc?.presentedViewController { vc = presented }
        return vc
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        guard let vc = topViewController() else { completionHandler(); return }
        vc.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Huỷ", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .destructive) { _ in completionHandler(true) })
        guard let vc = topViewController() else { completionHandler(false); return }
        vc.present(alert, animated: true)
    }
    #else
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        if let window = webView.window {
            alert.beginSheetModal(for: window) { _ in completionHandler() }
        } else {
            alert.runModal()
            completionHandler()
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Huỷ")
        if let window = webView.window {
            alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.allowedContentTypes = [.image]
        if let window = webView.window {
            panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
        } else {
            completionHandler(panel.runModal() == .OK ? panel.urls : nil)
        }
    }
    #endif
}
