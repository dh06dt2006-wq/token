#if os(macOS)
import AppKit
import SwiftUI
import Carbon.HIToolbox
import ServiceManagement
import UserNotifications

/// macOS extras: menu bar item, global ⌥Space "quick ask" hotkey, launch at login.
enum MacSupport {
    static var openWindow: OpenWindowAction?

    /// Bring the chat window to front (re-creating it if it was closed).
    static func showMain() {
        NSApp.activate(ignoringOtherApps: true)
        if let w = NSApp.windows.first(where: { $0.canBecomeMain && !($0 is NSPanel) }) {
            if w.isMiniaturized { w.deminiaturize(nil) }
            w.makeKeyAndOrderFront(nil)
        } else {
            openWindow?(id: "main")
        }
    }

    static func quickAsk() {
        showMain()
        Bridge.shared.emit("newChat")
    }

    /// Returns the new state.
    static func toggleLoginItem() -> Bool {
        let svc = SMAppService.mainApp
        do {
            if svc.status == .enabled { try svc.unregister() } else { try svc.register() }
        } catch {
            NSLog("Login item: \(error)")
        }
        return svc.status == .enabled
    }
}

/// Global hotkey via Carbon (works without Accessibility permission).
final class HotKey {
    static let shared = HotKey()
    private var ref: EventHotKeyRef?
    var handler: (() -> Void)?

    func register(keyCode: Int = kVK_Space, modifiers: Int = optionKey, handler: @escaping () -> Void) {
        self.handler = handler
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
            DispatchQueue.main.async { HotKey.shared.handler?() }
            return noErr
        }, 1, &spec, nil, nil)
        let id = EventHotKeyID(signature: OSType(0x4650_5443), id: 1) // "FPTC"
        RegisterEventHotKey(UInt32(keyCode), UInt32(modifiers), id, GetApplicationEventTarget(), 0, &ref)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private var timer: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = self
        HotKey.shared.register { MacSupport.quickAsk() }
        // Scheduled tasks: check every minute while the app runs (also when only the menu bar item is left).
        timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in
            Task { await TaskRunner.shared.runDue() }
        }
        Task { await TaskRunner.shared.runDue() }
    }

    /// Keep running in the menu bar so scheduled tasks still fire after the window is closed.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .list])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        MacSupport.showMain()
        completionHandler()
    }
}

struct MenuBarContent: View {
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        Button("Cuộc trò chuyện mới") {
            MacSupport.openWindow = openWindow
            MacSupport.quickAsk()
        }
        .keyboardShortcut(.space, modifiers: .option)
        Button("Mở FPT Chat") {
            MacSupport.openWindow = openWindow
            MacSupport.showMain()
        }
        Button("Cài đặt…") {
            MacSupport.openWindow = openWindow
            MacSupport.showMain()
            Bridge.shared.emit("openSettings")
        }
        Divider()
        Button("Thoát FPT Chat") { NSApp.terminate(nil) }
            .keyboardShortcut("q")
    }
}
#endif
