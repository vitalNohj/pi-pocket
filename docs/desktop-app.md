# The desktop apps

The Windows installer and the macOS package install a desktop app: **Pi Pocket**. It opens without a console or Terminal window. On a new install, **Desktop Settings → Home** lets you start the included server on this computer or connect to an existing server. The app uses the Windows notification area or the macOS menu bar. See [Windows](windows.md) or [macOS](macos.md) for installation and removal.

The console launcher stays, as **Pi Pocket (console)**: it has the access menu (the local network, a Cloudflare tunnel, Tailscale), the keys, and the sign-in QR code.

## Set up a server for another computer

Open **Desktop Settings → Home → Another server → Get the Server**. The guide is included in the app and works offline. Select **Copy setup steps** to copy the guide as plain text, then **Back to Home**. Neither action saves a preference, connects to a server, or opens a browser.

1. On the computer that will run the server, open the fork's [Desktop builds](https://github.com/vitalNohj/pi-pocket/actions/workflows/desktop-builds.yml). Choose a successful push run for `desktop-native`. Download and unzip the full `Pi-Pocket-Setup-….exe` or `Pi-Pocket-….pkg` artifact, not the `Pi-Pocket-Desktop-Update-…` file. These are unsigned test builds.
2. Install the app for your own OS account. On Windows, native Desktop Settings needs the Microsoft Edge WebView2 Runtime. Full Setup includes the offline Runtime installer and uses it if the Runtime is missing.
3. Open **Pi Pocket (console)** on the server computer. Choose **Local network** (plain HTTP on a trusted LAN) or **Tailscale Serve** (private HTTPS on a configured tailnet). Keep the console open. See [Remote access](../README.md#remote-access) for the access modes and their requirements.
4. On the other computer, choose **Another server** in Home. Enter the server's HTTP or HTTPS address, including any port and entry path. Select **Check**, then **Connect**. Sign in in the app; do not put a sign-in link or token in **Server address**. If a server is already running, start at this step.

### A server behind a separate sign-in page

Some servers sit behind a gateway that sends every request without its cookie to another sign-in site. Then **Check** cannot see Pi Pocket, and offers **Open webpage anyway**. Before that, add the sign-in site's origin (such as `https://login.example.com`) to **Desktop Settings → Server → Other allowed sign-in origins**.

The webpage opens as a sign-in preview: a strip says **Sign in here, or use your browser.** with **Desktop Settings…** and **Open in browser**. The page has no desktop actions. Certificates are checked as usual, a redirect to an origin that is not allowed stops with a message, and a sign-in that needs a popup window, from a link or a script, says to use your browser. **Desktop Settings…** and **← Back to Pi Pocket** stay available when a provider refuses an embedded browser.

After you sign in, the app asks the server's `/api/pocket/info` with the signed-in page's own cookie, while the page shows the entered address's own origin. The page cannot answer: the app makes the request itself, outside the page, with the page's cookies for that address, the system's certificate checks, and no redirects. When the reply renews a cookie, the app gives the page the renewed cookie. Only an answer from the network for that origin, for the top document of the current connection, counts. Then the app reopens the same address as Pi Pocket, with desktop actions and the same sign-in. A frame, the sign-in site, a redirect to another origin, a service worker of the gateway's page, or an answer that arrives after the page changed does not count. The app's own background checks have no cookie: after this check they still notice when the server stops answering, but not that the gateway sends them to sign in.

**Desktop Settings → Updates** updates only the desktop app from the fork's test builds. To update a server, use its own **Menu → Update Pi Pocket**. To let a server run sessions on this computer, use **Open Runner settings** in the guide and see [Runners](runners.md). That is separate from connecting to a server in Home.

## How it opens

|                       | Windows                                                                                                         | macOS                                                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| The app               | `Pi Pocket.exe`, C# for the .NET Framework 4.x that Windows has                                                 | `Pi Pocket.app`, Swift and AppKit, one file for Apple silicon and Intel                      |
| Its source            | [`PiPocket.cs`](../packaging/windows/PiPocket.cs) and [`PocketWindow.cs`](../packaging/windows/PocketWindow.cs) | [`packaging/macos/app/main.swift`](../packaging/macos/app/main.swift)                        |
| The window            | A WinForms window with Microsoft WebView2                                                                       | An AppKit window with `WKWebView`                                                            |
| Its icon              | The notification area. Closing the window keeps it there; a click reopens the window                            | **π** in the menu bar. Closing the window keeps it there; the Dock icon goes with the window |
| At sign-in (optional) | The Startup shortcut runs `Pi Pocket.exe --hidden`: the icon only                                               | A LaunchAgent runs `open -g -a Pi Pocket.app --args --hidden`: the menu bar item only        |
| The launcher log      | `launcher.log` in the per-user app install folder                                                               | `~/Library/Logs/Pi Pocket/launcher.log`                                                      |

1. **One app per user.** A second start (the Start menu again, Spotlight, the Dock) asks the first one to show its window, then exits. Windows uses a named mutex and event in the session's `Local\` namespace; macOS a distributed notification. `--quit` asks the running one to quit, as its **Quit** does; the installers use it.
2. **A server that runs already is used.** Each launcher writes `launcher-running.json` in the data folder when its server is ready, and removes it when it quits ([`src/launcher/desktop.ts`](../src/launcher/desktop.ts)): its process, the server's local address, and whether a desktop app started it. The app uses that server when the process is there and `GET /api/pocket/info` answers. **Quit** then leaves it running: another launcher, such as Pi Pocket (console), started it.
3. **Otherwise the app checks the package, then starts a launcher.** It reads the version in the `package.json` of the `pi-pocket` package in `app\` (Windows) or `app/` (macOS). When there is none, it is older than the app's own version, or (on Windows) `app\setup-finished.txt` is missing, which Setup writes after it copied the package, it shows a message that says what is wrong and to run Setup or the package again, writes it to the log, and starts nothing: a launcher older than the app does not know `--desktop`, and would fail with only "Unknown argument" in the log. A newer package is an in-app update, and starts. The installers put their own package in place, so only an install that did not finish leaves an older one. Then the app starts `pi-pocket --desktop`, with the install's own Node.js. `--desktop` means: this device only (unless `--access` says otherwise), no access menu, no keys, no sign-in link and no QR code in its output, and the choice is not saved as the console's last one. It stops when its standard input closes. The app holds that input: **Quit** closes it, and so does the end of the app, also when it crashes.
4. **The window signs in.** See below.

On Windows the launcher and everything it starts (the server and the agents' commands) are in a job object that ends with the app, even if it is killed. **Quit** also closes the embedded window and any other Pi Pocket windows. If the Microsoft WebView2 Runtime is missing, the app logs why it cannot embed the page and opens Edge in app mode instead. The fallback Edge window uses a separate profile and is in the job. If Edge is also missing, the default browser opens; it is not in the job and stays.

On macOS the app starts the launcher through the user's login shell (`zsh -l`, or the user's own `bash`, `sh`, `ksh`, or `dash`), so the `PATH` of `~/.zprofile` (Homebrew, for example) reaches the sessions, as it does in Terminal. **Quit**, a logout, and a `SIGTERM` (from the installer) close the launcher's input and send it `SIGTERM`; after 20 seconds it gets `SIGKILL`.

## Sign-in

The owner's token is the key to the whole server, so it is never on a command line, in a window title, in the log, or in a crash report. The app reads it from `config.json` in the data folder, which only this user can read, and asks the server for a one-time sign-in link:

```
POST /api/sign-in-link          Authorization: Bearer <owner token>, X-Pocket: 1
→ { "path": "/login?once=<code>", "expiresInMs": 60000 }
```

Only the owner can ask. The code is 32 random bytes, works once, and ends after a minute; the server keeps it only in memory, and at most 8 wait at once. `GET /login?once=<code>` sets the owner's sign-in cookie and goes on to the app, like the owner's `/login?token=` link. It does not ask before it switches a browser that is signed in as someone else (that question would put the token in the page): the app's window is the owner's own.

On both systems the one-time link goes straight into the embedded window. Neither the link nor the owner token goes on a command line. The Windows window keeps its cookie in `%LOCALAPPDATA%\Pi Pocket\WebView2 profile`, which the uninstaller removes. The macOS window keeps its cookie in the app's own website data. A fallback browser on Windows opens Pi Pocket without a one-time link. If it has no sign-in cookie yet, sign in as you would on another device.

**Restart server** sends `POST /api/restart` with the same bearer token.

## What the apps rely on

A newer installer replaces the app and its package; Menu → **Update Pi Pocket** replaces only the package. So an installed app runs against newer `pi-pocket` packages, never older ones (it refuses them), and these stay as they are: `--desktop`, `launcher-running.json` (its fields only grow), `/api/pocket/info`, `/api/sign-in-link`, `/login?once=`, and `/api/restart`.

## The app bridge

The embedded windows use the [app bridge](embedders.md) for badges, native notifications, visibility and opening sessions. **Pinned Sessions** in the Windows tray or the macOS π and Dock menus shows the pins from the signed-in page. Choose a pin to open the session. The needs-you badge shows on the taskbar or Dock, and in the tray or π item even while the window is hidden. **New Session** in the tray, π menu, Dock or File menu, **Ctrl+N** / **⌘N**, and `pi-pocket://new` all open the page’s New session sheet.

The window has no separate title bar by default (**Desktop Settings → Window → Title bar: Seamless**): the page reaches the top edge, and the window's buttons sit over it (minimize, maximize and close on Windows; the traffic lights on macOS). An empty spot of a bar on the page moves the window, and a double click on it maximizes. Desktop Settings looks the same. An install from before 0.31.0 that kept the old System title bar moves to Seamless once; a System title bar chosen in the old Window Options menu, or chosen again later, is kept. High contrast keeps the system title bar.

On Windows, with the Seamless title bar, `preferences.window.captionButtons` in `desktop.json` (in `%LOCALAPPDATA%\Pi Pocket\desktop`) chooses who draws minimize, maximize and close. It has no control in Desktop Settings:

- `"page"` (the default): the page draws them with no background, in the theme's text color, so the page and its notch show under them. Win+Z, Win+arrow keys and dragging to a screen edge still snap the window; the snap layouts flyout on hover over maximize does not show. Alt+Space opens the window menu, for the keyboard. A button acts only on a real left click on it: the page alone cannot move the window. While a screen reader runs, or if the app cannot watch mouse clicks, Windows draws its own buttons as with `"system"`, so they always work and a screen reader can find and press them. As with Windows' own buttons, Tab does not reach them: from the keyboard, use Alt+Space.
- `"system"`: Windows draws them, with their snap layouts flyout, on a band painted in the page's ground (also see-through). The page stops short of them, so no notch shows.

A window reads it when it opens: after a change, open a new window or restart the app.

**Desktop Settings → Appearance → See-through background** shows the desktop through the Pi Pocket window and Desktop Settings, with either title bar: **Opacity** is how much of the theme's ground covers it, and **Blur** is the system material behind it (Acrylic or Mica on Windows 11 22H2 and later; the Windows 10 blur before that; an `NSVisualEffectView` material on macOS). Sheets, menus, cards and text stay solid. When Windows or macOS cannot show it (transparency effects off, a contrast theme, Remote Desktop, Reduce transparency or Increase contrast), the note under the option says why. A page that is not Pi Pocket's own, such as another site's sign-in page, stays solid.

The window remembers its size and position. Pi Pocket links that ask for a new window open in another window with the same sign-in. Links to other sites open in the default browser.

Notifications arrive while the app runs. In **Desktop Settings → Notifications**, turn notifications or their sound off, and choose when to show **Allow** on approval requests. **Deny** is available for actionable requests. By default, **Allow** is available only for a permitted command that fits in full. **Always** can offer it for shortened commands, and **Never** removes it. Click a notice to review the session when you need more detail. These choices save as you change them. The server’s **Menu → Notifications** still controls which alerts it sends.

A server on a Unix socket (`--socket`) has no address for the window. The app cannot use it, and its own launcher cannot start while that one runs.

## Use this computer as a runner

In **Desktop Settings → Runner**, enter a server address and a one-time code from
**Account → Access → Computer → Link a computer** on that server. Link only to a server you trust:
its sessions can run commands and change files as your OS user, without a sandbox. Leave plain HTTP
clear unless the CLI needs it and you trust the network.

Choose **Enable runner** to let the app start the runner now and on later launches, including hidden
launches. The runner works with either choice on Home and does not need a page open. The Windows tray
or macOS **π** menu has a **Runner** row that opens this card. **Working now** means a session is
using a runner tool on this computer. It does not list background tasks.

**Disable runner** keeps the link. **Reconnect** stops and starts the app's runner. **Unlink** removes
the app's local link; to cancel its key, also remove it in **Access → Settings** on the server. Use
**Link again** there to replace the link and keep the server's settings for this computer. Stopping
the runner or quitting the app can interrupt commands and stops runner background tasks, even when
the runner is idle. Closing a window to the tray does not stop it.

The runner comes with the full offline installer. The desktop app does not download or update the
runner. For more on linking and access, see [Runners](runners.md).

## Choose a dictation key

In **Desktop Settings → Dictation**, select **Learn key…**, press the key or combination, then release it. **Esc** or **Cancel learning** keeps the previous key. **Default** uses Right Ctrl on Windows and Right Option on macOS. Left and right modifiers are different keys.

On Windows, you can use Right Ctrl, Right Alt, or the keyboard **Menu (Apps)** key on its own. Right Alt is not available on a layout that uses it as AltGr to type. The Menu (Apps) key opens its usual context menu when it is not the active dictation shortcut. When it is the shortcut, right-click or use **Shift+F10** for the menu. The key can work in other apps only when **Enable Dictate anywhere** is on.

## Troubleshooting logs

Use **Help → Open Diagnostics Log** or the footer in **Desktop Settings**. The log records connection failures, view recovery, local startup failures, and UI stalls longer than 3 seconds. A stall record names the last recorded desktop action, not the data that action used. The controller observes the heartbeat separately from the window and does not restart anything when the heartbeat stops. Lock and sleep time do not count as a stall.

Use **Desktop Settings → Home → This computer → Show server log** for launcher status. These logs use fixed messages rather than copying server output, paths, credentials, commands, or dictation. Diagnostics keeps up to 1 MiB per file (`diagnostics.log` and `diagnostics.old.log`); the launcher log keeps up to 2 MiB per file (`launcher.log` and `launcher.old.log`). They rotate during use, before a write crosses the limit.

## How it is tested

[`test/launcher-desktop.test.ts`](../test/launcher-desktop.test.ts) runs `--desktop`: `launcher-running.json`, the one-time link, no token in the output, and the stop when its input closes. In a [full CI run](self-editing.md#after-each-save), [`windows.yml`](../.github/workflows/windows.yml) and [`macos.yml`](../.github/workflows/macos.yml) install the app, open it as the Start menu or Finder does, and check: no console or Terminal window, the server on this computer only, a window that signed in (its own `/api/me` answers 200), no token in the log or on a command line, one instance only, and **Quit** that stops the launcher, the server, and the window. They also take a screenshot of the window. Then they write an older version into the package's `package.json`, and check that the app shows its message, writes it to the log, and starts no launcher. Nobody has tried them yet on a real PC or Mac, only on GitHub's runners.

[`test/desktop/signin-app.mjs`](../test/desktop/signin-app.mjs) runs the installed app against [`test/desktop/signin-fixture.mjs`](../test/desktop/signin-fixture.mjs), a loopback gateway that answers `/api/pocket/info` only with its synthetic session cookie, and a separate sign-in origin. It checks the preview's way out (a popup, a denied redirect, an untrusted certificate, a provider that refuses embedded sign-in), that a frame, the sign-in origin, a redirected identity and a stale answer stay a preview, and that the signed-in page becomes Pi Pocket with desktop actions. [`test/desktop/signin-preview.test.mjs`](../test/desktop/signin-preview.test.mjs) checks the controller's side. Run the fixture alone with `node test/desktop/signin-fixture.mjs [host] [key.pem cert.pem]`.
