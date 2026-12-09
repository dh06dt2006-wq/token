import AppIntents

/// Siri / Shortcuts / Spotlight: "Hỏi Luna".
struct AskFPTChatIntent: AppIntent {
    static var title: LocalizedStringResource = "Hỏi Luna"
    static var description = IntentDescription("Mở Luna và gửi câu hỏi của bạn.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Câu hỏi", requestValueDialog: "Bạn muốn hỏi gì?")
    var question: String

    func perform() async throws -> some IntentResult {
        let q = question
        await MainActor.run { Bridge.shared.compose(text: q, send: true) }
        return .result()
    }
}

struct NewChatIntent: AppIntent {
    static var title: LocalizedStringResource = "Cuộc trò chuyện mới"
    static var description = IntentDescription("Mở Luna với một cuộc trò chuyện mới.")
    static var openAppWhenRun: Bool = true

    func perform() async throws -> some IntentResult {
        await MainActor.run { Bridge.shared.emit("newChat") }
        return .result()
    }
}

struct FPTChatShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskFPTChatIntent(), phrases: ["Hỏi \(.applicationName)", "Ask \(.applicationName)"])
        AppShortcut(intent: NewChatIntent(), phrases: ["Trò chuyện mới với \(.applicationName)", "New chat in \(.applicationName)"])
    }
}
