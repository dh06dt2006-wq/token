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

    func makeWebView() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(schemeHandler, forURLScheme: AppScheme.name)
        config.websiteDataStore = .default()
        config.userContentController.addScriptMessageHandler(WeakReplyHandler(self), contentWorld: .page, name: "native")
        #if os(iOS)
        config.allowsInlineMediaPlayback = true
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
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else {
            reply(nil, "bad message")
            return
        }
        switch action {
        case "stashBody":
            reply(schemeHandler.stash(body: body["body"] as? String ?? ""), nil)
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
            exportFile(name: body["filename"] as? String ?? "export.json", text: body["text"] as? String ?? "")
            reply(true, nil)
        default:
            reply(nil, "unknown action")
        }
    }

    private func exportFile(name: String, text: String) {
        #if os(iOS)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        do { try text.write(to: url, atomically: true, encoding: .utf8) } catch { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let pop = sheet.popoverPresentationController, let web = webView {
            pop.sourceView = web
            pop.sourceRect = CGRect(x: web.bounds.midX, y: web.bounds.midY, width: 1, height: 1)
        }
        topViewController()?.present(sheet, animated: true)
        #else
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.allowedContentTypes = [.json]
        let save = { (r: NSApplication.ModalResponse) in
            if r == .OK, let url = panel.url { try? text.write(to: url, atomically: true, encoding: .utf8) }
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
