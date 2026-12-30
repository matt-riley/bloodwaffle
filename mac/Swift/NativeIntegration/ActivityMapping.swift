import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyActivity() throws {
        try verifyTurnReviews()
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
            let snapshot = try activityProjection(fixture, row: row)
            let labels = snapshot.activity(for: snapshot.rows[0])
            precondition(labels.map(\.rawValue) == expected, "Activity mismatch for \(fixture["name"] ?? "")")
        }
    }

    private static func activityProjection(_ fixture: [String: Any], row: [String: Any]) throws -> Snapshot {
        var live: [String: Any] = ["partial": "", "tool": "", "progress": "", "dialogs": []]
        if let approvalMs = fixture["approvalMs"] {
            live["approvalMs"] = approvalMs
            live["dialogs"] = [["id": "1", "title": "", "reason": "", "message": "", "method": "", "options": []]]
        }
        var list = fixture["events"] as? [[String: Any]] ?? []
        if let event = fixture["event"] as? [String: Any] { list.append(event) }
        let events = list.enumerated().map { index, event in
            let base: [String: Any] = ["id": index * 2 + 1, "author": 0, "name": "", "text": "", "detail": "", "time": 0]
            return base.merging(event, uniquingKeysWith: { _, value in value })
        }
        var projected: [String: Any] = [
            "revision": 1, "selected": fixture["selected"] ?? 3, "who": 1, "work": fixture["work"] ?? true,
            "name": "Owner", "model": "", "thinking": "", "folder": fixture["folder"] ?? "", "status": fixture["status"] ?? "",
            "modelError": "", "text": "", "failed": false, "loading": false, "rows": [row], "events": events,
            "models": [], "actions": [], "online": [], "live": live
        ]
        if let run = fixture["lastRun"] { projected["lastRun"] = run }
        return try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: projected))
    }

    static func verifyTurnReviews() throws {
        let data = try Data(contentsOf: URL(fileURLWithPath: "tests/turn-review.json"))
        let fixtures = try JSONSerialization.jsonObject(with: data) as! [[String: Any]]
        for fixture in fixtures {
            let row: [String: Any] = [
                "id": 3, "parent": 2, "role": fixture["role"] ?? 4, "name": "Session", "kind": "session",
                "active": true, "running": false, "pinned": false, "archived": false,
                "updated": 0, "pending": 0, "version": 1
            ]
            let snapshot = try activityProjection(fixture, row: row)
            let review = snapshot.turnReview
            let name = fixture["name"] as! String
            precondition(review?.outcome.rawValue == fixture["outcome"] as? String, name)
            precondition((review?.reports ?? []) == (fixture["reports"] as? [String] ?? []), name)
            precondition((review?.run?.paths ?? []) == (fixture["paths"] as? [String] ?? []), name)
            precondition((review?.incomplete ?? false) == (fixture["incomplete"] as? Bool ?? false), name)
            precondition((review?.failed ?? false) == (fixture["failed"] as? Bool ?? false), name)
        }
    }
}
