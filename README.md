# Dashlane Assistor

A Chrome extension (Manifest V3) that runs next to Dashlane. It watches the login screens you go through, notices when you do the same thing at the same screen several times in a row, and then does it for you. Typical actions are typing your usual username, clicking Next, picking Okta Verify and pressing Send push.

It is built for Okta (`*.okta.com`), but it works on any login-like page.

## Install

1. Open `chrome://extensions` (Arc, Brave and Edge have the same page).
2. Turn on Developer mode.
3. Click "Load unpacked" and pick this folder.

There is no build step. The files in `src/` are what Chrome loads.

## How it learns

The content script runs in every frame of every http(s) page. It only does work on pages that look like a login step. That means a page with a password or one-time-code field, a login-ish heading ("Sign in", "Verify it's you..."), a passkey/push/Okta Verify button, or an email/username field next to a Next/Sign in button.

Each screen gets a step signature built from three things:

- the URL path, with id-like segments replaced by `*`
- the screen heading, with emails and digits removed
- the kinds of login fields present (identifier, password, otp)

Class names, generated ids and field values are left out, so small DOM changes don't create a new step. Screens without a heading use their button labels instead. A MutationObserver re-checks the page when the DOM changes, which handles single-page widgets like Okta's `#okta-sign-in`.

When you click a button or submit a form on a step, the extension records the action. It identifies the button by its `data-se` attribute (Okta), `data-testid`, account `data-identifier`, a stable `id`, or `name`, combined with its accessible name. Generated ids such as `input28` are ignored.

For every (site origin, step) it keeps a streak. Doing the same action again adds 1. Doing anything else restarts the streak at 1. Once the streak reaches the threshold (3 by default, configurable globally and per site), the step becomes automatic. On the next visit the extension clicks the button right away, with no countdown.

On the same submit it also learns:

- the username in the identifier field, with the same 3-in-a-row rule
- the state of "Keep me signed in", "Remember me" and "Send push automatically" checkboxes

### What happens on an automatic step

1. If a username is learned and the identifier field is empty after 400 ms, or Dashlane filled a different account, the extension types the learned username. It uses the native value setter and fires `input`/`change` so React and Okta notice. If a script replaces the value in the next 3 seconds, it puts the learned one back. If you type in the field yourself, it leaves it alone.
2. It waits up to 3 seconds for every visible login field (identifier, password, OTP) to be filled. If they stay empty, or you start typing in one, it doesn't click.
3. It sets learned checkboxes and clicks the learned button.

### Self-correction

- The extension won't auto-perform the same step twice within 10 seconds. If a screen comes back right after an auto click, that is usually an error page, and you get control back.
- If you go back within 15 seconds of an auto action, that step's streak resets to 0. "Back" covers the browser back button and links like "Back to sign in", "Verify with something else" or "Not you?".
- If you pick a different action on a learned step, its streak restarts at 1 like any other change.

## Guardrails

All lists live in `src/shared/rules.js`.

- `AUTH_ACTION_PATTERNS` lists what may be auto-clicked: Next, Continue, Sign in, Log in, Verify, Submit, Send push, passkey and security key buttons, Okta Verify and FastPass, Keep me signed in, account-chooser tiles, and "Yes" on a "Stay signed in?" screen.
- `DANGER_PATTERNS` lists what is never auto-clicked, even if it also matches the auth list. It covers pay, buy, checkout, delete, remove, transfer, cancel, sign out, sign up, forgot/reset, deny, accept/agree and similar.
- `BACK_ACTION_PATTERNS` lists back-style actions. They are never auto-clicked, and they trigger demotion.

The extension still records other actions, such as "Forgot password?", because they should break a streak. The popup shows those steps as "manual only".

## Popup and options

The popup shows the current site's learned username and steps, with the action, streak, and mode (learning, auto or manual only). You can forget a step, forget the username, or pause the site. A paused site keeps learning but takes no actions.

The options page has the global on/off switch, the default threshold, a blocklist (hostnames, subdomains included), and per-site thresholds. It can also clear one site or everything, and export or import all data as JSON. On a blocklisted site, or when the extension is off, nothing is recorded or performed.

## Privacy

- Storage is `chrome.storage.local` only. There are no network requests.
- The only field value ever stored is the username/email from an identifier field. Passwords, codes and other inputs are never read into storage.
- Besides that, storage holds step signatures (path pattern and heading), button labels and attributes, streak counts and timestamps.
- Export produces a plain JSON file you can inspect.

## Limits

- **Dashlane's account picker** lives in an isolated extension iframe that other extensions can't click. That's why the extension types the learned username itself instead of choosing in Dashlane's dropdown. Dashlane then fills the password for that account. The companion helper below can pick the account in Dashlane's list when Dashlane doesn't fill on its own.
- **OS passkey and security key dialogs** are outside the page. The extension can click "Sign in with a passkey" but can't confirm the operating system's sheet. The companion helper can confirm Dashlane's own passkey dialog, but not the system sheet. Chrome may also refuse some WebAuthn or `okta-verify://` launches that don't come from a real user gesture.
- **The Okta Verify app** (push approval, FastPass prompt) is a native app and is out of scope.
- Closed shadow roots are invisible to the extension. Open shadow roots are searched, but changes inside them don't trigger the MutationObserver, so a screen there is picked up on the next DOM change in the main document.
- Each frame, including cross-origin ones, runs its own copy of the content script and learns under its own origin. The popup only shows the top-level site, so a login widget embedded from another origin is listed on the options page instead.
- Two frames writing the same site record at the same moment can lose one update. In practice the login widget is one frame.

## Companion helper (macOS and Linux)

`helper/` holds a small companion program for macOS (Swift, `helper/macos`) and Linux (Python, `helper/linux`). It does what the extension can't, because Dashlane's UI lives in its own isolated frame:

- **Password fallback.** On a password step, if Dashlane hasn't filled the field 0.9 s after it appears and a username is learned for the site, the extension asks the helper to fill it. The helper clicks Dashlane's icon in the field and presses your learned account in Dashlane's list.
- **Passkey confirm.** After a passkey or security-key button is pressed, by you or automatically, the helper waits up to 6 s for Dashlane's "Log in with Dashlane" dialog. It checks that the dialog is for the current site and shows your learned account, then presses Confirm.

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

### Safety checks

On both systems the helper only acts when all of these hold:

- the browser is the frontmost app
- its focused window's page is the requesting site
- the point it clicks belongs to the browser

It only presses an account that matches your learned username exactly. A bare login like `jdoe` also matches `jdoe@example.edu`. If several accounts match, or none do, it does nothing. Only the helper's click on Dashlane's icon moves the mouse, and the cursor is put back right after. Everything else uses Accessibility "press" actions.

### Debugging (macOS)

```sh
cd helper/macos && swift build
.build/debug/DashlaneAssistorHelper dump 80     # print the front browser window's accessibility tree
.build/debug/DashlaneAssistorHelper send '{"action":"ping"}'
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
- Chromium only shows web pages to AT-SPI when it starts with `--force-renderer-accessibility`. The script writes a copy of the browser's `.desktop` file to `~/.local/share/applications` with that flag added, so launches from the menu, taskbar and session restore get it. Restart the browser once after installing.

The popup footer shows "Helper connected" when everything works. If it says "Helper needs Accessibility", the browser was started without the flag. `helper/linux/install.sh --uninstall` removes everything, including the `.desktop` copies it wrote.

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

The tests cover the pure logic: step signatures and action matching, the streak state machine (threshold, reset, loop window, demotion, username and checkbox learning) and the guardrail rules. They need Node 18+ and no dependencies.

The shared modules in `src/shared/` are classic scripts. In the browser they attach to `globalThis.DA`. Under Node they use `module.exports`. Content scripts can't be ES modules without a loader, and this pattern avoids a bundler.

### Manual test page

`fixtures/okta-flow.html` mimics the Okta widget: identifier with "Keep me signed in", then authenticator selection with `data-se` rows, then "Send push", with "Verify with something else" and a "Delete account" button that must never be clicked. Content scripts don't run on `file://`, so serve it:

```sh
python3 -m http.server 8000 -d fixtures
# open http://localhost:8000/okta-flow.html
```

Go through the flow three times with the same username and choices. On the fourth load it should run on its own. The log under the widget shows what was clicked.

## Layout

```
manifest.json
helper/macos/ macOS companion app (Swift) + install.sh
helper/linux/ Linux companion helper (Python, AT-SPI) + install.sh
src/background/ native-messaging relay to the helper
src/shared/   config.js, text.js, rules.js (guardrails), actions.js (button identity),
              signature.js (step signatures), learning.js (streak state machine), storage.js
src/content/  dom.js (DOM reading/writing), main.js (recording + automation)
src/popup/    popup.html, popup.js
src/options/  options.html, options.js
src/ui/       ui.js, ui.css (shared by popup and options)
test/         node --test unit tests
fixtures/     okta-flow.html manual test page
```
