# Dashlane Assistor

A Chrome extension (Manifest V3) that runs next to Dashlane. You record a login once: press Record, log in as usual, press Stop. On later visits it replays the same clicks on each login screen. Typical actions are typing your username, clicking Next, picking Okta Verify and pressing Send push.

It is built for Okta (`*.okta.com`), but it works on any login-like page.

## Install

1. Open `chrome://extensions` (Arc, Brave and Edge have the same page).
2. Turn on Developer mode.
3. Click "Load unpacked" and pick this folder.

There is no build step. The files in `src/` are what Chrome loads.

## Recording a login

1. Open the site's login page and click the extension icon.
2. Press **Record**. The icon shows a red `REC` badge on that tab.
3. Log in as you normally would.
4. Open the popup again and press **Stop**. Recording also stops on its own after 10 minutes.

While recording, every frame in that tab stores the click you make on each login screen. Sign-in popups the tab opens (such as "Sign in with Google") are recorded too. A flow that goes from the app to its identity provider and back is recorded under each origin it passes through. Starting a new recording replaces a site's previous one the first time you click on that site.

The content script only stores clicks on pages that look like a login step. That means a page with a password or one-time-code field, a login-ish heading ("Sign in", "Verify it's you..."), a passkey/push/Okta Verify button, or an email/username field next to a Next/Sign in button.

Each screen gets a step signature built from three things:

- the URL path, with id-like segments replaced by `*`
- the screen heading, with emails and digits removed
- the kinds of login fields present (identifier, password, otp)

Class names, generated ids and field values are left out, so small DOM changes don't create a new step. Screens without a heading use their button labels instead. A MutationObserver re-checks the page when the DOM changes, which handles single-page widgets like Okta's `#okta-sign-in`.

A clicked button is identified by its `data-se` attribute (Okta), `data-testid`, account `data-identifier`, a stable `id`, or `name`, combined with its accessible name. Generated ids such as `input28` are ignored. If you click more than one button on the same screen, the last one counts.

With each click it also stores:

- the username in the identifier field, if one is filled in
- the state of "Keep me signed in", "Remember me" and "Send push automatically" checkboxes

### Replaying

When you're not recording, each screen that matches a recorded step is replayed:

1. If a username was recorded and the identifier field is still empty after 400 ms, or Dashlane filled a different account, the extension types the recorded username. It uses the native value setter and fires `input`/`change` so React and Okta notice. If a script replaces the value in the next 3 seconds, it puts the recorded one back. If you type in the field yourself, it leaves it alone.
2. At the same time, if there is an empty password field, it asks the companion helper to open Dashlane's list and pick the recorded account (see below).
3. It waits up to 5 seconds for every visible login field (identifier, password, OTP) to be filled. If they stay empty, or you start typing in one, it doesn't click.
4. It sets the recorded checkboxes and clicks the recorded button.

Identity providers such as Okta show the same sign-in screen under a different URL path for each app. When no step was recorded for the exact path, a step with the same heading and fields recorded under another path is used, as long as only one matches. When a screen has no recorded step, the popup says so.

The same step is never replayed twice within 10 seconds. If a screen comes back right after a replayed click, that is usually an error page, and you get control back. To change what a site does, record it again, or forget single steps in the popup.

## Guardrails

All lists live in `src/shared/rules.js`.

- `DANGER_PATTERNS` lists what is never replayed, even if you recorded it. It covers pay, buy, checkout, delete, remove, transfer, cancel, sign out, sign up, forgot/reset, deny, accept/agree and similar.
- `BACK_ACTION_PATTERNS` lists back-style actions ("Back to sign in", "Verify with something else", "Not you?"). They are not recorded, so a replay can't loop back on itself.
- `AUTH_ACTION_PATTERNS` (Next, Sign in, Verify, Send push, passkey buttons...) only helps decide whether a page is a login screen.

## Popup and options

The popup has the Record/Stop button, shows what the current page looks like to the extension, and lists the site's recorded username and steps. You can forget a step, forget the username, or pause the site. A paused site takes no actions.

The options page has the global on/off switch, the companion-app switch, the passkey auto-confirm switch (see below), a blocklist (hostnames, subdomains included), and every recorded site. It can also clear one site or everything, and export or import all data as JSON. On a blocklisted site, or when the extension is off, nothing is recorded or replayed.

## Privacy

- Storage is `chrome.storage.local` only. There are no network requests.
- The only field value ever stored is the username/email from an identifier field. Passwords, codes and other inputs are never read into storage.
- Besides that, storage holds step signatures (path pattern and heading), button labels and attributes, checkbox states and timestamps.
- Export produces a plain JSON file you can inspect.

## Limits

- **Dashlane's account picker** lives in an isolated extension iframe that other extensions can't click. That's why the extension types the recorded username itself instead of choosing in Dashlane's dropdown. Dashlane then fills the password for that account. The companion helper below can pick the account in Dashlane's list when Dashlane doesn't fill on its own.
- **OS passkey and security key dialogs** are outside the page. The extension can click "Sign in with a passkey" but can't confirm the operating system's sheet. The companion helper can press Continue in Dashlane's own passkey prompt, but not in the system sheet. Chrome may also refuse some WebAuthn or `okta-verify://` launches that don't come from a real user gesture.
- **The Okta Verify app** (push approval, FastPass prompt) is a native app and is out of scope.
- Closed shadow roots are invisible to the extension. Open shadow roots are searched, but changes inside them don't trigger the MutationObserver, so a screen there is picked up on the next DOM change in the main document.
- Each frame, including cross-origin ones, runs its own copy of the content script and records under its own origin. The popup only shows the top-level site, so a login widget embedded from another origin is listed on the options page instead.
- Two frames writing the same site record at the same moment can lose one update. In practice the login widget is one frame.

## Companion helper (macOS and Linux)

`helper/` holds a small companion program for macOS (Swift, `helper/macos`) and Linux (Python, `helper/linux`). It does what the extension can't, because Dashlane's UI lives in its own isolated frame:

- **Password fill.** As soon as a password step appears with an empty field and a username is recorded for the site, the extension asks the helper to fill it. The helper presses Dashlane's icon in the field through Accessibility (falling back to a real click if the press does nothing) and presses your recorded account in Dashlane's list.
- **Passkey prompt.** The helper presses Continue in Dashlane's "Log in with Dashlane" prompt on every site, recorded or not. The extension tells it when a page asks for a passkey, when a passkey button is pressed, when a login screen appears and when Dashlane adds its frame to the page. On macOS the agent also watches the frontmost browser by itself: every 0.4 s it checks whether the focused element is in a Dashlane prompt, every 2.5 s it searches the focused window, and for 20 s after the extension reports one of the events above it searches every window on each check. It presses the prompt's single Continue/Confirm button without checking the site or account. If the prompt lists several accounts and one is your recorded username, it selects that one first. On Linux the helper still checks that the prompt is for the current site and offers the recorded account. The "Auto-confirm Dashlane passkey prompts" switch is per device: it starts on for Macs, where Touch ID still has to be answered, and off elsewhere. On macOS the agent's own watching ignores it.

Both versions work the same way and give the extension the same answers. The sections below cover macOS first, then Linux.

### Install (macOS)

```sh
helper/macos/install.sh            # finds the extension ID in your Brave/Chrome profiles
```

This builds the helper and installs `~/Applications/Dashlane Assistor Helper.app`. It also adds a login item (LaunchAgent) and registers the native-messaging host for Brave and Chrome. On first run, allow the app in System Settings → Privacy & Security → Accessibility. The popup footer shows whether the helper is connected. `helper/macos/install.sh --uninstall` removes it all.

### How it's wired (macOS)

- The extension's background worker sends each request with `chrome.runtime.sendNativeMessage`. The request's site comes from the sending frame, not the page.
- The browser starts the helper as a short-lived relay. The relay forwards the request over a Unix socket (`~/Library/Application Support/DashlaneAssistor/helper.sock`, user-only) to the long-running agent.
- The agent is what holds the Accessibility permission. Without the split, macOS would attribute the permission to Brave itself.
- The agent handles each request on its own thread, so a passkey wait doesn't hold up a password fill. The passkey watcher runs on another thread and logs each press to `~/Library/Logs/DashlaneAssistorHelper.log`.

### Safety checks

On both systems the helper only acts when all of these hold:

- the browser is the frontmost app
- its focused window's page is the requesting site
- the point it clicks belongs to the browser

The macOS passkey watcher is the exception: it presses Continue in any Dashlane passkey prompt in the frontmost browser, with no site or account check.

When filling a password, it only presses an account that matches your recorded username exactly. A bare login like `jdoe` also matches `jdoe@example.edu`. If several accounts match, or none do, it does nothing. Only the fallback click on Dashlane's icon moves the mouse, and the cursor is put back right after. Everything else uses Accessibility "press" actions.

### Debugging (macOS)

```sh
cd helper/macos && swift build
.build/debug/DashlaneAssistorHelper dump 80     # print the front browser window's accessibility tree
.build/debug/DashlaneAssistorHelper send '{"action":"ping"}'
.build/debug/DashlaneAssistorHelper where       # ask the agent which window and page it would use
```

### Limits (macOS)

- Touch ID and the macOS passkey sheet can't be automated.
- Approving an Okta Verify push on your phone stays manual.
- Dashlane UI changes may need the matchers in `helper/macos/Sources/DashlaneAssistorHelper/Dashlane.swift` updated.

### Install (Linux)

Requirements: Python 3 with GObject introspection and AT-SPI. Most desktops already have them.

```sh
sudo dnf install python3-gobject at-spi2-core                 # Fedora
sudo apt install python3-gi gir1.2-atspi-2.0 at-spi2-core     # Debian, Ubuntu
```

Load the extension unpacked first, then run:

```sh
helper/linux/install.sh            # finds the extension ID in your Brave/Chrome/Chromium profiles
```

This copies the helper to `~/.local/share/dashlane-assistor`, starts it as the systemd user service `dashlane-assistor-helper`, and registers the native-messaging host for every browser it finds under `~/.config` (Brave, Chrome, Chromium). It also turns on accessibility:

- It sets the AT-SPI `IsEnabled` flag (and GNOME's `toolkit-accessibility` setting where it exists).
- Chromium only shows web pages to AT-SPI when it starts with `--force-renderer-accessibility`. The script writes a copy of the browser's `.desktop` file to `~/.local/share/applications` with that flag added, so launches from the menu and taskbar get it. Browser entries in `~/.config/autostart` (KDE and GNOME start these at login) get the flag added in place. Quit the browser completely and start it again once after installing.

Linux has no permission dialog. The popup footer shows "Helper connected" when everything works. If it says "Restart browser for accessibility", the browser is running without the flag; `ps aux | grep -- --force-renderer-accessibility` shows whether it has it. The helper also reads the browser's tree once when it sees no pages, which has been seen to switch them on without a restart, but the flag is the reliable fix. `helper/linux/install.sh --uninstall` removes everything, including the `.desktop` copies it wrote.

### How it's wired (Linux)

- The browser starts `dashlane-assistor-helper chrome-extension://…/` as the native-messaging host. It relays the request to the agent over a Unix socket in `$XDG_RUNTIME_DIR/dashlane-assistor/helper.sock` (directory 0700, socket 0600) and returns the reply. If the agent isn't running it answers `agent-not-running`.
- The agent reads the browser through AT-SPI. Dashlane's dropdown and passkey dialog show up as `Dashlane WebCards` documents, the same as on macOS. Account buttons, the field icon and the Confirm button are found the same way.
- Buttons are pressed with AT-SPI actions. Dashlane's field icon needs a real click:
  - On X11 the helper uses `xdotool` and puts the pointer back afterwards.
  - On KDE Plasma (Wayland) a one-shot KWin script reports where the browser window is, which window is on top at the icon, and where the pointer is. The helper then clicks through a virtual pointer on `/dev/uinput` and moves the pointer back. You need write access to `/dev/uinput` (the `input` group, or the seat permission most distros grant).
  - On other Wayland desktops there is no way to click at a screen position, so the helper focuses the password field instead. Dashlane often opens its list on focus. If it doesn't, the extension shows "Dashlane did not open its list".
- Requests are logged to `~/.local/state/dashlane-assistor/helper.log`. They contain the site and username, never a password.

On Linux "the browser is in front" means its window is the active one in AT-SPI. Before a real click the helper also checks with KWin that no other window covers the icon, and answers `icon-covered` if one does.

### Debugging (Linux)

```sh
helper/linux/dashlane-assistor-helper where        # active browser window and its page URLs
helper/linux/dashlane-assistor-helper dump 80      # accessibility tree of the active browser window
helper/linux/dashlane-assistor-helper send '{"action":"ping"}'
journalctl --user -u dashlane-assistor-helper      # agent errors
python3 -m unittest helper/linux/test_dashlane.py  # account matching rules
```

### Limits (Linux)

- Flatpak and Snap browsers can't start native-messaging hosts outside their sandbox, so the helper only works with a browser installed from a normal package.
- The field-icon click works on X11 and on KDE Plasma Wayland. GNOME and other Wayland compositors fall back to focusing the field.
- The extension popup and other browser popups are separate windows. While one is open the browser window isn't active, and the helper skips.
- Dashlane UI changes may need the matchers in `helper/linux/dahelper/dashlane.py` updated.

## Development

```sh
npm test             # or: node --test
```

The tests cover the pure logic: step signatures and action matching, the recording state machine (recording sessions, replacing a recording, loop window, old-data upgrade) and the guardrail rules. They need Node 18+ and no dependencies.

The shared modules in `src/shared/` are classic scripts. In the browser they attach to `globalThis.DA`. Under Node they use `module.exports`. Content scripts can't be ES modules without a loader, and this pattern avoids a bundler.

### Manual test page

`fixtures/okta-flow.html` mimics the Okta widget: identifier with "Keep me signed in", then authenticator selection with `data-se` rows, then "Send push", with "Verify with something else" and a "Delete account" button that must never be clicked. Content scripts don't run on `file://`, so serve it:

```sh
python3 -m http.server 8000 -d fixtures
# open http://localhost:8000/okta-flow.html
```

Press Record, go through the flow once, and press Stop. On the next load it should run on its own. The log under the widget shows what was clicked.

## Layout

```
manifest.json
helper/macos/ macOS companion app (Swift) + install.sh
helper/linux/ Linux companion helper (Python, AT-SPI) + install.sh
src/background/ native-messaging relay to the helper, tab ids and the REC badge
src/shared/   config.js, text.js, rules.js (guardrails), actions.js (button identity),
              signature.js (step signatures), recording.js (recorded flows), storage.js
src/content/  dom.js (DOM reading/writing), main.js (recording + replay),
              webauthn.js (page-world hook that reports passkey requests)
src/popup/    popup.html, popup.js
src/options/  options.html, options.js
src/ui/       ui.js, ui.css (shared by popup and options)
test/         node --test unit tests
fixtures/     okta-flow.html manual test page
```
