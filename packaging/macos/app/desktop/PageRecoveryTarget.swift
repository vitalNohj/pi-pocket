import Foundation

struct PageRecoveryTarget {
    private(set) var address: URL
    private var requested: URL?

    init(_ address: URL) {
        self.address = address
    }

    mutating func allow(_ address: URL) {
        // A check of the old document can still finish before this load starts.
        // Save the request separately so that check cannot change its retry address.
        requested = address
    }

    mutating func start() {
        if let requested = requested { address = requested }
        requested = nil
    }

    mutating func ready(at address: URL) {
        self.address = address
    }
}
