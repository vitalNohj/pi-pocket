import Foundation

@main
struct PageRecoveryTargetTests {
    static func main() {
        let entry = URL(string: "https://pocket-fixture.invalid/recovery")!
        let old = entry.appendingPathComponent("s/7")
        let next = entry.appendingPathComponent("s/8")
        var target = PageRecoveryTarget(old)

        // The next request passes navigation policy before WebKit starts it. A check from
        // the previous document can still return in that gap. The new load then fails,
        // so it never supplies a ready document before the connection is restored.
        target.allow(next)
        target.ready(at: old)
        target.start()
        expect(target.address, next, "reconnecting retries the failed navigation")

        // A ready Pi Pocket document can change routes without starting a navigation.
        let inPage = entry.appendingPathComponent("s/9")
        target.ready(at: next)
        target.ready(at: inPage)
        expect(target.address, inPage, "a ready document can change session routes")

        // The caller supplies the entry as the fallback for a sign-in URL it must not replay.
        target.allow(entry)
        target.ready(at: inPage)
        target.start()
        expect(target.address, entry, "a failed sign-in navigation retries the safe entry")

        print("macOS recovery target tests passed.")
    }

    static func expect(_ actual: URL, _ expected: URL, _ message: String) {
        if actual != expected {
            print("\(message): expected \(expected.path), got \(actual.path)")
            exit(1)
        }
    }
}
