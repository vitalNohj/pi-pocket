# Voice calls (design draft)

Status: first draft, 2026-11-22. Branch `feat/voice-calls`, worktree `/home/nohj/pi-pocket-voice`, from `live`. It stays apart from other work until it is tested on the live server. Research: [voice-research-apis-turns.md](voice-research-apis-turns.md) (paid APIs, turn handling, the Pipecat algorithm) and [voice-research-tts-local.md](voice-research-tts-local.md) (local text-to-speech models).

## Goal

A call button on each session and on PiP. You talk; Pi talks back, with the speed and feel of the best live voice agents (Codex live, for example). All of it is TypeScript: no Python. Pipecat is the quality bar. We use its models (Silero VAD, Smart Turn) and port its turn algorithm, not its framework.

## Parts

- **Thinking session:** the session that the call started from (for PiP, PiP itself). It does the real work with its own model and thinking level. The call changes nothing in it except the messages it gets.
- **Voice session (the talker):** a new session, forked from the thinking session when the call starts, and archived when it ends. It runs a fast model: the same model with thinking off or low, or another model. It is the only thing that speaks.
- **Voice engine:** code, not a model. Mic, voice activity detection (VAD), turn detection, speech-to-text (STT), text-to-speech (TTS), playback, interruptions, nudges.

## The talker

1. **It answers first, at once.** When your turn ends, the talker starts a reply with what it knows. It improves the reply as the thinker's work comes in ("OK, here is what we actually found").
2. **It hands work to the thinker without a tool.** It writes a marked line in its reply, for example `→ thinker: set the timeout to 10 minutes and run the tests`. The engine takes the line out of the speech and sends it to the thinking session as a steer, marked as from the voice call. A tool call costs a round trip; a marked line costs nothing.
3. **It gets every step of the thinker automatically.** The engine sends the thinker's thinking paragraphs, tool calls, results, its final answer, and "waiting for approval" to the talker as steers, batched every 1 to 2 seconds. The talker needs no status tool. It decides if an update is worth saying; the chattiness setting guides it.
4. **One talker, restarted.** An interruption stops its run; it starts again with your new words. No parallel talkers: they would contradict each other. (Open: a second warm talker if a restart is too slow.)
5. **Its own tools:** none, if we can. To share the thinking session's prompt cache, the fork keeps the same tool list, and the engine refuses any call the talker makes. (Open: read-only tools for quick answers.)

## Prompts and the cache

- The voice instructions live only in the voice session, as its last message. They are short: you are the voice of this session; speak briefly; never read code, paths, or tables aloud; how to write a `→ thinker:` line; approvals happen on screen.
- The thinking session gets only normal messages. Nothing is added to it or taken out of it, so the call does not invalidate its cache.
- When the talker uses the same model, the fork reuses the thinking session's cached prefix, which keep-warm keeps warm. Then a full fork starts fast too.
- **Cache warnings for the PR:** (a) a voice session that starts from a summary, or uses another model, starts with a cold cache; (b) lowering the thinker's thinking level for a call can drop part of its cache on some providers (Anthropic, for one).

## Turns and interruptions

Ported from Pipecat v1.17.0; the timings and the exact algorithm are in the research file.

- **Silero VAD** (about 2 MB): speech or no speech, every 32 ms. It catches an interruption at once.
- **Smart Turn v3.2 CPU** (about 8.7 MB, BSD-2-Clause): from the sound of the voice at a pause, it decides if the turn is finished. It does not need text, so it does not depend on which STT adds punctuation. A silence fallback of 3 s covers it when it says "not finished" wrongly.
- **No "I am done" button.** (Decision.)
- **An interruption:** stop the audio at once (target: under 200 ms), cancel the TTS stream and the talker's run, and keep in the voice session only the words that you actually heard (from the playback position and the TTS word timings). An interruption does not stop the thinker; the talker decides if it steers or stops it.
- **Backchannel ("uh-huh"):** the engine sometimes plays a short clip when Smart Turn says you paused but are not finished. The clips are made once, in the chosen voice. Setting: on or off.
- **Echo:** the browser's echo cancellation (`getUserMedia({ echoCancellation: true })`).

## Nudges (fixed text, no model)

- At the start, if you say nothing for a few seconds: a short line, such as "I'm here when you're ready."
- After 1 minute with no voice heard: "Are you still there? I can't hear you." It can also go as text, for a phone whose screen locked and stopped the audio.
- The call ends on hang up, or when you say goodbye: the talker answers that by itself, without an instruction.

## Safety

- **No spoken approvals.** (Decision.) Lancet Guard approvals happen on screen. The talker says only "it needs your approval on screen."
- Sender names and memories reach the sessions as they do now. No extra prompt.

## Where each engine runs

Each part (VAD, turn detection, STT, TTS) is an engine behind one interface. A call chooses a **host** for each part:

| Host | Examples |
|---|---|
| Browser | Silero VAD, Smart Turn (WASM), the browser's own STT and voices |
| Pi Pocket server | local models through `sherpa-onnx-node` and `onnxruntime-node` |
| A runner | the same local models on a linked computer, also the desktop app (later) |
| Cloud API | paid STT and TTS, with the keys on the server |

- **One model catalog** lists each model: files, sizes, SHA-256, license, engine, and the hosts that can run it. Every host reports which models it has and what it can run (CPU, free disk).
- **Download on demand**, on the host that will run it, when voice is turned on. Nothing ships with Pi Pocket. The server can ask a runner to download a model.
- **Desktop app override (Jon's rule):** the desktop app can replace any part of the call with its own native engine on that computer, whatever host the server chose (for example Monolith by default). Engines are found through one registry that a client can add to and put first, so the override is a hook, not a special case. Without the desktop app, the server's choice applies. The override is a toggle in voice settings (**Use this computer's engines**), on by default once it exists. Order of work: the pure browser path first, tested as the fallback; the desktop override comes after.
- **Configurable (Jon, for now: as much as possible):** each part (VAD, turn detection, STT, TTS, talker) has its engine, model, host, and the model's own options (dtype, device, voice, speed, thresholds) in settings. No model is fixed in code; the catalog lists them and the settings pick.
- **Choosing the host:** by default, the closest to the work. A session on a runner uses that runner's models if it has them, then the server, then a cloud API, then the browser. Voice settings can override this for each part. If a host goes offline during a call, the call moves to the next one and says so once on screen.
- **Audio path:** the browser sends audio to the server over one WebSocket. The server sends it to the chosen host. A runner gets it as one more stream on its existing link.
- **First version:** the browser, server, and cloud hosts. The runner host is the same interface, built later.
- **Runtime:** `sherpa-onnx-node` runs STT, TTS, and Silero VAD. The desktop app already downloads it on demand (`ENGINE_VERSION = "2.0.1"` and `silero_vad.onnx` in `pi-pocket-gui/src/main/dictation/dictation-catalog.ts`), so we reuse that catalog. sherpa-onnx has no API to run any ONNX model, so Smart Turn needs `onnxruntime-node` (server, runner) or `onnxruntime-web` (browser). Its only job is Smart Turn.

## Engines to start with

- **Paid TTS:** Cartesia Sonic 3.6 (streams text in, word timings, cancel). Compare: Inworld TTS-2 Flash (lower price), ElevenLabs Eleven v4 Turbo (top quality). Do not use OpenAI `gpt-4o-mini-tts`: it shuts down on 2027-01-06.
- **Paid STT:** Deepgram Flux (turn events built in). Compare: Soniox v6 (lower price).
- **Local TTS:** Kokoro-82M INT8 (132 MB) as the quality default; KittenTTS 0.8 Nano (31 MB) for a shared server. Try Pocket TTS INT8 (98 MB): it streams audio before it finishes a phrase.
- **Local STT:** the sherpa-onnx models that the desktop app already uses for dictation (Parakeet, Whisper).
- **Free fallbacks:** the browser's speech recognition and `speechSynthesis`.
- Order of work: APIs first, then local models.

## Voice settings (a new sheet)

- How the call starts: full fork, or summary and recent turns.
- Talker model and its thinking level, with recommended models.
- Thinker during calls: keep its level, or lower it to medium or low.
- Chattiness: quiet, milestones, narrate.
- Backchannel sounds: on or off.
- STT, TTS, VAD, and turn detection: engine and host for each; voice and speed; API keys.
- Models: download, remove, and disk use, for each host.
- Nudge timings.

## Measure before we choose defaults

Log each step of a turn: the last sample of your speech → turn end → final transcript → the talker's first words → first TTS byte → first sample played. Record p50 and p95, wrong cut-offs, and the time for an interruption to stop the audio. Measure CPU on opti2 with STT and TTS together. Target: under 1 s from the end of your speech to the first sound you hear.

## Open questions

- Read-only tools for the talker, or none.
- A second warm talker, if one restarted talker is too slow after an interruption.
- How much of the thinker's thinking to send to the talker: all of it, or a short version.
- What the thinker does with a voice steer that comes in the middle of a long tool run.
- A PiP call: PiP is the thinking session, and it can start other sessions. Its progress shows its own work, not that of the sessions it started.
- Core hooks that extensions need for this (audio WebSocket, the live answer stream, sending a message): built-in module `pocket-voice` first, open them to extensions later.
