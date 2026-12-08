import SwiftUI
import LocalAuthentication

/// Optional Face ID / Touch ID / passcode lock, shown over the chat when the app comes back.
final class AppLock: ObservableObject {
    static let shared = AppLock()
    @Published var locked: Bool = Prefs.lockOn
    private var authenticating = false

    func lockIfEnabled() {
        if Prefs.lockOn { locked = true }
    }

    func unlock() {
        guard locked, !authenticating else { return }
        let ctx = LAContext()
        var err: NSError?
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else {
            locked = false // no passcode / biometrics set up on this device
            return
        }
        authenticating = true
        ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Mở khoá FPT Chat") { ok, _ in
            DispatchQueue.main.async {
                self.authenticating = false
                if ok { self.locked = false }
            }
        }
    }
}

struct LockView: View {
    @ObservedObject var lock: AppLock

    var body: some View {
        ZStack {
            Color.appBackground.ignoresSafeArea()
            VStack(spacing: 18) {
                Image(systemName: "lock.fill")
                    .font(.system(size: 44))
                    .foregroundColor(Color(red: 0.85, green: 0.47, blue: 0.34))
                Text("FPT Chat đã khoá").font(.title2.weight(.semibold))
                Button("Mở khoá") { lock.unlock() }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(red: 0.85, green: 0.47, blue: 0.34))
            }
        }
        .onAppear { lock.unlock() }
    }
}
