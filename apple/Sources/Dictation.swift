import Foundation
import Speech
import AVFoundation

/// Speech-to-text with Apple's on-device/online recognizer (Vietnamese by default).
/// WKWebView has no Web Speech API, so the page asks the native side to dictate.
final class Dictation {
    static let shared = Dictation()

    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var onEnd: (() -> Void)?
    private var session = 0

    var isRunning: Bool { task != nil }

    func start(onText: @escaping (String, Bool) -> Void, onEnd: @escaping () -> Void, completion: @escaping (Bool, String?) -> Void) {
        if isRunning { stop() }
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else { return completion(false, "Chưa cấp quyền Nhận dạng giọng nói (Cài đặt → Quyền riêng tư).") }
                Self.requestMicrophone { granted in
                    guard granted else { return completion(false, "Chưa cấp quyền Micro.") }
                    do {
                        try self.begin(onText: onText, onEnd: onEnd)
                        completion(true, nil)
                    } catch {
                        completion(false, error.localizedDescription)
                    }
                }
            }
        }
    }

    private static func requestMicrophone(_ done: @escaping (Bool) -> Void) {
        #if os(iOS)
        AVAudioSession.sharedInstance().requestRecordPermission { ok in DispatchQueue.main.async { done(ok) } }
        #else
        AVCaptureDevice.requestAccess(for: .audio) { ok in DispatchQueue.main.async { done(ok) } }
        #endif
    }

    private func begin(onText: @escaping (String, Bool) -> Void, onEnd: @escaping () -> Void) throws {
        let locale = Locale(identifier: Locale.preferredLanguages.first?.hasPrefix("vi") == false && Locale.preferredLanguages.first?.hasPrefix("en") == true ? "en-US" : "vi-VN")
        guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer(), recognizer.isAvailable else {
            throw NSError(domain: "Dictation", code: 1, userInfo: [NSLocalizedDescriptionKey: "Nhận dạng giọng nói hiện không khả dụng."])
        }
        #if os(iOS)
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
        try audio.setActive(true, options: .notifyOthersOnDeactivation)
        #endif
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        request = req
        self.onEnd = onEnd
        session += 1

        let input = engine.inputNode
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in req.append(buffer) }
        engine.prepare()
        try engine.start()

        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            DispatchQueue.main.async {
                if let result { onText(result.bestTranscription.formattedString, result.isFinal) }
                if error != nil || result?.isFinal == true { self?.finish() }
            }
        }
    }

    /// Stop listening; the recognizer then delivers its final result and calls finish().
    func stop() {
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        let current = session
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in // safety net
            if self?.session == current { self?.finish() }
        }
    }

    private func finish() {
        guard task != nil || request != nil else { return }
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        task?.cancel()
        task = nil
        request = nil
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
        let end = onEnd
        onEnd = nil
        end?()
    }
}
