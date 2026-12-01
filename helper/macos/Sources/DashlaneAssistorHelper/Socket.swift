// The agent listens on a Unix socket; the native-messaging host relays browser requests to it.
// One JSON object per line in each direction. The socket file is only accessible to this user.
import Foundation

enum HelperSocket {
    static var path: String {
        let dir = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/DashlaneAssistor", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return dir.appendingPathComponent("helper.sock").path
    }

    private static func address(_ path: String) -> sockaddr_un {
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &addr.sun_path) { buffer in
            let bytes = Array(path.utf8.prefix(buffer.count - 1))
            buffer.copyBytes(from: bytes)
            buffer[bytes.count] = 0
        }
        return addr
    }

    private static func withSockaddr<T>(_ addr: inout sockaddr_un, _ body: (UnsafePointer<sockaddr>, socklen_t) -> T) -> T {
        withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { body($0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    }

    static func readLine(_ fd: Int32) -> Data {
        var data = Data()
        var byte: UInt8 = 0
        while read(fd, &byte, 1) == 1, byte != 0x0A, data.count < 1_000_000 { data.append(byte) }
        return data
    }

    static func writeAll(_ fd: Int32, _ data: Data) {
        data.withUnsafeBytes { buffer in
            var offset = 0
            while offset < buffer.count {
                let written = write(fd, buffer.baseAddress! + offset, buffer.count - offset)
                if written <= 0 { return }
                offset += written
            }
        }
    }

    /// Serve forever. Each request runs on its own thread, so a passkey wait doesn't hold up a fill.
    static func serve(_ handler: @escaping (Data) -> Data) -> Never {
        let path = self.path
        unlink(path)
        let server = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = address(path)
        guard withSockaddr(&addr, { bind(server, $0, $1) }) == 0, listen(server, 8) == 0 else {
            fatalError("Cannot listen on \(path): \(String(cString: strerror(errno)))")
        }
        chmod(path, 0o600)
        while true {
            let client = accept(server, nil, nil)
            guard client >= 0 else { continue }
            DispatchQueue.global(qos: .userInitiated).async {
                let response = handler(readLine(client))
                writeAll(client, response + Data([0x0A]))
                close(client)
            }
        }
    }

    /// Send one request to the agent. Nil when the agent isn't running.
    static func send(_ request: Data) -> Data? {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        defer { close(fd) }
        var addr = address(path)
        guard withSockaddr(&addr, { connect(fd, $0, $1) }) == 0 else { return nil }
        writeAll(fd, request + Data([0x0A]))
        return readLine(fd)
    }
}
