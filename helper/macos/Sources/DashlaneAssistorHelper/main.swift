// Modes:
//   agent                         long-running helper (LaunchAgent) that holds the Accessibility permission
//   chrome-extension://<id>/      native-messaging host started by the browser; relays to the agent
//   dump [depth]                  print the frontmost browser's accessibility tree (for debugging)
//   where                         ask the agent what it sees in the frontmost browser (for debugging)
//   send '<json>'                 send one request to the agent, e.g. '{"action":"ping"}'
import AppKit
import Foundation

func dumpTree(_ node: AXNode, depth: Int = 0, maxDepth: Int) {
    guard depth <= maxDepth else { return }
    var line = String(repeating: "  ", count: depth) + node.role
    if !node.subrole.isEmpty { line += "/\(node.subrole)" }
    if !node.label.isEmpty { line += " \"\(node.label.prefix(80))\"" }
    if !node.domClasses.isEmpty { line += " .\(node.domClasses.joined(separator: "."))" }
    if !node.domIdentifier.isEmpty { line += " #\(node.domIdentifier)" }
    if let frame = node.frame { line += " @\(Int(frame.minX)),\(Int(frame.minY)) \(Int(frame.width))x\(Int(frame.height))" }
    print(line)
    for child in node.children { dumpTree(child, depth: depth + 1, maxDepth: maxDepth) }
}

func handleRaw(_ data: Data) -> Data {
    let response: Response
    if let request = try? JSONDecoder().decode(Request.self, from: data) {
        response = Dashlane.handle(request)
    } else {
        response = Response(ok: false, result: "bad-request")
    }
    let encoded = (try? JSONEncoder().encode(response)) ?? Data("{}".utf8)
    Log.write("\(String(decoding: data, as: UTF8.self)) -> \(String(decoding: encoded, as: UTF8.self))")
    return encoded
}

/// Appends to ~/Library/Logs/DashlaneAssistorHelper.log. Requests carry the username, never a password.
enum Log {
    static let url = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/DashlaneAssistorHelper.log")

    private static let lock = NSLock()

    static func write(_ message: String) {
        lock.lock(); defer { lock.unlock() }
        let line = Data("\(ISO8601DateFormatter().string(from: Date())) \(message)\n".utf8)
        if let handle = try? FileHandle(forWritingTo: url) {
            handle.seekToEndOfFile()
            handle.write(line)
            try? handle.close()
        } else {
            try? line.write(to: url)
        }
    }
}

let args = CommandLine.arguments
let mode = args.count > 1 ? args[1] : ""

if mode.hasPrefix("chrome-extension://") {
    NativeHost.run()
} else if mode == "agent" {
    // Shows the system prompt pointing at this app the first time.
    _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary)
    PasskeyWatcher.start()
    HelperSocket.serve(handleRaw)
} else if mode == "dump" {
    let maxDepth = args.count > 2 ? Int(args[2]) ?? 60 : 60
    for window in Browser.frontWindows() { dumpTree(window, maxDepth: maxDepth) }
} else if mode == "where" {
    // Asked of the agent, which holds the Accessibility permission this process may lack.
    let reply = HelperSocket.send(Data(#"{"action":"where"}"#.utf8))
    let response = reply.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    print(response?["result"] as? String ?? "agent not running")
} else if mode == "send", args.count > 2 {
    let reply = HelperSocket.send(Data(args[2].utf8))
    print(reply.map { String(decoding: $0, as: UTF8.self) } ?? "agent not running")
} else {
    print("usage: DashlaneAssistorHelper agent | dump [depth] | send '<json>'")
    exit(2)
}
