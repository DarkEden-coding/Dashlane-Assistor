// Thin wrapper over the macOS Accessibility API (AXUIElement).
import AppKit
import ApplicationServices

struct AXNode {
    let element: AXUIElement

    func attribute<T>(_ name: String) -> T? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value as? T
    }

    var role: String { attribute(kAXRoleAttribute) ?? "" }
    var subrole: String { attribute(kAXSubroleAttribute) ?? "" }
    var title: String { attribute(kAXTitleAttribute) ?? "" }
    var descriptionText: String { attribute(kAXDescriptionAttribute) ?? "" }
    var valueText: String { (attribute(kAXValueAttribute) as Any?).flatMap { $0 as? String } ?? "" }
    var identifier: String { attribute(kAXIdentifierAttribute) ?? "" }
    var domClasses: [String] { attribute("AXDOMClassList") ?? [] }
    var domIdentifier: String { attribute("AXDOMIdentifier") ?? "" }

    /// Every human-readable string on the node, lowercased, for matching.
    var label: String {
        [title, descriptionText, valueText].filter { !$0.isEmpty }.joined(separator: " ")
    }

    var url: URL? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXURLAttribute as CFString, &value) == .success, let value,
              CFGetTypeID(value) == CFURLGetTypeID() else { return nil }
        return (value as! CFURL) as URL
    }

    var pid: pid_t {
        var pid: pid_t = 0
        AXUIElementGetPid(element, &pid)
        return pid
    }

    var children: [AXNode] {
        let raw: [AXUIElement] = attribute(kAXChildrenAttribute) ?? []
        return raw.map(AXNode.init)
    }

    var frame: CGRect? {
        guard let positionValue: AXValue = attribute(kAXPositionAttribute),
              let sizeValue: AXValue = attribute(kAXSizeAttribute) else { return nil }
        var position = CGPoint.zero
        var size = CGSize.zero
        AXValueGetValue(positionValue, .cgPoint, &position)
        AXValueGetValue(sizeValue, .cgSize, &size)
        return CGRect(origin: position, size: size)
    }

    @discardableResult
    func press() -> Bool {
        AXUIElementPerformAction(element, kAXPressAction as CFString) == .success
    }

    @discardableResult
    func setFocused() -> Bool {
        AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success
    }

    /// Depth-first search. `limit` caps the number of visited nodes so a huge page can't stall us.
    /// `descend` decides whether a node's children are searched.
    func findAll(limit: Int = 20_000, where matches: (AXNode) -> Bool, descend: (AXNode) -> Bool = { _ in true }) -> [AXNode] {
        var results: [AXNode] = []
        var stack: [AXNode] = [self]
        var visited = 0
        while let node = stack.popLast(), visited < limit {
            visited += 1
            if matches(node) { results.append(node) }
            if descend(node) { stack.append(contentsOf: node.children.reversed()) }
        }
        return results
    }

    func first(where matches: (AXNode) -> Bool) -> AXNode? {
        findAll(where: matches).first
    }
}

enum Browser {
    static let bundleIds = ["com.brave.Browser", "com.google.Chrome", "company.thebrowser.Browser", "com.microsoft.edgemac"]

    static func runningApps() -> [NSRunningApplication] {
        bundleIds.flatMap { NSRunningApplication.runningApplications(withBundleIdentifier: $0) }
    }

    /// Chromium only builds its web accessibility tree when asked. This flag asks without VoiceOver.
    static func enableWebAccessibility(_ app: AXUIElement) {
        AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    }

    static func windows(of app: NSRunningApplication) -> [AXNode] {
        let appElement = AXUIElementCreateApplication(app.processIdentifier)
        enableWebAccessibility(appElement)
        let windows: [AXUIElement] = AXNode(element: appElement).attribute(kAXWindowsAttribute) ?? []
        return windows.map(AXNode.init)
    }

    /// Windows of the frontmost supported browser, front window first.
    static func frontWindows() -> [AXNode] {
        let apps = runningApps()
        let app = apps.first(where: { $0.isActive }) ?? apps.first
        return app.map(windows(of:)) ?? []
    }

    /// The owner of the frontmost normal window, asked of the window server on every call.
    /// NSWorkspace.frontmostApplication never updates in the agent, which isn't an NSApplication,
    /// so it kept reporting whatever app was in front when the agent started.
    static func frontmostApp() -> NSRunningApplication? {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
              let front = windows.first(where: { ($0[kCGWindowLayer as String] as? Int) == 0 }),
              let pid = front[kCGWindowOwnerPID as String] as? pid_t else { return nil }
        return NSRunningApplication(processIdentifier: pid)
    }

    /// The browser if it is the frontmost app; we never click into a browser that is in the background.
    static func frontmostBrowser() -> NSRunningApplication? {
        guard let app = frontmostApp(), let bundleId = app.bundleIdentifier, bundleIds.contains(bundleId) else { return nil }
        return app
    }

    static func focusedWindow(of app: NSRunningApplication) -> AXNode? {
        let appElement = AXUIElementCreateApplication(app.processIdentifier)
        enableWebAccessibility(appElement)
        let window: AXUIElement? = AXNode(element: appElement).attribute(kAXFocusedWindowAttribute)
        return window.map(AXNode.init)
    }

    /// The focused browser window. When a permission prompt or other bubble has focus (its own
    /// non-standard window), the frontmost standard window behind it, which is the page it belongs to.
    static func pageWindow(of app: NSRunningApplication) -> AXNode? {
        let isStandard = { (window: AXNode) in window.subrole == kAXStandardWindowSubrole }
        if let focused = focusedWindow(of: app), isStandard(focused) { return focused }
        return windows(of: app).first(where: isStandard)
    }

    /// The pid owning whatever is on screen at `point` (global, top-left origin).
    static func pidAt(_ point: CGPoint) -> pid_t? {
        var element: AXUIElement?
        guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &element) == .success,
              let element else { return nil }
        return AXNode(element: element).pid
    }
}
