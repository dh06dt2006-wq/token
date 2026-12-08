import Foundation
#if os(iOS)
import UIKit
import UniformTypeIdentifiers
#else
import AppKit
#endif

/// Folders the user picked as workspaces, remembered as bookmarks so access survives restarts
/// (on iOS, folders from the Files app need security-scoped access every time).
enum WorkspaceStore {
    private static let key = "workspaceBookmarks"
    private static var all: [String: Data] {
        get { Prefs.defaults.dictionary(forKey: key) as? [String: Data] ?? [:] }
        set { Prefs.defaults.set(newValue, forKey: key) }
    }

    static func remember(_ url: URL) throws -> String {
        let data = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
        let id = UUID().uuidString
        all[id] = data
        return id
    }

    static func forget(_ id: String) { all[id] = nil }

    static func url(for id: String) throws -> URL {
        guard let data = all[id] else { throw WorkspaceError("Workspace chưa được cấp quyền trên thiết bị này") }
        var stale = false
        let url = try URL(resolvingBookmarkData: data, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
        if stale, let fresh = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) { all[id] = fresh }
        return url
    }
}

struct WorkspaceError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// list / readBytes / write / search inside a workspace — same contract as desktop/fsops.js.
enum WorkspaceFS {
    static let ignore: Set<String> = [".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".idea", ".vscode", "DerivedData", "Pods", ".DS_Store", "target"]
    static let maxBytes = 25 * 1024 * 1024

    static func run(ref: String, op: String, args: [String: Any]) throws -> Any {
        let root = try WorkspaceStore.url(for: ref)
        let scoped = root.startAccessingSecurityScopedResource()
        defer { if scoped { root.stopAccessingSecurityScopedResource() } }
        let rel = args["path"] as? String ?? "."
        switch op {
        case "list": return try list(root, rel, recursive: args["recursive"] as? Bool ?? false)
        case "readBytes":
            let url = try resolve(root, rel)
            let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            if size > maxBytes { throw WorkspaceError("File quá lớn (\(size / 1_048_576) MB)") }
            let data = try Data(contentsOf: url)
            return ["base64": data.base64EncodedString(), "size": data.count]
        case "write":
            let url = try resolve(root, rel)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = (args["base64"] as? String).flatMap { Data(base64Encoded: $0) } ?? Data((args["content"] as? String ?? "").utf8)
            try data.write(to: url, options: .atomic)
            return ["ok": true]
        case "search": return try search(root, rel, query: args["query"] as? String ?? "")
        default: throw WorkspaceError("Thao tác không hỗ trợ: \(op)")
        }
    }

    /// URL of `rel` inside `root`; refuses "..", and symlinks that point outside.
    static func resolve(_ root: URL, _ rel: String) throws -> URL {
        let parts = rel.replacingOccurrences(of: "\\", with: "/").split(separator: "/").map(String.init).filter { !$0.isEmpty && $0 != "." }
        if parts.contains("..") { throw WorkspaceError("Không được dùng '..' — đường dẫn phải nằm trong workspace") }
        let url = parts.reduce(root) { $0.appendingPathComponent($1) }
        let base = root.resolvingSymlinksInPath().standardizedFileURL.path
        let real = url.resolvingSymlinksInPath().standardizedFileURL.path
        guard real == base || real.hasPrefix(base + "/") else { throw WorkspaceError("Đường dẫn nằm ngoài workspace") }
        return url
    }

    private static func relPath(_ url: URL, from base: URL) -> String {
        let b = base.standardizedFileURL.path, p = url.standardizedFileURL.path
        return p.hasPrefix(b + "/") ? String(p.dropFirst(b.count + 1)) : url.lastPathComponent
    }

    private static func children(_ dir: URL) -> [URL] {
        let items = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isDirectoryKey, .fileSizeKey], options: [])) ?? []
        return items.filter { !ignore.contains($0.lastPathComponent) }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private static func isDir(_ url: URL) -> Bool { (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false }

    static func list(_ root: URL, _ rel: String, recursive: Bool) throws -> [String: Any] {
        let base = try resolve(root, rel)
        var entries: [[String: Any]] = []
        func walk(_ dir: URL, _ depth: Int) {
            for url in children(dir) {
                if entries.count >= 500 { return }
                if isDir(url) {
                    entries.append(["path": relPath(url, from: base), "type": "dir"])
                    if recursive && depth < 4 { walk(url, depth + 1) }
                } else {
                    let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                    entries.append(["path": relPath(url, from: base), "type": "file", "size": size])
                }
            }
        }
        walk(base, 0)
        return ["entries": entries, "truncated": entries.count >= 500]
    }

    static func search(_ root: URL, _ rel: String, query: String) throws -> [String: Any] {
        let q = query.lowercased()
        if q.isEmpty { throw WorkspaceError("Thiếu nội dung cần tìm") }
        let base = try resolve(root, rel)
        var matches: [[String: Any]] = []
        var scanned = 0
        func walk(_ dir: URL) {
            for url in children(dir) {
                if matches.count >= 100 || scanned > 5000 { return }
                if isDir(url) { walk(url); continue }
                scanned += 1
                let path = relPath(url, from: base)
                if url.lastPathComponent.lowercased().contains(q) { matches.append(["path": path, "line": 0, "text": "(tên file khớp)"]) }
                let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                guard size <= 1_000_000, let data = try? Data(contentsOf: url), !data.prefix(1000).contains(0),
                      let text = String(data: data, encoding: .utf8) else { continue }
                for (i, line) in text.components(separatedBy: "\n").enumerated() where matches.count < 100 {
                    if line.lowercased().contains(q) {
                        matches.append(["path": path, "line": i + 1, "text": String(line.trimmingCharacters(in: .whitespaces).prefix(200))])
                    }
                }
            }
        }
        walk(base)
        return ["matches": matches, "truncated": matches.count >= 100]
    }
}

/// Lets the user choose a folder: NSOpenPanel on the Mac, the Files app picker on iOS.
final class FolderPicker: NSObject {
    static let shared = FolderPicker()
    private var done: ((URL?) -> Void)?

    #if os(iOS)
    func pick(from presenter: UIViewController?, _ done: @escaping (URL?) -> Void) {
        guard let presenter else { return done(nil) }
        self.done = done
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        picker.delegate = self
        picker.allowsMultipleSelection = false
        presenter.present(picker, animated: true)
    }
    #else
    func pick(from window: NSWindow?, _ done: @escaping (URL?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.prompt = "Chọn"
        panel.message = "Chọn thư mục làm workspace"
        if let window {
            panel.beginSheetModal(for: window) { done($0 == .OK ? panel.url : nil) }
        } else {
            done(panel.runModal() == .OK ? panel.url : nil)
        }
    }
    #endif
}

#if os(iOS)
extension FolderPicker: UIDocumentPickerDelegate {
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let url = urls.first
        // Access must be started before the bookmark is created.
        let scoped = url?.startAccessingSecurityScopedResource() ?? false
        done?(url)
        if scoped { url?.stopAccessingSecurityScopedResource() }
        done = nil
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        done?(nil)
        done = nil
    }
}
#endif
