# Speech on a runner's GPU (later)

Status: parked by Jon on 2026-11-30 ("Let's not worry about this yet. Let's do this later."). Nothing is built.

## The goal

A voice call can run its speech models (speech to text and the voice) on a runner's GPU, for example Monolith's RTX 3080 Ti, through Pi Pocket, for any user who may use that runner. The browser stays the default, and the fallback.

Jon's limits (2026-11-30):

- The desktop app's own dictation does not replace the browser's in calls.
- The runner must not grow: everything is downloaded on demand, when needed.
- The server chooses the machine. In the voice call extension, a person picks a runner (or a list of them).
- Fallback: the browser by default; a person can set other machines as fallbacks, tried in order, skipping the ones that are offline, busy, or not set up.
- The slow voices (Qwen3-TTS, Chatterbox 0.5B) stay in the browser list, marked slow; they may be fast enough on a runner.

## What a runner can do today (Pi Pocket 0.29, `docs/runners.md`)

- It runs a session's tools on its computer: read, write, edit, bash, background tasks.
- It opens TCP connections on its computer over the encrypted link, but only for the built-in browser (`runner-network.ts`, `runner-link/tunnels.ts`, `net-open`). Extensions cannot ask for one.
- Extensions get no list of runners and no way to run something on one outside a session.

So an extension alone can start a speech service on Monolith (a session there can run bash), but it cannot reach that service through the link: only directly over Tailscale, past the runner's permissions. That is fine for a test, not for other users.

## The proper design (a Pi Pocket and runner change, on the runners branch)

1. **A switch per runner, "Serve speech"**, in Access → Settings, for who is in charge of that runner. Off by default. Nothing runs until it is on.
2. **Download on demand.** When asked, the runner downloads a pinned, hash-checked speech service into its data folder, starts it bound to its own computer only, and stops it when idle. Models download on first use, pinned and hash-checked, as the speech host does now (`speech-host/`).
3. **The server chooses and relays.** A new host API gives an extension the runners that serve speech, with their state (online, busy, GPU, installed models), and opens a stream to one over the encrypted link, the way the browser's connections go today. The voice call extension relays call audio through it. The fallback chain is a setting of the call: for example Monolith, then Macbook, then the browser.
4. **The engine.** ONNX Runtime with the GPU path of each system: DirectML on Windows, CUDA on Linux, CoreML on macOS, with the same models as the browser list (`src/prefs.js`). Monolith's GPU test (`test-harness/gpu-results-monolith.json`) showed these models run there in the browser. The `speech-host/` prototype uses sherpa-onnx, whose Windows npm build is CPU only.

## Security

- The runner gets no new power: it runs what the server sends, and the server already sends it bash commands.
- New: a pinned download that runs as the linker's user, and other people's call audio through that computer. So the switch is off by default, only who is in charge turns it on, and the audio stream is for a call only.

## Open questions for then

- Who may use a runner's speech: everyone who may use the runner, or a separate list?
- One call at a time per runner, or a queue (the speech host already queues per worker)?
- Does the desktop app's runner start the service, or the runner package itself, or both?
