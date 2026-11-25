# App capabilities: a design note

Status: draft for discussion. Branch `feat/voice-calls`. Nothing here is built yet.

## The goal

An app that shows Pi Pocket (the desktop app now, a phone app later, maybe a runner) can do things a browser tab cannot. Pi Pocket and its extensions should be able to use them, without knowing which app gives them.

## The rules

1. **The server stays agnostic.** It never knows which app, if any, shows the page.
2. **The app overrides; it is never required.** Every feature works in a plain browser. An app adds to it or does it better.
3. **Extensions never name an app.** They ask for a capability by name (`speech`), never for "the desktop".
4. **No hidden defaults from Pi Pocket.** A capability adds choices; it never silently replaces what an extension does on its own. The voice call keeps all its own browser engines, and the app's engines show beside them, so each can be chosen and compared.
5. **Every capability has a contract test.** Pi Pocket tests against a fake app; each app tests its side against the same contract.

## What exists today

### The app bridge, version 1 (`docs/embedders.md`, `web/host.js`)

The app puts `window.pocketHost` in the page, with a list of capability names. Pi Pocket uses only the names it knows.

| Capability   | What it does now                                                         |
| ------------ | ------------------------------------------------------------------------ |
| `menu`       | The app's own group in Pi Pocket's menu (Desktop Settings…)              |
| `badge`      | The count of sessions that need you, on the app's icon                   |
| `notify`     | Notifications through the app, with Allow and Deny for approvals         |
| `visibility` | Whether the app's window shows (held notifications, seen marks, peeks)   |
| `pinned`     | Pinned sessions and their state, for the tray menu                       |
| `open`       | The app asks the page to open an address (a clicked notification)        |
| `newSession` | The app asks the page to open New session (Cmd+N, the dock, a link)      |

Only Pi Pocket's own code reads it (`hostCan`, `callHost`). Extensions cannot.

### What the desktop app does outside the bridge

These work, but around the bridge rather than through it:

| What                        | How it works now                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------- |
| Offline dictation           | Replaces the browser's `SpeechRecognition` with its own (sherpa-onnx). Pi Pocket cannot tell. |
| Speech (voices)             | Its own object, `window.piPocketDesktop.speech`, outside `pocketHost`                   |
| Dictation key anywhere      | A global key that presses Pi Pocket's mic button                                       |
| Right-click menu            | The app's own themed menu (`host:context-menu`)                                        |
| Theme                       | Pi Pocket's colors go to the app's window and menus (`host:theme`)                     |
| Downloads                   | The app saves `/api/c/:id/download` straight to Downloads                              |
| Window buttons              | The web standard Window Controls Overlay, not the bridge                               |
| This computer as a runner   | The app runs `pi-pocket runner`; the server sees an ordinary runner                    |
| Pi Pocket on this computer  | The app installs and runs a local Pi Pocket server                                     |

The dictation stand-in is already the "override without anyone knowing" pattern (design A below). The speech object is the coupling to fix: it is a second, private bridge.

## The proposal: capabilities, for Pi Pocket and for extensions

### Shape

- A capability has a name and a major version: `speech@1`, `editor@1`.
- The app lists what it gives, as now, and gives each one's object:

```js
window.pocketHost = {
    apiVersion: 2,
    capabilities: ["menu", "badge", /* … */, "speech@1", "editor@1"],
    capability(name) { /* the object for "speech@1", or null */ },
    // version 1's calls stay
};
```

- Extensions' browser modules get them through Pocket, never through `window`:

```js
if (pocket.capabilities.has("speech@1")) {
    const speech = pocket.capabilities.get("speech@1");
    const models = await speech.models();
}
```

- Pocket wraps each call, as `callHost` does now: a failing app never breaks the page.
- Version 1 stays. An app that gives only version 1 keeps working.

### Who may use a capability

A capability that reaches the computer (a file, the screen, the keychain) is more than the page can do on its own. So:

- Each capability says who may use it: anyone signed in, or the owner only.
- An extension module gets only the capabilities its access level allows (`client: "owner"` gets all).
- The app still checks every call in its own process, as the bridge's security rules say now.

## Speech: designs A and B

### A. Web standards only

The extension uses the browser's own `SpeechRecognition` and `speechSynthesis`. The app stands in its own versions, as dictation does now.

- No coupling at all. It works today.
- But no list of models, no download progress, no timings, and one model at a time. The call cannot compare the app's models.

### B. `speech@1` (proposed)

```js
speech.models()            // [{ id, kind: "stt" | "tts", label, size, languages, voices, downloaded, loaded, gpu }]
speech.download(id)        // progress events; the app keeps the files
speech.remove(id)
speech.transcriber(id)     // { push(float32Audio16k), flush() → { text, ms }, close() }: one turn at a time
speech.speaker(id)         // { speak(text, { voice, speed }) → audio chunks or played, cancel(), close() }
speech.on("models" | "progress" | "error", listener)
```

- The voice call lists the app's models beside its own browser models, labelled by where they run ("This computer" against "This browser"). Nothing is replaced (rule 4).
- Dictation and calls share one downloaded, loaded copy of a model. No second download, and no reload at each call.
- The same contract can later be served by a runner over the network: the Monolith speech host.

## Coverage: current features and what capabilities could add

This is the list to check the design against. "Browser" is what happens with no app; it must stay working.

| Current feature                          | Uses now            | Could use                | What it adds                                                                  | Browser         |
| ---------------------------------------- | ------------------- | ------------------------ | ----------------------------------------------------------------------------- | --------------- |
| Dictation (message box, PiP, Alt+V)      | stand-in (A)        | `speech@1`               | Pick the model in Pi Pocket; share it with calls                              | Web Speech API  |
| Voice call                               | stand-in (A), private speech object | `speech@1`, `audio@1`, `call@1` | Shared models, mic and speaker choice, tray indicator, push-to-talk | Browser engines |
| Notifications and approvals              | `notify`            | `notify` (wider)         | Answer Pi's questions and extension questions from the notification            | Web Push        |
| Pi's questions, Ask someone              | —                   | `notify` (wider)         | Tap an answer in the notification                                              | In the app      |
| Badge, pinned sessions                   | `badge`, `pinned`   | `call@1`                 | A call in progress in the tray: mute, hang up                                  | —               |
| Seen marks, peek tiles, held notices     | `visibility`        | `presence@1`             | Idle and screen-locked: away mode (`/afk`) by itself                            | Tab visibility  |
| Files at a tap, Files tile, Changes      | —                   | `editor@1`               | Open a file in your editor at a line; reveal in folder; open a diff in a difftool | Viewer        |
| Download files, artifacts                | `will-download`     | `files@1`                | Save to a chosen folder; open with the computer's app                          | Download        |
| Uploads, Share to Pi, Mention files      | —                   | `files@1`, `screen@1`    | Real file paths on drop; a screenshot or region to Pi                          | Upload          |
| New session: a session's folder          | —                   | `files@1`                | The computer's own folder picker                                               | Typed path      |
| Built-in browser, background dev servers | —                   | `open@1` (wider)         | Open a page in the computer's browser                                           | New tab         |
| PiP                                      | —                   | `hotkey@1`               | Open PiP from anywhere, as the dictation key does                              | Alt keys        |
| Keyboard shortcuts                       | —                   | `hotkey@1`               | Global keys the person picks                                                   | Page keys       |
| Themes, Omarchy colors                   | private `host:theme` | `theme@1`               | One contract for the app's window and menus                                    | —               |
| Right-click                              | private menu        | `menu` (wider)           | Extensions add items to the app's menu                                         | Page menu       |
| Cloud voice keys (planned)               | —                   | `secrets@1`              | Keys stay in the computer's keychain, never on the server                      | Server settings |
| Runners                                  | the app is one      | `local@1`                | The page knows which runner is this computer: "open in editor" only for those files | —          |
| Updates                                  | app's own           | —                        | Stays in the app                                                               | —               |

### The integration problem to solve first: whose files?

`editor@1`, `files@1` and the folder picker only make sense when the session's files are on the computer the app runs on. That is true for the app's local server, and for its own runner, and false for every other server and runner. So a capability like `local@1` must tell the page which runner (or server folder) is this computer. Each file feature then checks it before it offers to open locally.

## Tests (coverage)

- **Pi Pocket:** a fake app gives each capability; tests check that each feature uses it, and that each still works without it.
- **Each app:** contract tests against the same capability shapes, plus its own security checks (frame, origin).
- **Extensions:** `pocket.capabilities` tested with a fake app, including a capability that throws.
- **The voice call:** every engine, from the browser and from a capability, has a sample and a timed turn in the test harness.

## Models (separate, after this)

There is about 12 GB to use on the machines that run speech. The plan is to add more speech-to-text and text-to-speech models in tiers, so each can be tested and the settings can offer levels of quality:

- **Fast and small** (under 200 MB): for phones and quick answers.
- **Balanced** (200 MB to 1 GB): the default on a computer with a GPU.
- **Best** (1 GB to 4 GB): the largest models that still answer in time for a call.

## Open questions

1. `pocketHost.capability(name)` returning objects, or one `call(name, method, args)` entry point? Objects are easier to use; one entry point is easier to check and to version.
2. Should model choice for the app's models live in the call's settings, in the app's settings, or both, kept in step?
3. Should a runner serve `speech@1` through the server, or straight to the page?
4. Which capabilities first? Proposed order: `speech@1`, then `local@1` with `editor@1`, then `notify` answers.
5. Does a capability ever need the server's help (for example to know which runner is this computer), and how does it stay agnostic then?
