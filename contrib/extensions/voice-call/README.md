# Voice Call

Talk with Pi by voice, hands free, in the session that the tab shows.

A phone button by the message box opens the call's panel. Tap **Start call**. You speak, and a fast talker model answers aloud in one to three sentences. When you ask for work, the talker sends your request to Pi as your own message. When you ask Pi to stop, it stops Pi's run. The talker hears what Pi says, and tells you about it.

## Install

Copy `voice-call.ts` and the `voice-call/` folder into `~/.pi-pocket/extensions/`. Then turn on **voice-call** in Menu → Extensions. It needs a Pi Pocket with `pocket.session` and `request.streamModel` (the release after 0.33.0).

## What a call can do as you

- A call sends messages, or stops a run, only in the session that the tab showed when you tapped **Start call**. Pi Pocket checks your rights for each message, as for one that you type.
- Your tap on **Start call** opens a grant. While the grant is open, an item under the message box says "Voice call: sending as you". Tap that item to end the grant. The call ends with it.
- The grant also ends when you end the call, go to another session, or close the tab. It ends after 10 minutes in which the call sends nothing and stops nothing, too.
- The talker sends only what you ask for. Each message that it sends shows in the session as your message, with "Sent to Pi" in the call's panel.
- The call acts only on a whole answer to your own words. It never acts on its answer to Pi's news, on an answer that failed or was cut off, or on one that you interrupted.
- Once Pi's words are part of the call, the talker could be led by them. From then on, the call does not act at once: it says the exact message, or that it will stop Pi, and waits. Say "yes" (or "send it" or "stop it" for that very action), or tap **Send** or **Stop**, to do it. A spoken yes counts only after the call has said the whole action; else tap the button. Say "no", or tap **Cancel**, to drop it. Anything else also drops it and is your next request.
- When an engine that you picked is not on the server any more, the call does not start until you pick another one. It never moves to **Browser dictation** on its own.

## Microphone

- The call uses the microphone only while a call is open. The browser asks you for it first.
- The call is half duplex: it does not listen while it thinks or speaks, so it does not hear itself. Speak after it is done. To cut it short, tap **Interrupt**: it stops at once and does nothing that it was about to do.
- **Browser dictation** is the browser's own speech recognition. In Chrome and Edge it sends the audio to the browser maker's speech service (Google or Microsoft). Use Moonshine or Whisper to keep the audio on this device.
- With **Moonshine** or **Whisper**, the audio stays on this device: the browser runs the engine, and no audio goes to the server or to another host.
- No audio is kept. The words that the call heard go to the talker model.

## Network

- **The talker.** Each line of the call (your words and what Pi said) goes from the browser to the Pi Pocket server. The server sends the call so far to the talker model, as one model call that you make. The model is the session's model, or the one in the setting **Talker model**. That model's provider gets the words, as it gets a message of yours. The cost counts as the session's spend. Nothing of the call goes into the transcript.
- **Engines that download.** Nothing downloads until the owner taps **Set up** on an engine in the panel. Then the server downloads the engine's files from `cdn.jsdelivr.net` and `huggingface.co`. Each file is pinned to a version or a commit, and the server checks its size and its SHA-256 (`voice-call/manifest.json`). The server keeps the files in `<data folder>/voice-call/`. The browser gets them only from the Pi Pocket server, checks the SHA-256 again, and keeps a copy in its cache. The trash button removes an engine's files from the server.
- **Browser voices** and **Browser dictation** use no download. Browser voices can be voices from the network, by the choice of the system.
- Nothing else goes to another host.

## Tested

In a throwaway Pi Pocket (a temporary data folder and port), in headless Chromium with a fake microphone: the owner set up each engine; a call heard "Please run the tests and tell me the result." with Moonshine, sent it to Pi as the owner's message, spoke the answer with Kitten, and told what Pi answered. Kokoro and Whisper were checked on the same sentence. A tap on the grant's item ended the call.

## Engines

| Engine                                                                           | Use                             | Download | Licence                                                                                               |
| -------------------------------------------------------------------------------- | ------------------------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| Browser dictation                                                                | Hear                            | none     | the browser's                                                                                         |
| Browser voices                                                                   | Speak                           | none     | the system's                                                                                          |
| Speech runtime: ONNX Runtime Web 1.22.0, Transformers.js 3.8.1, phonemizer 1.2.1 | needed by all engines below     | 13.5 MB  | MIT, Apache-2.0, Apache-2.0; phonemizer includes eSpeak NG (GPL-3.0-or-later) compiled to WebAssembly |
| Turn detection: Silero VAD v6, Smart Turn v3.2                                   | needed by Moonshine and Whisper | 11 MB    | MIT, BSD-2-Clause                                                                                     |
| Moonshine base (quantized)                                                       | Hear, English                   | 67 MB    | MIT                                                                                                   |
| Whisper base.en (quantized)                                                      | Hear, English                   | 80 MB    | MIT                                                                                                   |
| Kitten TTS nano 0.8 (int8), 8 voices                                             | Speak, English                  | 28 MB    | Apache-2.0                                                                                            |
| Kokoro 82M v1.0 (quantized), 5 voices                                            | Speak, English                  | 95 MB    | Apache-2.0                                                                                            |

All engines run in the browser, on the CPU (WebAssembly, one thread). A short sentence takes about one second on a laptop. They are slower on a phone.

## Settings

- **Talker model** (owner): the model that speaks in calls, as `provider/model`. Empty means the session's own model. Another model must be on the owner's list for subagents and linked sessions. A fast, small model answers soonest.

## Files

- `voice-call.ts`: the server part. It downloads and serves the engine files, and runs the talker.
- `voice-call/index.js`: the panel and the call.
- `voice-call/listen-worker.js`, `voice-call/speak-worker.js`, `voice-call/capture.js`: the engines, in workers and an audio worklet.
- `voice-call/runtime.js`: loads the downloaded files in a worker.
- `voice-call/manifest.json`: every file that it can download, with its address, size, and SHA-256.
- `voice-call/engines.js`, `voice-call/style.css`: the engine list and the panel's look.
- `NOTICE`: the credit for the code that it follows.
