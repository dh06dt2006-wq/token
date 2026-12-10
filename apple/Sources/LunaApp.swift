import SwiftUI
import UserNotifications
#if os(iOS)
import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Handoff.shared.attach() // pick up answers iOS finished while we were not running
        return true
    }

    /// iOS finished a background transfer (an answer handed over by Handoff) and woke us for it.
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        guard identifier == Handoff.sessionID else { return completionHandler() }
        Handoff.shared.backgroundCompletion = completionHandler
        Handoff.shared.attach()
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .list])
    }
}
#endif

@main
struct LunaApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    #else
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    #endif
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var lock = AppLock.shared
    @State private var wasBackground = true

    var body: some Scene {
        WindowGroup(id: "main") {
            ZStack {
                ChatWebView()
                #if os(iOS)
                    // Draw under the notch / home indicator (the page uses CSS safe-area insets),
                    // but still shrink above the keyboard.
                    .ignoresSafeArea(.container, edges: .all)
                #endif
                if lock.locked { LockView(lock: lock) }
            }
            #if os(iOS)
            .background(Color.appBackground.ignoresSafeArea())
            #else
            .frame(minWidth: 420, minHeight: 560)
            .background(OpenWindowCapture())
            #endif
            .onOpenURL { Bridge.shared.handle(url: $0) }
        }
        .onChange(of: scenePhase) { phase in
            switch phase {
            case .background:
                wasBackground = true
                lock.lockIfEnabled()
            case .active:
                if wasBackground && lock.locked { lock.unlock() }
                wasBackground = false
                Bridge.shared.collectSharedContent()
                Task { await TaskRunner.shared.runDue() }
            default:
                break
            }
        }
        #if os(iOS)
        .backgroundTask(.appRefresh(TaskRunner.refreshID)) {
            await TaskRunner.shared.runDue()
        }
        #endif
        #if os(macOS)
        .defaultSize(width: 1100, height: 760)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Cuộc trò chuyện mới") { Bridge.shared.emit("newChat") }
                    .keyboardShortcut("n")
            }
            CommandGroup(replacing: .appSettings) {
                Button("Cài đặt…") { Bridge.shared.emit("openSettings") }
                    .keyboardShortcut(",")
            }
        }
        #endif

        #if os(macOS)
        MenuBarExtra("Luna", systemImage: "sparkles") {
            MenuBarContent()
        }
        #endif
    }
}

#if os(macOS)
/// Remembers SwiftUI's openWindow action so the hotkey can re-open a closed window.
private struct OpenWindowCapture: View {
    @Environment(\.openWindow) private var openWindow
    var body: some View {
        Color.clear.onAppear { MacSupport.openWindow = openWindow }
    }
}
#endif

extension Color {
    /// Matches --bg in style.css (light #F5F4EE / dark #262624).
    static var appBackground: Color {
        #if os(iOS)
        Color(UIColor.appBackground)
        #else
        Color(NSColor.appBackground)
        #endif
    }
}

#if os(iOS)
extension UIColor {
    static let appBackground = UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0x26 / 255, green: 0x26 / 255, blue: 0x24 / 255, alpha: 1)
            : UIColor(red: 0xF5 / 255, green: 0xF4 / 255, blue: 0xEE / 255, alpha: 1)
    }
}
#else
import AppKit
extension NSColor {
    static let appBackground = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(red: 0x26 / 255, green: 0x26 / 255, blue: 0x24 / 255, alpha: 1)
            : NSColor(red: 0xF5 / 255, green: 0xF4 / 255, blue: 0xEE / 255, alpha: 1)
    }
}
#endif
