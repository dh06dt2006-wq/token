import SwiftUI

@main
struct FPTChatApp: App {
    var body: some Scene {
        WindowGroup {
            ChatWebView()
            #if os(iOS)
                // Let the web page draw under the notch / home indicator (it uses CSS safe-area insets),
                // but still shrink above the keyboard.
                .ignoresSafeArea(.container, edges: .all)
                .background(Color.appBackground.ignoresSafeArea())
            #else
                .frame(minWidth: 420, minHeight: 560)
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 1100, height: 760)
        .commands {
            CommandGroup(replacing: .newItem) {}
        }
        #endif
    }
}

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
import UIKit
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
