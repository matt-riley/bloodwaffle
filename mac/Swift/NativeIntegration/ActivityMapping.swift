import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyActivity() throws {
        try verifyTurnReviews()
        try verifyProviderRecovery()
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

    private static func verifyProviderRecovery() throws {
        let row: [String: Any] = [
            "id": 3, "parent": 2, "role": 4, "name": "Session", "kind": "session",
            "active": true, "running": false, "pinned": false, "archived": false,
            "updated": 0, "pending": 0, "version": 1
        ]
        let event = ["kind": "error", "text": "Model provider returned HTTP 401. private-provider-sentinel"]
        var host = try activityProjection(["event": event], row: row)
        host.prepareRecovery()
        precondition(host.providerProblem != nil && host.events[0].detail == "HTTP 401")
        precondition(!host.events[0].text.contains("sentinel"))
        var guest = try activityProjection(["event": event, "who": 2], row: row)
        guest.prepareRecovery()
        precondition(guest.events[0].text.contains("Ask the host") && guest.events[0].detail.isEmpty)
        var missing = try activityProjection(["modelError": "Missing environment variable private-key-sentinel"], row: row)
        missing.prepareRecovery()
        precondition(missing.providerProblem?.contains("environment") == true && !missing.modelError.contains("sentinel"))
        let quiet = try activityProjection(["live": ["turn": "first", "model": "local/test"]], row: row)
        precondition(quiet.live.waitLabel(seconds: 2) == nil && quiet.live.waitLabel(seconds: 11) == "No reply yet")
        let waiting = try activityProjection(["live": ["turn": "first", "model": "local/test", "waitingForModel": true]], row: row)
        precondition(waiting.live.waitLabel(seconds: 3) == "No reply yet")
        precondition(waiting.live.waitLabel(seconds: 10) == "Waiting for local/test")
        precondition(waiting.live.advisory == nil)
        let advised = try activityProjection([
            "live": ["turn": "first", "model": "local/test", "advisory": "Two revised fixes failed the same check — asked for one new observation."]
        ], row: row)
        precondition(advised.live.advisory == "Two revised fixes failed the same check — asked for one new observation.")
    }

    private static func activityProjection(_ fixture: [String: Any], row: [String: Any]) throws -> Snapshot {
        var live: [String: Any] = ["partial": "", "tool": "", "progress": "", "dialogs": []]
        live.merge(fixture["live"] as? [String: Any] ?? [:], uniquingKeysWith: { _, value in value })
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
            "revision": 1, "selected": fixture["selected"] ?? 3, "who": fixture["who"] ?? 1, "work": fixture["work"] ?? true,
            "name": "Owner", "model": "", "thinking": "", "folder": fixture["folder"] ?? "", "status": fixture["status"] ?? "",
            "modelError": fixture["modelError"] ?? "", "text": "", "failed": false, "loading": false, "rows": [row], "events": events,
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
            let direct = (review?.changeDirect ?? []).map { item in
                "\(item.path) · \(item.operation) · \(item.confidence) · \(item.complete ? "complete" : "incomplete") · \(item.origin)"
            }
            let observed = (review?.changeObserved ?? []).map { item in
                "\(item.path) · \(item.operation) · \(item.confidence) · \(item.complete ? "complete" : "incomplete") · \(item.origin)"
            }
            precondition(direct == (fixture["changeDirect"] as? [String] ?? []), name)
            precondition(observed == (fixture["changeObserved"] as? [String] ?? []), name)
            precondition((review?.changeIncomplete ?? false) == (fixture["changeIncomplete"] as? Bool ?? false), name)
            precondition((review?.failed ?? false) == (fixture["failed"] as? Bool ?? false), name)
            if let expectedResult = fixture["result"] as? String {
                precondition(review?.staticSufficient == (expectedResult == "static"), name)
            }
            if let expectedEvidence = fixture["evidence"] as? String {
                precondition(review?.evidence == expectedEvidence, name)
            }
            if let expectedStaticOnly = fixture["staticOnly"] as? Bool {
                precondition(review?.staticOnly == expectedStaticOnly, name)
            }
        }
    }
}
