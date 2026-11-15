#!/bin/bash
# Builds the helper, installs it as ~/Applications/Dashlane Assistor Helper.app, starts it at login,
# and registers it as a native-messaging host for Brave and Chrome.
#   ./install.sh               detect the extension ID from the browser profiles
#   ./install.sh <extension-id>
#   ./install.sh --uninstall
set -euo pipefail
cd "$(dirname "$0")"

NAME="Dashlane Assistor Helper"
BUNDLE_ID="com.dashlane-assistor.helper"
HOST_NAME="com.dashlane_assistor.helper"
APP="$HOME/Applications/$NAME.app"
BIN="$APP/Contents/MacOS/DashlaneAssistorHelper"
AGENT_PLIST="$HOME/Library/LaunchAgents/$BUNDLE_ID.plist"
HOST_DIRS=(
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
)
EXTENSION_DIR="$(cd ../.. && pwd)"

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "gui/$UID/$BUNDLE_ID" 2>/dev/null || true
  rm -rf "$APP" "$AGENT_PLIST"
  for dir in "${HOST_DIRS[@]}"; do rm -f "$dir/$HOST_NAME.json"; done
  echo "Uninstalled. You can remove the app from System Settings > Privacy & Security > Accessibility."
  exit 0
fi

# Unpacked extension IDs depend on the folder path, so read them from the browser profiles.
detect_extension_ids() {
  python3 - "$EXTENSION_DIR" <<'PY'
import glob, json, os, sys
target = os.path.realpath(sys.argv[1])
roots = ["~/Library/Application Support/BraveSoftware/Brave-Browser", "~/Library/Application Support/Google/Chrome"]
ids = set()
for root in roots:
    for prefs in glob.glob(os.path.expanduser(root) + "/*/*Preferences"):
        try:
            settings = json.load(open(prefs)).get("extensions", {}).get("settings", {})
        except Exception:
            continue
        for ext_id, value in settings.items():
            path = value.get("path", "")
            if path and os.path.realpath(path) == target:
                ids.add(ext_id)
print("\n".join(sorted(ids)))
PY
}

if [[ $# -ge 1 ]]; then
  EXTENSION_IDS="$1"
else
  EXTENSION_IDS="$(detect_extension_ids)"
fi
if [[ -z "$EXTENSION_IDS" ]]; then
  echo "Could not find the extension. Load it unpacked first, or pass its ID: ./install.sh <id>" >&2
  exit 1
fi

echo "Building…"
swift build -c release >/dev/null
BUILT="$(swift build -c release --show-bin-path)/DashlaneAssistorHelper"

echo "Installing $APP"
launchctl bootout "gui/$UID/$BUNDLE_ID" 2>/dev/null || true
mkdir -p "$APP/Contents/MacOS"
cp "$BUILT" "$BIN"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleExecutable</key><string>DashlaneAssistorHelper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PLIST

# A real signing identity keeps the Accessibility permission across rebuilds; ad-hoc signing loses it.
IDENTITY="$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development|Developer ID/ {print $2; exit}')"
codesign --force --sign "${IDENTITY:--}" --identifier "$BUNDLE_ID" "$APP" >/dev/null
echo "Signed with: ${IDENTITY:-ad-hoc (re-grant Accessibility after each reinstall)}"

ORIGINS="$(printf '%s\n' $EXTENSION_IDS | sed 's#.*#    "chrome-extension://&/"#' | paste -sd, -)"
for dir in "${HOST_DIRS[@]}"; do
  mkdir -p "$dir"
  cat > "$dir/$HOST_NAME.json" <<JSON
{
  "name": "$HOST_NAME",
  "description": "Dashlane Assistor companion app",
  "path": "$BIN",
  "type": "stdio",
  "allowed_origins": [
$ORIGINS
  ]
}
JSON
done

mkdir -p "$(dirname "$AGENT_PLIST")"
cat > "$AGENT_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$BUNDLE_ID</string>
  <key>ProgramArguments</key><array><string>$BIN</string><string>agent</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
PLIST
launchctl bootstrap "gui/$UID" "$AGENT_PLIST"

echo "Done. Extension ID(s): $EXTENSION_IDS"
echo "If macOS asks, allow \"$NAME\" in System Settings > Privacy & Security > Accessibility."
