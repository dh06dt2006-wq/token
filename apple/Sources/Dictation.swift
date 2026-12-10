import Foundation
import Speech
import AVFoundation

/// Speech-to-text with Apple's recognizer, in the language chosen in the app's settings
/// (Vietnamese by default, whatever the phone's own language is).
/// WKWebView has no Web Speech API, so the page asks the native side to dictate.
final class Dictation {
    static let shared = Dictation()

    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var onEnd: (() -> Void)?
    private var session = 0

    var isRunning: Bool { task != nil }

    func start(lang: String = "vi-VN", onText: @escaping (String, Bool) -> Void, onEnd: @escaping () -> Void, completion: @escaping (Bool, String?) -> Void) {
        if isRunning { stop() }
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else { return completion(false, "Chưa cấp quyền Nhận dạng giọng nói (Cài đặt → Quyền riêng tư).") }
                Self.requestMicrophone { granted in
                    guard granted else { return completion(false, "Chưa cấp quyền Micro.") }
                    do {
                        try self.begin(lang: lang, onText: onText, onEnd: onEnd)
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

    private func begin(lang: String, onText: @escaping (String, Bool) -> Void, onEnd: @escaping () -> Void) throws {
        // Never fall back to the device language: an English phone would then "hear" Vietnamese as English.
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: lang)) else {
            throw NSError(domain: "Dictation", code: 1, userInfo: [NSLocalizedDescriptionKey: "Thiết bị không hỗ trợ nhận dạng ngôn ngữ \(lang)."])
        }
        guard recognizer.isAvailable else {
            throw NSError(domain: "Dictation", code: 2, userInfo: [NSLocalizedDescriptionKey: "Nhận dạng giọng nói \(lang) cần kết nối mạng hoặc chưa sẵn sàng."])
        }
        #if os(iOS)
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
        try audio.setActive(true, options: .notifyOthersOnDeactivation)
        #endif
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.taskHint = .dictation
        if #available(iOS 16, macOS 13, *) { req.addsPunctuation = true }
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
        KeepAwake.restore() // an answer may still be running in the background
        #endif
        let end = onEnd
        onEnd = nil
        end?()
    }
}
