import UIKit
import UniformTypeIdentifiers

/// "Share → FPT Chat": collects text, links and images and leaves them in the App Group
/// container; the app picks them up (as a new chat draft) the next time it becomes active.
final class ShareViewController: UIViewController {
    private let label = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        label.text = "Đang gửi tới FPT Chat…"
        label.numberOfLines = 0
        label.textAlignment = .center
        label.font = .preferredFont(forTextStyle: .headline)
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            label.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 24),
            label.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -24),
        ])
        Task { await collect() }
    }

    private func load(_ provider: NSItemProvider, _ type: UTType) async -> NSSecureCoding? {
        await withCheckedContinuation { cont in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, _ in cont.resume(returning: item) }
        }
    }

    private func jpegDataURL(_ image: UIImage) -> String? {
        let maxSide: CGFloat = 1280
        let scale = min(1, maxSide / max(image.size.width, image.size.height))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let resized = UIGraphicsImageRenderer(size: size).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        return resized.jpegData(compressionQuality: 0.82).map { "data:image/jpeg;base64," + $0.base64EncodedString() }
    }

    private func collect() async {
        var texts: [String] = []
        var images: [String] = []
        for item in (extensionContext?.inputItems as? [NSExtensionItem]) ?? [] {
            if let t = item.attributedContentText?.string, !t.isEmpty { texts.append(t) }
            for p in item.attachments ?? [] {
                if p.hasItemConformingToTypeIdentifier(UTType.image.identifier), images.count < 4 {
                    let obj = await load(p, .image)
                    var img: UIImage?
                    if let i = obj as? UIImage { img = i }
                    else if let u = obj as? URL, let d = try? Data(contentsOf: u) { img = UIImage(data: d) }
                    else if let d = obj as? Data { img = UIImage(data: d) }
                    if let img, let s = jpegDataURL(img) { images.append(s) }
                } else if p.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if let u = await load(p, .url) as? URL { texts.append(u.absoluteString) }
                } else if p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    if let s = await load(p, .plainText) as? String { texts.append(s) }
                }
            }
        }
        var seen = Set<String>()
        let text = texts.filter { seen.insert($0).inserted }.joined(separator: "\n\n")
        let ok = SharedStore.putCompose(text: text, images: images)
        await MainActor.run {
            label.text = ok ? "✅ Đã gửi tới FPT Chat.\nMở app FPT Chat để tiếp tục." : "Không chia sẻ được: thiếu App Group (xem README)."
        }
        try? await Task.sleep(nanoseconds: 1_300_000_000)
        await MainActor.run { extensionContext?.completeRequest(returningItems: nil) }
    }
}
