// Drives Dashlane's in-page UI through Accessibility: opens its account dropdown from a
// login field, picks the learned account, and confirms its "Log in with Dashlane" passkey dialog.
import AppKit
import Foundation

struct Request: Decodable {
    let action: String
    let origin: String?
    let username: String?
    let fieldId: String?
    let timeoutMs: Int?
}

struct Response: Encodable {
    var ok: Bool
    var result: String
    var trusted: Bool = AXIsProcessTrusted()
}

enum AccountMatch {
    /// Dashlane labels accounts "login: domain" in the dropdown and "login" in the passkey dialog.
    static func login(fromLabel label: String) -> String {
        let trimmed = label.trimmingCharacters(in: .whitespaces)
        guard let range = trimmed.range(of: ": ") else { return trimmed }
        return String(trimmed[..<range.lowerBound])
    }

    /// Exact match, or the local part of an email against a bare login ("jdoe" vs "jdoe@example.edu").
    static func matches(_ login: String, _ username: String) -> Bool {
        let a = login.lowercased(), b = username.lowercased()
        if a == b { return true }
        let aIsEmail = a.contains("@"), bIsEmail = b.contains("@")
        guard aIsEmail != bIsEmail else { return false }
        let email = aIsEmail ? a : b, bare = aIsEmail ? b : a
        return email.split(separator: "@").first.map(String.init) == bare
    }
}

enum Dashlane {
    static let pollInterval: useconds_t = 100_000

    /// The front page window and its web area in the frontmost browser, if it shows `origin`.
    static func activePage(origin: String) -> (window: AXNode, page: AXNode)? {
        guard let app = Browser.frontmostBrowser(), let window = Browser.pageWindow(of: app),
              let wanted = URL(string: origin)?.host else { return nil }
        let page = window.first { node in
            node.role == "AXWebArea" && !isDashlaneArea(node) && node.url?.host == wanted
        }
        return page.map { (window, $0) }
    }

    static func isDashlaneArea(_ node: AXNode) -> Bool {
        node.role == "AXWebArea" && node.title.localizedCaseInsensitiveContains("dashlane")
    }

    static func dashlaneAreas(in root: AXNode) -> [AXNode] {
        root.findAll(where: isDashlaneArea)
    }

    /// The single account button in an open Dashlane dropdown matching `username`.
    static func accountButton(in root: AXNode, username: String) -> AXNode? {
        let buttons = dashlaneAreas(in: root).flatMap { area in
            area.findAll { $0.role == "AXButton" && $0.label.contains(": ") && AccountMatch.matches(AccountMatch.login(fromLabel: $0.label), username) }
        }
        return buttons.count == 1 ? buttons[0] : nil
    }

    static func waitFor<T>(timeoutMs: Int, _ check: () -> T?) -> T? {
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
        repeat {
            if let found = check() { return found }
            usleep(pollInterval)
        } while Date() < deadline
        return nil
    }

    /// Dashlane's in-field icon: a small, unlabeled square inside the field's container, right of the text.
    static func fieldIcon(near field: AXNode, in page: AXNode) -> AXNode? {
        guard let fieldFrame = field.frame else { return nil }
        let row = fieldFrame.insetBy(dx: -40, dy: -6)
        return page.findAll { node in
            guard node.role == "AXGroup", node.label.isEmpty, node.children.isEmpty, let frame = node.frame else { return false }
            return (10...28).contains(frame.width) && abs(frame.width - frame.height) <= 2
                && row.contains(CGPoint(x: frame.midX, y: frame.midY)) && frame.midX > fieldFrame.midX
        }.max { ($0.frame?.midX ?? 0) < ($1.frame?.midX ?? 0) }
    }

    static func findField(in page: AXNode, fieldId: String?) -> AXNode? {
        if let fieldId, !fieldId.isEmpty,
           let byId = page.first(where: { $0.role == "AXTextField" && $0.domIdentifier == fieldId }) {
            return byId
        }
        return page.first { $0.role == "AXTextField" && $0.subrole == "AXSecureTextField" }
    }

    /// Open Dashlane's dropdown on the password field and pick `username`.
    static func fill(_ request: Request) -> Response {
        guard AXIsProcessTrusted() else { return Response(ok: false, result: "not-trusted") }
        guard let origin = request.origin, let username = request.username else { return Response(ok: false, result: "bad-request") }
        guard let (window, page) = activePage(origin: origin) else { return Response(ok: false, result: "page-not-in-front") }

        if let button = accountButton(in: window, username: username) {
            return Response(ok: button.press(), result: "picked-account")
        }
        guard let field = findField(in: page, fieldId: request.fieldId) else { return Response(ok: false, result: "no-field") }

        let timeout = request.timeoutMs ?? 2000
        // We are often asked as soon as the screen appears, before Dashlane has added its icon.
        if let icon = waitFor(timeoutMs: timeout, { fieldIcon(near: field, in: page) }) {
            // Press the icon through Accessibility; a real click is only the fallback.
            if !icon.press(), let frame = icon.frame {
                let center = CGPoint(x: frame.midX, y: frame.midY)
                // Only click if the browser really is what's on screen at that point.
                guard Browser.pidAt(center) == page.pid else { return Response(ok: false, result: "icon-covered") }
                Mouse.click(at: center)
            }
        } else {
            field.setFocused() // Dashlane often opens its dropdown on focus
        }

        guard let button = waitFor(timeoutMs: timeout, { accountButton(in: window, username: username) }) else {
            return Response(ok: false, result: dashlaneAreas(in: window).isEmpty ? "no-dropdown" : "account-not-listed")
        }
        return Response(ok: button.press(), result: "picked-account")
    }

    // MARK: Passkey dialog

    /// Labels of the button that accepts Dashlane's "Log in with Dashlane" passkey prompt.
    static let confirmLabels = ["confirm", "continue"]

    static func isConfirmLabel(_ label: String) -> Bool {
        confirmLabels.contains { label.lowercased().hasPrefix($0) }
    }

    /// A Dashlane area showing a Confirm/Continue button, i.e. the "Log in with Dashlane" passkey dialog.
    static func passkeyDialog(in app: NSRunningApplication) -> (area: AXNode, confirm: AXNode)? {
        for window in Browser.windows(of: app) {
            for area in dashlaneAreas(in: window) {
                let confirm = area.findAll { $0.role == "AXButton" && isConfirmLabel($0.label) }
                if confirm.count == 1 { return (area, confirm[0]) }
            }
        }
        return nil
    }

    /// Account choices in the dialog: buttons/radios/rows whose text is a login.
    static func passkeyAccounts(in area: AXNode) -> [(node: AXNode, login: String)] {
        let roles: Set<String> = ["AXButton", "AXRadioButton", "AXCell", "AXRow", "AXGroup"]
        return area.findAll { node in
            roles.contains(node.role) && !node.label.isEmpty
                && !isConfirmLabel(node.label)
                && !["cancel", "close"].contains(where: { node.label.lowercased().hasPrefix($0) })
                && node.children.contains { $0.role == "AXStaticText" }
        }.map { ($0, $0.children.first { $0.role == "AXStaticText" }?.label ?? $0.label) }
    }

    /// Wait for the passkey dialog, check it is for this site and offers the recorded account, and press Continue.
    static func confirmPasskey(_ request: Request) -> Response {
        guard AXIsProcessTrusted() else { return Response(ok: false, result: "not-trusted") }
        guard let app = Browser.frontmostBrowser() else { return Response(ok: false, result: "page-not-in-front") }
        let timeout = request.timeoutMs ?? 6000
        guard let dialog = waitFor(timeoutMs: timeout, { passkeyDialog(in: app) }) else {
            return Response(ok: false, result: "no-dialog")
        }

        let text = dialog.area.findAll { $0.role == "AXStaticText" }.map(\.label).filter { !$0.isEmpty }
        let domains = text.map { $0.lowercased() }.filter { $0.contains(".") && !$0.contains(" ") }
        if let origin = request.origin, let host = URL(string: origin)?.host,
           !domains.contains(where: { host == $0 || host.hasSuffix(".\($0)") }) {
            return Response(ok: false, result: "dialog-for-other-site")
        }
        // Without a recorded account, only confirm when the dialog offers a single account.
        if request.username == nil, passkeyAccounts(in: dialog.area).count > 1 {
            return Response(ok: false, result: "account-not-listed")
        }
        if let username = request.username {
            let accounts = passkeyAccounts(in: dialog.area)
            let matching = accounts.filter { account in text.contains { AccountMatch.matches($0, username) } && AccountMatch.matches(account.login, username) }
            if accounts.count > 1 {
                guard matching.count == 1 else { return Response(ok: false, result: "account-not-listed") }
                matching[0].node.press()
                usleep(200_000)
            } else if !text.contains(where: { AccountMatch.matches($0, username) }) {
                return Response(ok: false, result: "account-not-listed")
            }
        }
        return Response(ok: dialog.confirm.press(), result: "confirmed-passkey")
    }

    /// What activePage() sees: frontmost app, focused window, and each window's web areas. For debugging.
    static func describeFront() -> Response {
        let frontmost = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "none"
        guard let app = Browser.frontmostBrowser() else { return Response(ok: false, result: "frontmost: \(frontmost)") }
        var lines = ["frontmost: \(frontmost)"]
        let describe = { (window: AXNode) -> String in
            let areas = window.findAll { $0.role == "AXWebArea" }
                .map { "\($0.title) <\($0.url?.absoluteString.prefix(60) ?? "no url")>" }
            return "\(window.role)/\(window.subrole) \"\(window.title)\" areas: \(areas)"
        }
        lines.append("focused: " + (Browser.focusedWindow(of: app).map(describe) ?? "none"))
        lines.append("page window: " + (Browser.pageWindow(of: app).map(describe) ?? "none"))
        lines += Browser.windows(of: app).map { "window: " + describe($0) }
        return Response(ok: true, result: lines.joined(separator: "\n"))
    }

    static func handle(_ request: Request) -> Response {
        switch request.action {
        case "ping": return Response(ok: true, result: "pong")
        case "where": return describeFront()
        case "fill": return fill(request)
        case "confirmPasskey": return confirmPasskey(request)
        default: return Response(ok: false, result: "unknown-action")
        }
    }
}
