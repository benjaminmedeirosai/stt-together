import Foundation
import AVFoundation
import Speech

@main struct SpeechCLI {
    static func main() async {
        do {
            let locale = Locale(identifier: "en-US")
            let installed = await SpeechTranscriber.installedLocales
            guard installed.contains(where: { $0.identifier == locale.identifier || $0.identifier == "en_US" }) else {
                print("English US speech model unavailable. Installed: \(installed)")
                print("Dictation: \(await DictationTranscriber.installedLocales)")
                exit(2)
            }
            guard CommandLine.arguments.count > 1 else { print("en-US ready"); return }
            if CommandLine.arguments[1] == "--stream" {
                try await stream(locale, timed: CommandLine.arguments.contains("--timed"))
                return
            }
            let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
            let timed = CommandLine.arguments.contains("--timed-file")
            var preset = SpeechTranscriber.Preset.transcription
            if timed { preset.attributeOptions.insert(.audioTimeRange) }
            let module = SpeechTranscriber(locale: locale, preset: preset)
            let analyzer = SpeechAnalyzer(modules: [module])
            try await analyzer.start(inputAudioFile: file, finishAfterFile: true)
            var phrases: [String] = []
            var ranges: [[Int]] = []
            for try await result in module.results {
                let phrase = String(result.text.characters)
                if timed {
                    phrases.append(phrase)
                    ranges += wordRanges(result.text)
                } else { print(phrase) }
            }
            if timed {
                let output: [String: Any] = ["text": phrases.joined(separator: " "), "ranges": ranges]
                FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: output))
            }
        } catch {
            FileHandle.standardError.write(Data("\(error)\n".utf8))
            exit(1)
        }
    }

    // One continuous analyzer per utterance. A volatile result replaces the
    // current hypothesis, while finalized ranges keep their committed text.
    struct Revision: Encodable {
        let text: String
        let final: Bool
        let startMs: Int
        let endMs: Int
        let ranges: [[Int]]?
    }
    // Keep token boundaries aligned with the browser, including attached punctuation.
    static func wordRanges(_ text: AttributedString) -> [[Int]] {
        var ranges: [[Int]] = []
        var space = true
        for run in text.runs {
            let time = run.audioTimeRange
            for char in text[run.range].characters {
                if char.isWhitespace { space = true; continue }
                if space { ranges.append([]); space = false }
                guard let time, time.start.seconds.isFinite, time.end.seconds.isFinite else { continue }
                let i = ranges.count - 1
                let start = Int((time.start.seconds * 1000).rounded())
                let end = Int((time.end.seconds * 1000).rounded())
                if end > start { ranges[i] = [ranges[i].first ?? start, end] }
            }
        }
        return ranges
    }
    static func stream(_ locale: Locale, timed: Bool) async throws {
        let module = SpeechTranscriber(locale: locale, preset: timed ? .timeIndexedProgressiveTranscription : .progressiveTranscription)
        let analyzer = SpeechAnalyzer(modules: [module])
        let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000,
                                   channels: 1, interleaved: false)!
        let (input, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        try await analyzer.start(inputSequence: input)
        let output = Task {
            var committed = ""
            var committedRanges: [[Int]] = []
            for try await result in module.results {
                let words = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                let text = [committed, words].filter { !$0.isEmpty }.joined(separator: " ")
                let ranges = timed ? committedRanges + wordRanges(result.text) : nil
                if result.isFinal, let ranges { committedRanges = ranges }
                if result.isFinal { committed = text }
                let revision = Revision(text: text, final: result.isFinal,
                    startMs: Int((result.range.start.seconds * 1000).rounded()),
                    endMs: Int((result.range.end.seconds * 1000).rounded()), ranges: ranges)
                let line = try JSONEncoder().encode(revision)
                FileHandle.standardOutput.write(line + Data([10]))
            }
        }
        var pending = Data()
        while let data = try FileHandle.standardInput.read(upToCount: 6400), !data.isEmpty {
            pending.append(data)
            let count = AVAudioFrameCount(pending.count / 2)
            if count == 0 { continue }
            let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count)!
            buffer.frameLength = count
            let bytes = Int(count) * 2
            pending.copyBytes(to: UnsafeMutableRawBufferPointer(start: buffer.int16ChannelData![0],
                                                               count: bytes), count: bytes)
            pending.removeFirst(bytes)
            continuation.yield(AnalyzerInput(buffer: buffer))
        }
        continuation.finish()
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        try await output.value
    }
}
