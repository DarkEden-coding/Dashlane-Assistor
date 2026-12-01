// Watches the frontmost browser for Dashlane's "Log in with Dashlane" passkey prompt and presses
// Continue on every one, whatever the site. Touch ID (the macOS sheet that follows) still needs the user.
//
// Cost control: every tick only the focused element's ancestors are checked (a few Accessibility
// calls). The focused window's whole tree is searched every few seconds, and every window on each
// tick for a while after the extension reports a login screen or a passkey request ("armed").
import AppKit
import Foundation

enum PasskeyWatcher {
    enum Scope { case focus, focusedWindow, allWindows }

    static let tick: useconds_t = 400_000
    static let armedFor: TimeInterval = 20
    static let idleScanEvery: TimeInterval = 2.5
    /// After a press the dialog takes a moment to close; don't press it twice.
    static let cooldown: TimeInterval = 1.5

    private static let stateLock = NSLock()
    private static let pressLock = NSLock()
    private static var armedUntil = Date.distantPast
    private static var confirmedAt = Date.distantPast

    static var lastConfirmed: Date {
        stateLock.lock(); defer { stateLock.unlock() }
        return confirmedAt
    }

    static var isArmed: Bool {
        stateLock.lock(); defer { stateLock.unlock() }
        return armedUntil > Date()
    }

    /// Search thoroughly for a while: a passkey prompt is likely to appear soon.
    static func arm() {
        stateLock.lock(); defer { stateLock.unlock() }
        armedUntil = Date().addingTimeInterval(armedFor)
    }

    /// The passkey dialog the user is focused on, found by walking up from the focused element.
    static func focusedDialog(_ app: NSRunningApplication) -> (area: AXNode, confirm: AXNode)? {
        let appElement = AXUIElementCreateApplication(app.processIdentifier)
        Browser.enableWebAccessibility(appElement)
        let focused: AXUIElement? = AXNode(element: appElement).attribute(kAXFocusedUIElementAttribute)
        var node = focused.map(AXNode.init)
        for _ in 0..<80 {
            guard let current = node else { return nil }
            if Dashlane.isDashlaneArea(current) {
                return Dashlane.confirmButton(in: current).map { (area: current, confirm: $0) }
            }
            let parent: AXUIElement? = current.attribute(kAXParentAttribute)
            node = parent.map(AXNode.init)
        }
        return nil
    }

    /// Press Continue if a Dashlane passkey dialog is showing in the frontmost browser.
    @discardableResult
    static func confirmIfShown(username: String?, scope: Scope) -> Bool {
        guard AXIsProcessTrusted(), let app = Browser.frontmostBrowser() else { return false }
        pressLock.lock(); defer { pressLock.unlock() }
        if Date().timeIntervalSince(lastConfirmed) < cooldown { return false }

        let dialog: (area: AXNode, confirm: AXNode)?
        switch scope {
        case .focus: dialog = focusedDialog(app)
        case .focusedWindow: dialog = focusedDialog(app) ?? Browser.focusedWindow(of: app).flatMap { Dashlane.passkeyDialog(in: [$0]) }
        case .allWindows: dialog = focusedDialog(app) ?? Dashlane.passkeyDialog(in: Browser.windows(of: app))
        }
        guard let dialog, Dashlane.confirm(dialog, username: username) else { return false }

        stateLock.lock(); confirmedAt = Date(); stateLock.unlock()
        Log.write("pressed Continue in a Dashlane passkey prompt")
        return true
    }

    static func start() {
        Thread.detachNewThread {
            var lastWindowScan = Date.distantPast
            while true {
                usleep(tick)
                autoreleasepool {
                    let now = Date()
                    var scope = Scope.focus
                    if isArmed {
                        scope = .allWindows
                    } else if now.timeIntervalSince(lastWindowScan) >= idleScanEvery {
                        scope = .focusedWindow
                        lastWindowScan = now
                    }
                    confirmIfShown(username: nil, scope: scope)
                }
            }
        }
    }
}
