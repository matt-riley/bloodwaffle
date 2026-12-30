import Foundation

package enum Activity: String {
    case ready = "Ready", planning = "Planning", working = "Working", waiting = "Needs you"
    case finished = "Finished", failed = "Failed", stopped = "Stopped", unknown = "Unknown"

    package var cells: String {
        switch self {
        case .ready: "ooooooooo"
        case .planning: "xxx...xxx"
        case .working: "..x.x.x.."
        case .waiting: "x.xx.xx.x"
        case .finished: "xxxxxxxxx"
        case .failed: "x.x.x.x.x"
        case .stopped: "....x...."
        case .unknown: "........."
        }
    }

    package static func labels(running: Bool?, planning: Bool, waiting: Bool, request: Bool,
                       result: Activity?) -> [Activity] {
        let activity: Activity
        if running == true {
            activity = waiting ? .waiting : planning ? .planning : .working
        } else {
            activity = running == false ? result ?? .ready : .unknown
        }
        return request && activity != .waiting ? [activity, .waiting] : [activity]
    }
}
