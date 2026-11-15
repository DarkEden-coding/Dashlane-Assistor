// Chrome native messaging: 4-byte little-endian length, then UTF-8 JSON, on stdin/stdout.
// The browser starts this mode once per request (chrome.runtime.sendNativeMessage).
import Foundation

enum NativeHost {
    static func readMessage() -> Data? {
        let header = FileHandle.standardInput.readData(ofLength: 4)
        guard header.count == 4 else { return nil }
        let length = header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }.littleEndian
        guard length <= 1_000_000 else { return nil }
        return FileHandle.standardInput.readData(ofLength: Int(length))
    }

    static func writeMessage(_ data: Data) {
        var length = UInt32(data.count).littleEndian
        FileHandle.standardOutput.write(Data(bytes: &length, count: 4))
        FileHandle.standardOutput.write(data)
    }

    static func run() {
        guard let message = readMessage() else { return }
        let reply = HelperSocket.send(message) ?? Data(#"{"ok":false,"result":"agent-not-running","trusted":false}"#.utf8)
        writeMessage(reply)
    }
}
