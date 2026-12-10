import Foundation
#if os(iOS)
import AVFoundation

/// Keeps Luna running while an answer is being written. The page plays a silent sound
/// (js/features/background.js) and this puts the audio session in background-capable playback
/// mode that mixes with other audio, so iOS lets the app and its web view keep going while the
/// phone is locked or another app is in front. Needs UIBackgroundModes "audio".
enum KeepAwake {
    private(set) static var on = false
    private static var observer: NSObjectProtocol?

    static func set(_ value: Bool) {
        on = value
        let session = AVAudioSession.sharedInstance()
        if value {
            // .mixWithOthers: never stops the user's music or podcast, no Now Playing card.
            try? session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            try? session.setActive(true)
            if observer == nil {
                observer = NotificationCenter.default.addObserver(
                    forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
                ) { note in
                    // A call or Siri paused us: start again once it is over.
                    guard KeepAwake.on,
                          let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                          AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
                    try? AVAudioSession.sharedInstance().setActive(true)
                    Bridge.shared.emit("keepAwakeResume")
                }
            }
        } else {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// Dictation switches the session to recording; put playback back when it is done.
    static func restore() {
        if on { set(true) }
    }
}
#endif
