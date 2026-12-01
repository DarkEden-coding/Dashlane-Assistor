// Drives Dashlane's in-page UI through Accessibility: opens its account dropdown from a
// login field, picks the recorded account, and confirms its "Log in with Dashlane" passkey dialog.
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

    /// Dashlane's Chrome Web Store extension id; its in-page UI is a chrome-extension:// frame.
    static let extensionId = "fdjamakpfbbddfjaooikfcpapjohcfmg"

    static func isDashlaneArea(_ node: AXNode) -> Bool {
        guard node.role == "AXWebArea" else { return false }
        if node.title.localizedCaseInsensitiveContains("dashlane") { return true }
        guard let url = node.url else { return false }
        return url.scheme == "chrome-extension" && url.host == extensionId
    }

    /// Roles whose children can't hold a Dashlane frame; skipping them keeps tree walks short.
    static let leafRoles: Set<String> = ["AXStaticText", "AXImage", "AXButton", "AXLink", "AXTextField", "AXTextArea",
                                         "AXHeading", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXComboBox", "AXMenuButton"]

    static func dashlaneAreas(in root: AXNode) -> [AXNode] {
        root.findAll(where: isDashlaneArea, descend: { !leafRoles.contains($0.role) })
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

    /// A button's own label, or the text inside it when it has none.
    static func buttonText(_ button: AXNode) -> String {
        let label = button.label
        if !label.isEmpty { return label }
        return button.findAll(limit: 20) { $0.role == "AXStaticText" }.map(\.label).joined(separator: " ")
    }

    /// The Confirm/Continue button of a Dashlane area, preferring an exact "Continue"/"Confirm" label.
    static func confirmButton(in area: AXNode) -> AXNode? {
        let candidates = area.findAll { $0.role == "AXButton" && isConfirmLabel(buttonText($0)) }
        if candidates.count == 1 { return candidates[0] }
        let exact = candidates.filter { confirmLabels.contains(buttonText($0).lowercased().trimmingCharacters(in: .whitespaces)) }
        return exact.count == 1 ? exact[0] : nil
    }

    /// A Dashlane area showing a Confirm/Continue button, i.e. the "Log in with Dashlane" passkey dialog.
    static func passkeyDialog(in windows: [AXNode]) -> (area: AXNode, confirm: AXNode)? {
        for window in windows {
            for area in dashlaneAreas(in: window) {
                if let confirm = confirmButton(in: area) { return (area, confirm) }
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

    /// Press Continue in `dialog`. Whatever the site or account: if the recorded username is one of
    /// several listed accounts it is selected first, otherwise Dashlane's own default is kept.
    static func confirm(_ dialog: (area: AXNode, confirm: AXNode), username: String?) -> Bool {
        if let username {
            let matching = passkeyAccounts(in: dialog.area).filter { AccountMatch.matches($0.login, username) }
            if matching.count == 1, passkeyAccounts(in: dialog.area).count > 1 {
                matching[0].node.press()
                usleep(200_000)
            }
        }
        return dialog.confirm.press()
    }

    /// Wait for the passkey dialog in the frontmost browser and press Continue. The background
    /// watcher may get there first; that counts as confirmed too.
    static func confirmPasskey(_ request: Request) -> Response {
        guard AXIsProcessTrusted() else { return Response(ok: false, result: "not-trusted") }
        let started = Date()
        PasskeyWatcher.arm()
        let timeout = request.timeoutMs ?? 8000
        let confirmed = waitFor(timeoutMs: timeout) { () -> Bool? in
            if PasskeyWatcher.lastConfirmed > started { return true }
            return PasskeyWatcher.confirmIfShown(username: request.username, scope: .allWindows) ? true : nil
        }
        return confirmed == nil ? Response(ok: false, result: "no-dialog") : Response(ok: true, result: "confirmed-passkey")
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
        case "watchPasskey":
            PasskeyWatcher.arm()
            return Response(ok: true, result: "watching")
        default: return Response(ok: false, result: "unknown-action")
        }
    }
}
