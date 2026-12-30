import Foundation

extension NativeIntegration {
    static func verifyActivity() throws {
        let data = try Data(contentsOf: URL(fileURLWithPath: "tests/activity.json"))
        let fixtures = try JSONSerialization.jsonObject(with: data) as! [[String: Any]]
        for fixture in fixtures {
            let expected = fixture["expected"] as! [String]
            var row: [String: Any] = [
                "id": 3, "parent": 2, "role": 4, "name": "Session", "kind": "session",
                "active": true, "running": false, "pinned": false, "archived": false,
                "updated": 0, "pending": 0, "version": 1
            ]
            row.merge(fixture["row"] as? [String: Any] ?? [:], uniquingKeysWith: { _, value in value })
            if row["running"] is NSNull {
                precondition(Activity.labels(running: nil, planning: false, waiting: false,
                                             request: false, result: nil).map(\.rawValue) == expected)
                continue
            }
            var live: [String: Any] = ["partial": "", "tool": "", "progress": "", "dialogs": []]
            if let approvalMs = fixture["approvalMs"] {
                live["approvalMs"] = approvalMs
                live["dialogs"] = [["id": "1", "title": "", "reason": "", "message": "", "method": "", "options": []]]
            }
            var events: [[String: Any]] = []
            if let event = fixture["event"] as? [String: Any] {
                let base: [String: Any] = ["id": 1, "author": 0, "name": "", "text": "", "detail": "", "time": 0]
                events.append(base.merging(event, uniquingKeysWith: { _, value in value }))
            }
            let projected: [String: Any] = [
                "revision": 1, "selected": fixture["selected"] ?? 3, "who": 1, "work": fixture["work"] ?? true,
                "name": "Owner", "model": "", "thinking": "", "folder": "", "status": fixture["status"] ?? "",
                "modelError": "", "text": "", "failed": false, "loading": false, "rows": [row], "events": events,
                "models": [], "actions": [], "online": [], "live": live
            ]
            let snapshot = try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: projected))
            let labels = snapshot.activity(for: snapshot.rows[0])
            precondition(labels.map(\.rawValue) == expected, "Activity mismatch for \(fixture["name"] ?? "")")
        }
    }
}
