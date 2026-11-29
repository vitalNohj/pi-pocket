import CoreFoundation
import Darwin
import Foundation

let shellMaxPacket = 65_536

final class ShellController {
    typealias Reply = (Result<Any, Error>) -> Void
    let child = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let exited = DispatchGroup()
    private let writer = DispatchQueue(label: "Pi Pocket controller input")
    private var pending: [Int: Reply] = [:]
    private var next = 0
    private var closed = false

    init(folder: URL, assets: URL, existing: Bool, receive: @escaping ([String: Any]) -> Void, disconnected: @escaping () -> Void) throws {
        child.executableURL = appFolder.appendingPathComponent("node/bin/node")
        child.arguments = [assets.appendingPathComponent("controller/main.mjs").path, folder.path, "macos", appVersion,
            existing ? "existing" : "new", Bundle.main.bundlePath]
        var environment = ProcessInfo.processInfo.environment

        environment.removeValue(forKey: "NODE_OPTIONS")
        environment.removeValue(forKey: "NODE_PATH")
        child.environment = environment
        child.standardInput = input
        child.standardOutput = output
        child.standardError = FileHandle.nullDevice
        exited.enter()
        child.terminationHandler = { [exited] _ in exited.leave() }
        try child.run()
        try? input.fileHandleForReading.close()
        try? output.fileHandleForWriting.close()
        DispatchQueue.global(qos: .userInitiated).async { [weak self, output] in
            let stream = output.fileHandleForReading
            var line = Data()
            var overflow = false
            var buffer = [UInt8](repeating: 0, count: 8192)

            // The first response can be much smaller than the buffer. Read what the pipe has now.
            while true {
                let count = buffer.withUnsafeMutableBytes { Darwin.read(stream.fileDescriptor, $0.baseAddress, $0.count) }
                if count < 0 && errno == EINTR { continue }
                if count <= 0 { break }
                for byte in buffer.prefix(count) {
                    if byte == 10 {
                        if !overflow, let packet = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any], packet["v"] as? Int == 1 {
                            ShellController.deliverOnMain { [weak self] in
                                guard let self = self, !self.closed else { return }
                                if packet["type"] as? String == "result", let id = packet["id"] as? Int {
                                    if let reply = self.pending.removeValue(forKey: id) {
                                        if packet["ok"] as? Bool == true { reply(.success(packet["value"] ?? NSNull())) }
                                        else { reply(.failure(shellError((packet["error"] as? [String: Any])?["message"] as? String ?? "The action did not finish."))) }
                                    }
                                } else { receive(packet) }
                            }
                        }
                        line.removeAll(keepingCapacity: true)
                        overflow = false
                    } else if !overflow {
                        if line.count >= shellMaxPacket { overflow = true }
                        else { line.append(byte) }
                    }
                }
            }
            ShellController.deliverOnMain { [weak self] in
                guard let self = self, !self.closed else { return }
                self.close()
                disconnected()
            }
        }
    }

    private static func deliverOnMain(_ block: @escaping () -> Void) {
        // A nested menu tracking loop may not drain the main dispatch queue.
        let loop = CFRunLoopGetMain()
        let mode = RunLoop.Mode.common.rawValue as CFString
        CFRunLoopPerformBlock(loop, mode, block)
        CFRunLoopWakeUp(loop)
    }

    func call(_ command: String, _ value: Any? = nil, reply: @escaping Reply = { _ in }) {
        guard !closed, pending.count < 48 else {
            reply(.failure(shellError("The desktop controller is not available.")))
            return
        }

        next = next == Int(Int32.max) ? 1 : next + 1
        var packet: [String: Any] = ["v": 1, "id": next, "command": command]

        if let value = value { packet["value"] = value }
        guard var data = try? JSONSerialization.data(withJSONObject: packet), data.count <= shellMaxPacket else {
            reply(.failure(shellError("The desktop request is too large.")))
            return
        }
        pending[next] = reply
        data.append(10)
        let line = data
        writer.async { [input] in try? input.fileHandleForWriting.write(contentsOf: line) }
    }

    // The stdin lifeline closes on the writer queue. Never wait from the main thread.
    func waitForExit() {
        _ = exited.wait(timeout: .now() + 8)
    }

    func close() {
        if closed { return }
        closed = true
        let replies = pending.values

        pending.removeAll()
        writer.async { [input] in try? input.fileHandleForWriting.close() }
        replies.forEach { $0(.failure(shellError("The desktop controller stopped."))) }
    }
}

func shellError(_ message: String) -> Error {
    NSError(domain: "Pi Pocket Desktop", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}
