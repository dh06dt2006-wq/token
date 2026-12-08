import Foundation

/// Hand-off between the Share Extension and the app through the App Group container.
enum SharedStore {
    static let groupID = "group.com.local.fptchat"

    struct Compose: Codable {
        var text: String
        var images: [String] // data: URLs (JPEG)
        var at: Double
    }

    private static var fileURL: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupID)?.appendingPathComponent("compose.json")
    }

    @discardableResult
    static func putCompose(text: String, images: [String]) -> Bool {
        guard let url = fileURL, let data = try? JSONEncoder().encode(Compose(text: text, images: images, at: Date().timeIntervalSince1970)) else { return false }
        return (try? data.write(to: url, options: .atomic)) != nil
    }

    static func takeCompose() -> Compose? {
        guard let url = fileURL, let data = try? Data(contentsOf: url) else { return nil }
        try? FileManager.default.removeItem(at: url)
        guard let c = try? JSONDecoder().decode(Compose.self, from: data), Date().timeIntervalSince1970 - c.at < 3600 else { return nil }
        return c
    }
}
