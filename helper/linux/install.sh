#!/bin/bash
# Installs the Linux helper into ~/.local/share/dashlane-assistor, runs its agent as a systemd user
# service, registers it as a native-messaging host for Brave, Chrome and Chromium, and turns on
# the accessibility support the helper needs.
#   ./install.sh               detect the extension ID from the browser profiles
#   ./install.sh <extension-id>
#   ./install.sh --uninstall
set -euo pipefail
cd "$(dirname "$0")"

HOST_NAME="com.dashlane_assistor.helper"
SERVICE="dashlane-assistor-helper.service"
INSTALL_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dashlane-assistor"
BIN="$INSTALL_DIR/dashlane-assistor-helper"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
EXTENSION_DIR="$(cd ../.. && pwd)"
A11Y_FLAG="--force-renderer-accessibility"
# Browser profile root -> its NativeMessagingHosts dir and .desktop file.
BROWSERS=(
  "$CONFIG/BraveSoftware/Brave-Browser|brave-browser.desktop"
  "$CONFIG/google-chrome|google-chrome.desktop"
  "$CONFIG/chromium|chromium-browser.desktop"
)

AUTOSTART_DIR="$CONFIG/autostart"
AUTOSTART_MARKER="X-Dashlane-Assistor-Flag=true"

desktop_overrides() {
  for entry in "${BROWSERS[@]}"; do echo "$APPS_DIR/${entry#*|}"; done
}

# Autostart entries that start a supported browser (KDE and GNOME launch these at login,
# bypassing the menu's .desktop file, so they need the flag too).
browser_autostarts() {
  [[ -d "$AUTOSTART_DIR" ]] || return 0
  grep -lE '^Exec=[^ ]*(brave|chrome|chromium)' "$AUTOSTART_DIR"/*.desktop 2>/dev/null || true
}

if [[ "${1:-}" == "--uninstall" ]]; then
  systemctl --user disable --now "$SERVICE" 2>/dev/null || true
  rm -f "$UNIT_DIR/$SERVICE"
  systemctl --user daemon-reload
  rm -rf "$INSTALL_DIR"
  for entry in "${BROWSERS[@]}"; do rm -f "${entry%%|*}/NativeMessagingHosts/$HOST_NAME.json"; done
  # Only remove .desktop overrides this script wrote.
  while read -r file; do
    if [[ -f "$file" ]] && grep -q "X-Dashlane-Assistor=true" "$file"; then rm -f "$file"; fi
  done < <(desktop_overrides)
  # Take the flag back out of autostart entries this script edited.
  while read -r file; do
    if grep -q "$AUTOSTART_MARKER" "$file"; then
      sed -i -e "s# $A11Y_FLAG##" -e "/^$AUTOSTART_MARKER\$/d" "$file"
    fi
  done < <(browser_autostarts)
  echo "Uninstalled. Restart the browser to drop $A11Y_FLAG."
  exit 0
fi

if ! /usr/bin/python3 -c "import gi; gi.require_version('Atspi', '2.0')" 2>/dev/null; then
  echo "Missing Python AT-SPI bindings. Install them first:" >&2
  echo "  Fedora:        sudo dnf install python3-gobject at-spi2-core" >&2
  echo "  Debian/Ubuntu: sudo apt install python3-gi gir1.2-atspi-2.0 at-spi2-core" >&2
  echo "  Arch:          sudo pacman -S python-gobject at-spi2-core" >&2
  exit 1
fi

# Unpacked extension IDs depend on the folder path, so read them from the browser profiles.
detect_extension_ids() {
  python3 - "$EXTENSION_DIR" "${BROWSERS[@]%%|*}" <<'PY'
import glob, json, os, sys
target = os.path.realpath(sys.argv[1])
ids = set()
for root in sys.argv[2:]:
    for prefs in glob.glob(root + "/*/*Preferences"):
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

echo "Installing $INSTALL_DIR"
rm -rf "$INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
cp -r dashlane-assistor-helper dahelper "$INSTALL_DIR/"
find "$INSTALL_DIR" -name __pycache__ -prune -exec rm -rf {} +
chmod 755 "$BIN"

ORIGINS="$(printf '%s\n' $EXTENSION_IDS | sed 's#.*#    "chrome-extension://&/"#' | paste -sd, -)"
for entry in "${BROWSERS[@]}"; do
  root="${entry%%|*}"
  [[ -d "$root" ]] || continue
  mkdir -p "$root/NativeMessagingHosts"
  cat > "$root/NativeMessagingHosts/$HOST_NAME.json" <<JSON
{
  "name": "$HOST_NAME",
  "description": "Dashlane Assistor companion helper",
  "path": "$BIN",
  "type": "stdio",
  "allowed_origins": [
$ORIGINS
  ]
}
JSON
  echo "Registered native host in $root"
done

mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/$SERVICE" <<UNIT
[Unit]
Description=Dashlane Assistor helper (drives Dashlane's in-page UI through AT-SPI)
PartOf=graphical-session.target
After=graphical-session.target

[Service]
ExecStart=/usr/bin/python3 $BIN agent
Restart=on-failure
RestartSec=2

[Install]
WantedBy=graphical-session.target
UNIT
systemctl --user daemon-reload
systemctl --user enable "$SERVICE" >/dev/null 2>&1
systemctl --user restart "$SERVICE"

# Accessibility: the AT-SPI bus must report IsEnabled, and Chromium only builds its web
# accessibility tree when started with $A11Y_FLAG. A .desktop override adds the flag to
# launches from the menu and taskbar; autostart entries are patched below.
if command -v gsettings >/dev/null && gsettings list-keys org.gnome.desktop.interface 2>/dev/null | grep -qx toolkit-accessibility; then
  gsettings set org.gnome.desktop.interface toolkit-accessibility true
fi
busctl --user set-property org.a11y.Bus /org/a11y/bus org.a11y.Status IsEnabled b true 2>/dev/null || true

mkdir -p "$APPS_DIR"
for entry in "${BROWSERS[@]}"; do
  desktop="${entry#*|}"
  target="$APPS_DIR/$desktop"
  source=""
  for dir in /usr/share/applications /usr/local/share/applications; do
    [[ -f "$dir/$desktop" ]] && { source="$dir/$desktop"; break; }
  done
  [[ -n "$source" ]] || continue
  if [[ -f "$target" ]] && ! grep -q "X-Dashlane-Assistor=true" "$target"; then
    echo "Skipping $target: it is your own override. Add $A11Y_FLAG to its Exec lines yourself."
    continue
  fi
  # Insert the flag right after the program in every Exec= line.
  sed -E "s#^(Exec=[^ ]+)#\1 $A11Y_FLAG#" "$source" > "$target"
  sed -i "0,/^\[Desktop Entry\]/s//[Desktop Entry]\nX-Dashlane-Assistor=true/" "$target"
  echo "Wrote $target (adds $A11Y_FLAG)"
done
command -v update-desktop-database >/dev/null && update-desktop-database "$APPS_DIR" 2>/dev/null || true

# Autostart entries are edited in place: they carry your own arguments (e.g. --restore-last-session).
while read -r file; do
  grep -qE "^Exec=.*$A11Y_FLAG" "$file" && continue
  sed -i -E "s#^(Exec=[^ ]+)#\1 $A11Y_FLAG#" "$file"
  sed -i "0,/^\[Desktop Entry\]/s//[Desktop Entry]\n$AUTOSTART_MARKER/" "$file"
  echo "Added $A11Y_FLAG to autostart entry $file"
done < <(browser_autostarts)

if ! [[ -w /dev/uinput ]]; then
  echo "Note: /dev/uinput is not writable, so on Wayland the helper can't click Dashlane's field icon."
  echo "      It will focus the field instead. Add yourself to the 'input' group to allow clicks."
fi
if pgrep -f -- '/(brave|chrome|chromium)( |$)' >/dev/null && ! pgrep -f -- "$A11Y_FLAG" >/dev/null; then
  echo "Quit your browser completely and start it again from the app menu so it runs with $A11Y_FLAG."
fi

echo "Done. Extension ID(s): $EXTENSION_IDS"
echo "Check: $BIN send '{\"action\":\"ping\"}'"
