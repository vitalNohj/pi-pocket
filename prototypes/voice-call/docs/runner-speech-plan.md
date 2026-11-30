# Speech on a runner's GPU (later)

Status: parked by Jon on 2026-11-30 ("Let's not worry about this yet. Let's do this later."). Nothing is built. It waits for the core settings page; for now this is a plan only.

## The goal

A voice call can run its speech models (speech to text and the voice) on a runner's GPU, for example Monolith's RTX 3080 Ti, through Pi Pocket, for any user who may use that runner. The browser stays the default, and the fallback.

Jon's limits (2026-11-30):

- The desktop app's own dictation does not replace the browser's in calls.
- The runner must not grow: everything is downloaded on demand, when needed.
- The server chooses the machine. In the voice call extension, a person picks a runner (or a list of them).
- Fallback: the browser by default; a person can set other machines as fallbacks, tried in order, skipping the ones that are offline, busy, or not set up.
- The slow voices (Qwen3-TTS, Chatterbox 0.5B) stay in the browser list, marked slow; they may be fast enough on a runner.
- **No general power for extensions.** Extensions must not get a way to reach a runner's link or run things on it (a security concern). Speech is a specific feature of Pi Pocket's core instead, on the server and on runners: they download speech models and run them, for dictation as well as calls, instead of only the browser's dictation.

## What a runner can do today (Pi Pocket 0.29, `docs/runners.md`)

- It runs a session's tools on its computer: read, write, edit, bash, background tasks.
- It opens TCP connections on its computer over the encrypted link, but only for the built-in browser (`runner-network.ts`, `runner-link/tunnels.ts`, `net-open`). Extensions cannot ask for one.
- Extensions get no list of runners and no way to run something on one outside a session.

So an extension alone can start a speech service on Monolith (a session there can run bash), but it cannot reach that service through the link: only directly over Tailscale, past the runner's permissions. That is fine for a test, not for other users.

## The proper design (a core feature of Pi Pocket and the runner, on the runners branch)

1. **Speech is core, and narrow.** Pi Pocket's core owns a speech service on the server and on each runner. It does speech only: list models, download a model, transcribe audio, speak text. It is not a general stream or command that extensions can use. Core features use it: the message box's dictation (in place of, or beside, the browser's) and voice calls. The desktop app's own dictation then goes away: the desktop app has a runner built in, so it uses that runner's speech service like any other machine, and nothing needs to override the browser's dictation in the desktop app (Jon, 2026-11-30).
2. **A switch per machine, "Serve speech"**: for a runner in Access → Settings, for who is in charge of it; for the server, for the owner. Off by default. Nothing runs or downloads until it is on.
3. **Download on demand.** When asked, the machine downloads a pinned, hash-checked speech engine into its data folder, runs it bound to its own computer only, and stops it when idle. Models download on first use, pinned and hash-checked, as the speech host does now (`speech-host/`). The runner package does not grow.
4. **The server chooses and relays.** The server knows which machines serve speech and their state (online, busy, GPU, installed models). For a runner, the audio goes over the encrypted link, the way the browser's connections go today. The fallback chain is a setting: for example Monolith, then Macbook, then the browser.
5. **The engine.** ONNX Runtime with the GPU path of each system: DirectML on Windows, CUDA on Linux, CoreML on macOS, with the same models as the browser list (`src/prefs.js`). Monolith's GPU test (`test-harness/gpu-results-monolith.json`) showed these models run there in the browser. The `speech-host/` prototype uses sherpa-onnx, whose Windows npm build is CPU only.

## Security

- The runner gets no new power: it runs what the server sends, and the server already sends it bash commands.
- New: a pinned download that runs as the linker's user, and other people's call audio through that computer. So the switch is off by default, only who is in charge turns it on, and the audio stream is for a call only.

## Open questions for then

- If the voice call stays an extension, how does it use the core speech service without a general API? (Make voice calls core too, or give one narrow speech API: transcribe and speak only.)
- The settings page for speech: in core settings, beside dictation.
- Who may use a runner's speech: everyone who may use the runner, or a separate list?
- One call at a time per runner, or a queue (the speech host already queues per worker)?
- Does the desktop app's runner start the service, or the runner package itself, or both?
