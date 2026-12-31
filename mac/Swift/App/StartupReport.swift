import Foundation
import WaffleCore

// Keep the launcher's log independent of the server lock. A broken or
// inaccessible site is one of the conditions the launcher needs to report.
struct StartupReport: Codable {
    enum Stage: String, Codable {
        case resources, project, spawn, attachment, login, ready
        case exited = "server-exited"
        case signalled = "server-signalled"
        case timeout = "startup-timeout"
        case unavailable = "site-unavailable"
        case worker = "shutdown-worker"
        case signIn = "sign-in"
    }

    let time: Int64
    let stage: Stage
    let status: Int32?

    static func record(_ stage: Stage, status: Int32? = nil) {
        let env = ProcessInfo.processInfo.environment
        guard env["BLOODWAFFLE_OPERATIONAL_EVENTS"] == "1",
              let home = env["HOME"], home.hasPrefix("/") else { return }
        let directory = URL(fileURLWithPath: home).appendingPathComponent(".bloodwaffle-logs")
        let log = directory.appendingPathComponent("native-startup.json")
        let limit = 16 * 1024
        do {
            var records: [StartupReport]
            do {
                let data = try PrivateRecovery.read(log, limit: limit)
                records = try JSONDecoder().decode([StartupReport].self, from: data)
            } catch CocoaError.fileReadNoSuchFile {
                records = []
            }
            var category = stage
            if stage == .exited {
                let site = URL(fileURLWithPath: env["BLOODWAFFLE_DIR"] ?? home + "/.bloodwaffle")
                if (try? PrivateRecovery.check(site, create: false)) == nil { category = .unavailable }
            }
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            let current = StartupReport(time: now, stage: category, status: status)
            let data = try JSONEncoder().encode(Array(records.suffix(31)) + [current])
            try PrivateRecovery.write(data, to: log, limit: limit)
        } catch {
            // Diagnostics must never replace a launch failure or prevent login.
        }
    }
}

#if compiler(>=6.3)
@c(waffle_launch_report)
#else
@_cdecl("waffle_launch_report")
#endif
public func waffleLaunchReport(_ bytes: UnsafePointer<UInt8>?, _ count: UInt, _ status: Int32) {
    guard let bytes, count <= 32,
          let value = String(bytes: UnsafeBufferPointer(start: bytes, count: Int(count)), encoding: .utf8),
          let stage = StartupReport.Stage(rawValue: value) else { return }
    StartupReport.record(stage, status: status < 0 ? nil : status)
}
