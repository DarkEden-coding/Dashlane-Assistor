// Real mouse clicks for page elements that ignore AXPress (e.g. Dashlane's in-field icon).
import CoreGraphics
import Foundation

enum Mouse {
    /// Click at a global point (top-left origin), then put the cursor back where it was.
    static func click(at point: CGPoint) {
        let original = CGEvent(source: nil)?.location
        let source = CGEventSource(stateID: .hidSystemState)
        for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
            CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
            usleep(15_000)
        }
        if let original {
            CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: original, mouseButton: .left)?.post(tap: .cghidEventTap)
        }
    }
}
