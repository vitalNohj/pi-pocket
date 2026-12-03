# PROTOTYPE, throwaway: voice call

Question: can a voice call that runs in the browser (Silero VAD → Smart Turn v3.2 → Moonshine/Whisper → talker model → Kokoro) answer fast enough to feel like a call?

Run:

```sh
npm install --ignore-scripts
npm run build
npm start            # prints http://127.0.0.1:4790/#t=<token>
```

The microphone needs https or localhost. From another computer, forward the port: `ssh -L 4790:127.0.0.1:4790 opti-nohj`, then open the printed link.

The server gets the talker's key from `~/.pi/agent/models.json` (codex-lb), so the key never reaches the browser. All the speech models run in the browser.

## Work requested in a call

The talker proposes work; the extension validates, queues, and tracks it using Pi Pocket sessions and their normal permissions. No Firstmate session is involved. With **Split big requests** on, independent steps can run up to the side-task limit; dependent steps wait. A follow-up to a named work item stays with its worker. The confirmation says what the queue accepted, not that a worker already started or that a branch was merged.

Hanging up ends the call, not the work. A result that the call does not receive goes back to the owning session as a report. A submitted worker can finish with every browser closed, but a new dispatch still needs a signed-in Pi Pocket tab. The prototype's voice queue and work-item links survive hang-up, not a server restart or extension reload.

See [the test harness](test-harness/README.md) and [classifier benchmark](docs/voice-classifier-bench.md).
