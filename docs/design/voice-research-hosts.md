# Choose a host for Pi Pocket speech engines

**Recommendation:** Build and test the browser-only speech path first. Put the engine, model, host, and supported options for all five stages, including the talker, in settings. No model is fixed in code. Then add a shared native host for eligible calls. Use Silero VAD and Smart Turn v3.2 as CPU reference models. Try Parakeet TDT and Kokoro-82M on the GPU. Use a TypeScript service with separate native workers. Relay binary PCM through the server for remote speech. Add the desktop override later, as a setting that starts On and puts eligible desktop engines first.

**Scope:** Research checked on 2026-11-23. Package sizes below are compressed download sizes in decimal MB unless marked otherwise. Models, drivers, and dependencies are separate unless stated. No model was installed or timed for this report. A release archive, available execution provider, or file-size check does not prove that a model runs on the GPU.

**Read with:** [Voice calls design](voice-calls.md), [local TTS models, voice packs, licenses, and CPU benchmarks](voice-research-tts-local.md), and [cloud APIs and the Pipecat turn algorithm](voice-research-apis-turns.md). This report does not select new cloud products or repeat the turn algorithm.

## 1. Native runtimes

### ONNX Runtime for Node.js

The following table uses the **published npm package** `onnxruntime-node` **1.31.1 (2026-10-26)**. It reconciles the [package README][ort-node] with the [files in the tarball][ort-files] and the [install manifest][ort-manifest]. An execution provider (EP) runs supported parts of a graph on its device. The [EP documentation][ort-eps] is broader than the Node package.

| Host | CPU | CUDA | DirectML | CoreML | WebGPU |
|---|---|---|---|---|---|
| Windows x64 and arm64 | Yes | No in stock npm | Yes, bundled | No | Yes, experimental |
| Linux x64 | Yes | CUDA 12, postinstall download; TensorRT EP library comes with it | No | No | Yes, experimental |
| Linux arm64 | Yes | No in stock npm | No | No | No in this prebuilt npm version |
| macOS Apple silicon | Yes | No | No | Yes | Yes, experimental |
| macOS Intel | No binding in 1.31.1 | No | No | No binding | No binding |

The README still lists Intel Mac support. The 1.31.1 file list has **no** `darwin/x64/onnxruntime_binding.node`; [1.22.0 had it][ort-old]. The [1.22.0 Node README][ort-old-readme] also lists experimental WebGPU on Linux arm64. Neither statement describes the browser's `onnxruntime-web` package. Do not use an old Node matrix to select a host. A [custom native build][ort-build] can enable other EPs; native WebGPU uses [Dawn][ort-webgpu], not a browser or cross-origin isolation.

- **Install:** npm downloads about **115.4 MB** for the multi-platform package (**307.6 MB** unpacked). Linux x64 postinstall fetches a **244.9 MB** [NuGet GPU archive][ort-nuget] unless skipped. Use `--onnxruntime-node-install=skip` to omit the CUDA download. It does not remove the bundled EPs. The CUDA binaries need a compatible NVIDIA driver and matched CUDA 12 and cuDNN 9 runtime libraries, not `nvcc` to run. A source build is a separate step. See the [registry metadata][ort-reg], [installer][ort-install], and [CUDA requirements][ort-cuda].
- **Model scope:** This is a tensor API, not an audio server. The adapter must do feature extraction, supply state, run the graph, and interpret the result. Use it for [Smart Turn v3.2](voice-research-apis-turns.md#smart-turn-v32-cpu-typescript-inference-contract) and raw Silero graphs. It can also run exported STT and TTS graphs if the adapter provides the rest of the model pipeline. CoreML can use the CPU, GPU, or Apple Neural Engine. An EP can leave some nodes on the CPU. Check node placement and wall time on a real model. See the [Node binding][ort-backend], [CoreML options][ort-coreml], and [EP priority rules][ort-eps].
- **Streams:** There is no speech-stream limit or automatic multi-call batcher. Keep the model session warm; keep each call's tensors and buffers separate. Batch only graphs and states that support it. The Node binding defers `run()` to `setImmediate` but then calls native `run()` on that thread. Keep it off the app's event loop. [DirectML][ort-dml] requires sequential execution mode, no memory pattern optimization, and no simultaneous `Run()` calls on one session. Use a bounded queue before adding sessions. Each extra session can consume more memory. Check actual providers with `listSupportedBackends()` and a model health test, not just the install result. [Node source][ort-backend] · [ORT threading][ort-threads]

### `sherpa-onnx-node`

**2.0.3 (2026-11-22): treat the public npm build as CPU-only.** The wrapper selects an optional native package. The x64 native downloads are **9.0 MB Windows**, **11.3 MB Linux**, and **11.5 MB Intel Mac**; Apple silicon is **10.3 MB**. Linux and Windows arm64 packages also exist. The npm build workflows and package contents do not ship the CUDA/DirectML/CoreML EP builds. Passing a GPU provider name does not install a provider. Check for fallback to CPU in the native logs. [npm package][sherpa-npm] · [platform packages and build workflows][sherpa-builds] · [provider selection source][sherpa-provider]

| Host | GPU path outside the stock npm build |
|---|---|
| Linux x64 with NVIDIA | Use the C/C++ sidecar or build a compatible Node addon. The [2.0.3 release][sherpa-release] has CUDA 12/cuDNN 9 (**396.2 MB**) and CUDA 13/cuDNN 9 (**256.7 MB**) archives with ORT 1.28.2. Check the driver and runtime libraries for that release. No toolkit compiler is needed for an applicable prebuilt archive. |
| Linux arm64 with NVIDIA | The [release][sherpa-release] lists GPU builds with specific ORT versions. Match the Jetson/host libraries; do not reuse the Linux x64 package. |
| Windows x64 | [Build with CUDA][sherpa-win] and matched NVIDIA libraries, or build with the [DirectML CMake option][sherpa-cmake]. The Windows CUDA build instructions require a CUDA toolkit. A custom build and model test are required; the standard Windows npm package is not that build. |
| macOS | Use stock sherpa on CPU. No verified CoreML or Metal build for this Node addon. Use direct ORT/CoreML or a separate Metal runtime for a Mac GPU trial. [Build options][sherpa-cmake] · [Provider source][sherpa-provider] |

The API has [online recognizers, offline recognizers, VAD, and TTS examples][sherpa-js]. A streaming STT recognizer holds one stream state per call. Parakeet TDT and Whisper in the dictation catalog are **offline recognizers**; decode a turn or re-decode its prefix for partial text. The [online WebSocket server][sherpa-ws] groups ready streams in `DecodeStreams` up to its configured `max_batch_size`; it is not a measured call limit. TTS callbacks can return generated audio, but they do not make every model incrementally generate audio. See the [local TTS report](voice-research-tts-local.md#runtime-and-delivery) for this distinction. Do not share VAD buffers or TTS output state between calls. There is no generic Smart Turn graph API in this addon. [Node API][sherpa-js]

### Sidecars that are useful to Pi Pocket

A sidecar can use native libraries without making them part of the Node or Electron process. The size and concurrency figures below apply to the named implementations, not to all engines of that type.

| Runtime and version | OS, install, and GPU | Streaming and multiple users |
|---|---|---|
| **NeMo-Speech.cpp 0.3.0, 2026-10-30** — C++/ggml; STT and MagpieTTS | [Release assets][nemo-release]: Linux x64 CPU **9.6 MB**, Vulkan **19.5 MB**, CUDA **704 MB**; Windows x64 CPU **8.7 MB**, Vulkan **22.4 MB**, CUDA **509 MB**; Apple silicon Metal **7.2 MB**; Intel Mac CPU **7.7 MB**. Linux CUDA archives include runtime libraries but need a driver. Follow [install and build docs][nemo-install] for Windows dependencies and supported GPUs. Source CUDA builds need the toolkit; Vulkan builds need the SDK. | [Runtime and server][nemo-server] support cache-aware Nemotron STT and incremental Magpie audio. Parakeet TDT is a separate, turn-based choice for the pilot. HTTP, realtime WebSocket and optional Riva-compatible gRPC have different contracts. `s2s.max_streams` bounds VoiceChat streams; it is not a performance guarantee for simultaneous STT and TTS. The [batching test][nemo-batch] is a starting point for a capacity test. |
| **whisper.cpp 1.9.6, 2026-11-23** — C++ Whisper | CUDA and Vulkan on Linux and Windows; Metal on Mac, with optional Core ML encoder support on Apple silicon. Run on CPU on all three. Use a platform build or a supported container. The [tag][whisper-release] lists no binary assets in the release metadata; there is no single download size. The [build instructions][whisper-cpp] require the CUDA toolkit for a CUDA build. The [turbo model file][whisper-weights] is about **1.6 GB** before quantization. | [Mic stream example][whisper-stream] samples and re-decodes audio; it is not a cache-aware streaming model. The [HTTP server][whisper-server] locks the one model for `/inference`. Concurrent HTTP requests do not give concurrent GPU inference in that process. More workers mean more model contexts. |
| **transcribe.cpp 0.4.2, 2026-11-12** — C++/ggml; useful for Canary comparisons | [Release][transcribe-release]: Linux/Windows x64 CPU/Vulkan **22.6/18.1 MB**, CUDA **203/203 MB**; Mac arm64 Metal **2.5 MB**, Intel CPU **1.6 MB**. Use a prebuilt library and driver; the [CUDA build][transcribe-home] uses the toolkit. | Use a native library or worker adapter, not a shared-call service assumption. Streaming depends on the model and API. [Canary here][canary-cpp] accepts finite audio, not a realtime stream. No verified live-call capacity for this release. |
| **faster-whisper 1.2.1, 2025-10-31** with **CTranslate2 4.9.1, 2026-11-22** — Python reference | [Python wheel][fw-pypi] **1.1 MB**; [CTranslate2 Python 3.12 wheels][ct2-pypi] Linux x64 **28.3 MB**, Windows x64 **23.1 MB**, Apple silicon **1.7 MB**. Extra wheels and Whisper weights are separate. NVIDIA CUDA on Linux/Windows needs matching CUDA 12 and cuDNN 9 libraries. The CTranslate2 4.9.1 Apple silicon wheel includes experimental Metal Performance Shaders (MPS). It needs explicit `device="mps"`; `auto` still selects CPU. Verify the faster-whisper adapter on MPS before listing it as ready. A wheel does not need `nvcc` to run. [GPU requirements][faster] · [CTranslate2 4.9.1 hardware][ct2-hw] | Segments yield as decode progresses. This is not streaming mic input; use an app buffer or a separate streaming wrapper. `BatchedInferencePipeline` batches segments, not Pi Pocket calls by itself. [CTranslate2 parallel workers][ct2-parallel] can process independent requests; limit queued batches and tune worker count on the target. |
| **Kokoro-FastAPI 0.10.0, 2026-11-08** — Python reference | [Release and install][kokoro-api]: Linux containers for CPU, NVIDIA CUDA, and AMD ROCm. For Windows GPU, use WSL2 with GPU support; do not assume a native Windows service or a Mac Metal container. The GPU image brings its user-space runtime; the host needs a compatible driver. Container downloads depend on the image tag/digest and platform. Use the [registry package][kokoro-image] for the selected digest; the TTS weights are not the whole image. | The local HTTP API streams audio after it has enough text for a piece. Its OpenAI-compatible path starts from a text request, not a bidirectional token stream. No tested capacity for Pi Pocket calls. Run it as a reference for latency and memory, not as the default TypeScript deployment. [API and benchmark source][kokoro-api] |
| **Kyutai delayed-streams STT, June 2025 models** — Rust `moshi-server` | [Rust server][kyutai-repo]: build with Cargo and CUDA on a supported NVIDIA host; it needs `nvcc` and the driver. A Metal feature exists in the [Rust code][moshi-metal]; verify the STT adapter before treating it as a Mac default. No verified Windows distribution in the cited recipe. The full STT 1B weights plus Mimi are **2.36 GB**; 2.6B plus Mimi are **5.62 GB**. [1B files][kyutai-1-files] · [2.6B files][kyutai-26-files] | WebSocket streaming with per-call state and explicit batched inference. The authors report **64 streams at 3× real time on L40S** in their server, and **400 realtime streams on H100** in their batching result. This is not an RTX capacity figure. [Author results][kyutai-repo] |

[llama.cpp 1.0.0 (2026-11-13)][llama-release] has a [TTS demo][llama-tts] for GGUF audio models. Its WAV-output example does not establish a bounded, streaming multi-user TTS service. For a C++ TTS trial with supported OS packages, chunk output, and reported speed, use NeMo-Speech.cpp/MagpieTTS instead. The [local TTS report](voice-research-tts-local.md#model-details-and-sources) covers the other GGUF models. For a small CPU TTS fallback, the current [Piper Python 1.8.0 release (2026-09-04)][piper-release] has wheels of about **34 MB**. Its [API][piper-api] yields chunks and supports CUDA with `onnxruntime-gpu` on Linux and Windows. Use CPU on macOS. Neither the Piper API nor its wheel proves multi-call capacity.

## 2. Published speed and memory measurements

**Read the units first.** RTF is compute or elapsed time divided by audio duration. A lower RTF is better. Some sources give its inverse (RTFx, higher is better). For TTS, time to first audio (TTFA) needs a stated start and end. For STT, compare chunk compute, first partial text, and time to final text separately. File transcription RTF does not include the time to collect the audio. The VRAM numbers below are from the cited measurements, not from the size of the weight file. A dash means no usable number in that source.

### TTS

The [earlier CPU results and model sizes](voice-research-tts-local.md#rank-the-options-on-the-constraints-that-matter) cover Kokoro, Pocket TTS, Kitten, and Piper. The following results add evidence about host deployment. They do not rank the quality of voices.

| Model | Published CPU or GPU results useful for the host decision |
|---|---|
| **Kokoro-82M v1.0** | NVIDIA's [Windows NVIGI plugin measurements, June 2026][nvigi] report RTF **0.045** on RTX 4090 and **0.089** on RTX 3070 Ti, mean VRAM **2,083 MB** and **1,170 MB**. No TTFA or simultaneous calls in that table. This is an optimized plugin, not stock sherpa. [Kokoro-FastAPI logs][kokoro-logs] record approximately **0.11 s median to first chunk** for their five 10-token runs. Their [long-text bench][kokoro-api] identifies Windows 11/WSL2, RTX 4060 Ti, and i7-11700. The [CPU/GPU RTF logs][kokoro-stats] both round to **0.02**, with different text lengths; do not use them as a matched GPU speedup. The FastAPI model-unload test reports **3.11–3.98 GB** loaded with a **2.37 GB** floor and approximately **5 s** to reload. It is a separate workload. |
| **Pocket TTS / KittenTTS Nano 0.8 INT8 / Piper** | See the [CPU results and editions](voice-research-tts-local.md#recommendation). In a different system test, [Picovoice][picovoice] measures **1.71 s / 10.48 s / 1.72 s** from the LLM's first token to speech, respectively; Kokoro is **3.66 s**. This includes the adapter's wait for text and the app's output path. It is **not** model TTFA, and does not show that Kitten takes 10 s to generate a short sentence. No comparable RTX RTF, first chunk, and peak VRAM set was verified for these three models. Measure the exact model build before assigning GPU slots. |
| **MagpieTTS Multilingual 357M v2607**, a GPU comparison engine | [NeMo-Speech.cpp 0.3.0 measurements][nemo-bench] on Q8_0: RTX 4090 **8.6 ms mean / 9.4 ms p99 TTFA**, **59.8×** real time (RTF **0.017**). Core i7-11700K, eight threads: **203.4 ms mean / 238.2 ms p99**, **2.72×** (RTF **0.37**). Benchmark first audio is not browser playback. Peak VRAM: —. |

### STT

| Model and measurement source | Consumer GPU | CPU, latency and limits |
|---|---|---|
| **Parakeet TDT 0.6B v3**, [model card][parakeet] and [sidecar author's 2026-10-05 paired trial][parakeet-trial] | RTX 3060 12 GB, warm batch 1, 50 short clean clips from one speaker: **128.8×** via ORT 1.23.2 CUDA FP32 (RTF **0.0078**), **159.8×** via TensorRT FP16 encoder + CUDA FP32 decoder (**0.0063**). Sampled added peak **3,137 / 1,973 MiB** above a busy baseline. HTTP CUDA path **126.35×** in the same trial. | [Sidecar CPU INT8 results][parakeet-sidecar]: about **29.7×** on i7-12700KF and **17×** on i7-4790 in the cited file workload. Not the same GPU corpus and not a sherpa-on-Node test. No time to first partial or p95 end-of-turn result. In Pi Pocket use as a final turn recognizer first. |
| **Whisper large-v3 turbo**, [OpenAI card][whisper-openai] and [CTranslate2 test log, 2024-10-01][whisper-turbo] | A first-hand faster-whisper issue report gives FP16 **19.16 s** (**0.025 RTF**) on a 13-minute file, **2,537 MB** peak. INT8 **19.59 s**, **1,545 MB**. This is a contributor test; the first post does not identify its GPU clearly. A [separate RTX 3060 Laptop test][whisper-3060] gives **38.99 s** INT8 sequential inference on its French test file, excluding **7.15 s** load. Do not combine the memory from one test with the time from the other. | [transcribe.cpp Q8_0][whisper-cpp-bench] on M4 Max: **2.85 s CPU** for an 11 s clip (RTF **0.26**), versus **304 ms on Metal** (RTF **0.028**). These are warm file timings, not the same build as the RTX test. Measure the actual CPU fallback and time to final text for short calls. |
| **Moonshine**, [Voice 0.1.6, 2026-11-06][moon-release] | No matched RTX result and peak VRAM verified for the upstream streaming models. Do not apply figures for the old offline Base graph to the current streaming models. | The [author's streaming benchmark notes][moon-bench] give **56–83 ms** on a MacBook Pro across three Medium Streaming runs. The timer starts when the library decides the line is complete, not at the last spoken sample. It is not RTF. Use a small streaming model as a CPU comparison; verify English accuracy on call audio. See the [Moonshine v2 paper][moon-paper] for the streaming model design. |
| **Canary 180M Flash / 1B v2**, [transcribe.cpp results][canary-small] · [1B results][canary-v2] | Q8_0 on M4 Max **Metal**, warmed 11 s clip: **64.0 / 105.1 ms** (RTF **0.0058 / 0.0096**), measured 2026-09-14. This is a consumer GPU result, not RTX. NVIDIA's [180M Flash card (2025-03)][canary-card] reports **1,233×** on A100, batch 128. That is batch throughput, not turn latency. Peak VRAM: —. | Same clip on M4 Max CPU: **127.8 / 415.1 ms** (RTF **0.012 / 0.038**); Ryzen 7 PRO 4750U CPU: **438 ms / 1.15 s**. Short file benchmark. Use Canary only if translation or its languages justify the extra adapter. No native realtime stream in this port. |
| **Nemotron Speech Streaming EN 0.6B**, [NeMo-Speech.cpp 0.3.0][nemo-bench] | RTX 4090 Q8_0, **160 ms** input chunk: **2.3 ms mean / 2.8 ms p99** compute, **66.6×** measured throughput (RTF **0.015**). At 1.12 s chunks: **3.4 ms** compute and **238.4×**, with more audio to collect first. Peak VRAM: —. | i7-11700K, eight threads, 160 ms chunks: **27.0 ms mean / 28.9 ms p99**, **5.6×** throughput (RTF **0.18**). The 160 ms chunk and context are not included in the 2.3 ms GPU compute time. This is a useful true-streaming comparison for Parakeet. Do not apply the English model's timings to [Nemotron 3.5 multilingual][nemotron35]. |
| **Kyutai streaming STT 1B and 2.6B**, [model cards][kyutai-1] · [2.6B][kyutai-26] | The models have **0.5 s / 2.5 s** text delay, respectively. These are model offsets, before network and queue costs. See the L40S/H100 batching data in §1. No verified corresponding RTX RTF or peak VRAM. | No comparable CPU service result verified. The 1B model is the only one of these two to trial for low-latency English/French calls. Keep Smart Turn as the turn authority in that comparison. |

**Interpretation:** No single-stream RTF proves that a host can serve `1/RTF` calls. Calls share GPU memory, CPU feature extraction, queues, and TTS bursts. Estimate capacity with mixed STT/TTS turns, not with offline transcription of a long file. The [NeMo benchmark][nemo-bench] and the [Parakeet trial][parakeet-trial] state their test conditions and do not supply a Pi Pocket capacity limit.

## 3. Browser and Electron limits

- **WASM and WebGPU are different paths.** [ORT Web flags][web-flags] require `crossOriginIsolated` for WASM threads. This accounts for the prototype's one thread on the current Pi Pocket page. A worker can keep inference off the UI thread; it does not unlock extra WASM threads. The WASM proxy flag does not work with the WebGPU EP. Load the WebGPU runtime directly in a worker if the browser and policy support it. WebGPU requires a [secure context and usable adapter][webgpu-spec], not cross-origin isolation for the GPU API itself. Test the exact exported graph; [ORT operator coverage][web-ops] and transfer costs matter.
- **Measure rather than infer a native speedup.** The [Quick TTS author's test][quick-tts] gives roughly **300 ms** warm first audio for 200 characters and **6×** long-text throughput for Kokoro WebGPU on Chrome 134 and RTX 4070. It is a single-tester browser measurement. Its memory figure is browser task-manager memory, not peak VRAM. The native Kokoro figures in §2 use other hardware and inputs. No matched WebGPU/native ratio was verified for this stack. [parakeet.js][parakeet-web] uses a WebGPU encoder and WASM decoder in its normal GPU mode. Another [Parakeet Web implementation][parakeet-web-test] documents that pausing page animations changed its WebGPU result materially. Use a same-machine test with the same graph, dtype, prompts, and warm-up to make a comparison.
- **Classic isolation:** On a trusted HTTPS top document, set `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` or `credentialless`. Do not deny `cross-origin-isolated` through Permissions Policy. The page must check `self.crossOriginIsolated`. Frames that need the capability also need applicable permissions delegation and compatible embedding policy. `same-origin` can sever cross-origin opener relationships, for example in a popup sign-in flow. `require-corp` blocks cross-origin `no-cors` resources without compatible CORP. For CORS loads, request CORS explicitly and arrange `Access-Control-Allow-Origin` on the resource. Test CDN scripts, WASM, model fetches, workers, fonts, and nested frames. [HTML Standard][html-isolation] · [COEP rules][coep] · [Permissions Policy][isolation-perm]
- **Credentialless and document policies:** `COEP: credentialless` permits cross-origin `no-cors` subresources without CORP, but strips their credentials. It does not remove CORS checks or fix a cross-origin iframe that lacks the needed policy. [The separate `iframe credentialless` feature][iframe-credentialless] can embed a third-party frame without its normal cookies or storage, where supported. Chrome **137 desktop** introduced [`Document-Isolation-Policy`][dip] (2025): `isolate-and-require-corp` and `isolate-and-credentialless`. It removes the COOP requirement and the need to make other frames support COEP. The isolated document still has resource rules and loses synchronous DOM access to non-isolated same-origin frames. This is **not** the `Document-Policy` header and is not a cross-browser substitute. Do not enable any of these across Pi Pocket until sign-in, [sandboxed artifact frames][pp-artifacts], and assets pass tests.
- **Electron can opt in, but does not need to.** An Electron window can load an isolated response from the server or a controlled origin. [`session.webRequest.onHeadersReceived`][electron-headers] can add the headers before a trusted app page loads. This does not make third-party scripts or frames compliant. Apply headers to an allowlisted view and test `crossOriginIsolated`, opener flows, and subresources. The checked [desktop code][gui-package] uses Electron **45.1.0 (2026-10-27)**. Keep sandbox, `contextIsolation`, and `nodeIntegration: false`. Electron's [context isolation][electron-ipc] separates page and preload JavaScript; it is **not** browser cross-origin isolation. The proposed native engine bridge works without COOP or COEP.

## 4. Transport from the browser to the host

| Transport | Costs and implications |
|---|---|
| **Secure WebSocket (WSS), binary PCM16** | 16 kHz mono mic audio costs **256 kbit/s** (640 bytes per 20 ms). 24 kHz mono output costs **384 kbit/s**, before headers. PCM has no codec delay. A new 20 ms packet can wait up to 20 ms for samples, plus device, network, queue, and playback delay. WebSocket is ordered over TCP. A lost TCP segment can block later audio on that connection. Use bounded queues and monitor `bufferedAmount`; the [browser WebSocket API][ws-api] does not supply receive backpressure. [RFC 6455 (2011)][rfc6455] |
| **WSS with Opus** | Opus can save bandwidth. [RFC 7587 (2015)][rfc7587] gives **16–20 kbit/s** for wideband speech around a 20 ms frame size. [RFC 6716 (2012)][rfc6716] gives **5–65.2 ms** algorithmic delay across configurations. Budget the selected frame and codec lookahead; do not add that full range to every 20 ms frame. TCP still has head-of-line blocking. Negotiate timestamps and frame format. A `MediaRecorder` WebM/Opus chunk is not a bare Opus packet and its [`timeslice`][recorder] is not exact. It is not a latency clock. |
| **WebRTC audio tracks, usually Opus** | [WebRTC][webrtc] selects a path using ICE, uses secure RTP media, and can use UDP directly or fall back through TURN. Audio has playout timing, jitter buffering, loss handling, and bitrate adaptation. Codec and jitter buffers still cost time. There is no fixed end-to-end latency for either transport. From [WebRTC Stats][rtc-stats], use `jitterBufferDelay / jitterBufferEmittedCount` for the receiver's mean playout buffer delay and ICE/RTCP RTT for network checks. The rate of lost or concealed samples matters too. |

[Pipecat SmallWebRTC][pipecat-small] uses `aiortc` and connects the client to the bot, with a signaling path and STUN/TURN when needed. [DailyTransport][pipecat-daily] uses Daily's WebRTC service. Pipecat also has a [FastAPI WebSocket transport][pipecat-ws]; it does not give sockets WebRTC media behavior. [LiveKit][livekit] uses WebRTC media tracks and an [SFU][livekit-sfu] between the browser and agent. Link data channels are not the audio path. LiveKit recommends WebRTC for client audio on lossy links in its [engineering comparison][livekit-ws]. This is an architecture comparison, not a fixed millisecond advantage.

**Relay first.** [Pi Pocket runners][pp-runners] connect out over one WebSocket, with no listening port on the runner. A browser-to-server WSS and a speech stream on that existing link preserve that property. For speech on the server, the second hop is absent. For speech on a runner, one-way network time is roughly browser-to-server plus server-to-runner, plus relay work and queues. Reply audio travels back in the other direction. The server sees the audio on this path. Voice traffic shares the runner's TCP ordering with its other traffic. A priority queue helps only **before** bytes enter the socket; it cannot undo TCP blocking. Cap voice buffers and test concurrent runner tool output. Do not send late speech after a reconnect.

**Make a direct path an option after tests.** A browser-to-host WebRTC connection can bypass the server media relay when ICE finds a suitable path. Use the server for authorization and signaling. TURN can still relay, and the host must run a WebRTC endpoint. A direct WebSocket would need a separately reachable and authenticated TLS endpoint; the current runner link does not provide that. Compare relay and direct paths with the [same timing points as the draft](voice-calls.md#measure-before-we-choose-defaults), including buffer occupancy and packet loss. Prefer WebRTC sooner if phone tests show repeated TCP stalls or poor interruption times.

## 5. Architecture and rollout

### One registry, one call contract

1. **Separate host choice from session location.** Let an administrator choose a default speech host. The server or an opted-in runner can serve calls even when their sessions use other computers. Advertise verified model variants, devices, formats, warm state, and available slots. A runner owner must grant speech use explicitly. The [existing runner permissions][pp-runners] govern code and sessions; speech use must not grant either. Authorize each call and apply quotas. Keep cloud keys on the server as in the [voice design](voice-calls.md#where-each-engine-runs).
2. **Use one registry for all five stages.** A `CallEngineRegistry` has `register(stage, factory, priority)` and `resolve(stage, callRequirements)`. The stages are `vad`, `turn`, `stt`, `tts`, and `talker`. Each adapter opens an independent call session with a common open/abort/close lifecycle and typed stage events. Prefer one host for adjacent audio stages when the settings allow it. Do not send audio to a host that does not use it.
3. **Make timing and cancellation explicit.** Carry sample rate, sequence, sample position, partial/final transcripts, turn decisions, talker text deltas, audio chunks, and cancellation. Use a call and generation ID to reject late output. The selected turn engine owns boundaries. A provider with inseparable endpointing is eligible only when that combination is selected. Keep a bounded audio ring if a remote stage needs prior samples. Switch engines at a turn boundary when possible. On a crash, stop playback, discard stale state, and show the new host. A local-only setting must not send audio to a remote fallback.
4. **Keep native inference out of the web server.** Use the same TypeScript supervisor on the server and each runner. Start native workers on demand. Use a local pipe or authenticated loopback service. Keep model weights warm and per-call state separate. Bound queues and allow only short, measured micro-batches. Give turn decisions and cancellation priority over long jobs. Keep call audio out of logs and persistent runner jobs. Pi Pocket controls the talker session on the server. The selected `talker` host controls where text inference runs, not where the session state or approvals live.

### Configuration: catalog and settings

- **Catalog:** Give each model a stable ID and a revision. List its stage, supported engine adapters and versions, artifact variants, and host or device requirements. For downloads, list the source, size, SHA-256, license, and required files. For hosted models, list the provider model ID and an approved endpoint reference. Include languages, voice IDs, audio formats, and streaming capabilities. Store presets and suggested defaults as catalog data, not model constants in the call code. A new version of an already supported model family should need a data change, not a code change. An incompatible family can need a new adapter. The [desktop dictation catalog][gui-models] is a starting point for verified downloads; [Pi's model catalog][pi-model-config] provides provider and model metadata for the talker.
- **Settings:** For each stage, store an `engineId`, `modelId`, `hostId` or `Auto`, variant, and a typed options object. Add an ordered fallback list. Expose the options that the selected adapter, model, and host support. For example, show a voice and speed for a TTS model, a probability threshold and timing limits for VAD or turn detection, and thinking level for the talker. Store units, ranges, enums, and defaults with each option. Make clear whether a control selects a weight variant, sets a load option, or changes one request. `dtype` is not always a compute flag. The catalog can select an INT8 ONNX or Q8 GGUF artifact; only show a separate compute-precision control on runtimes that expose one.
- **Resolution:** Check permissions and privacy first. An explicit stage pin takes priority over `Auto`; only its configured fallbacks may replace it. The **Browser only** speech preset permits only browser speech fallbacks. For `Auto`, choose a healthy compatible desktop entry when the toggle is On, then the server's configured default, then allowed fallback entries. Use fallback settings for the fallback model; do not copy voice IDs or thresholds between unrelated models. Validate again on the execution host. Show the resolved engine, model, host, device, and variant, and report any fallback. Freeze the choices and fallback order for the call. Apply settings changes on the next call. Do not let a settings value supply an arbitrary executable, file path, provider URL, or secret.
- **Talker:** Make provider adapter, model, host, and supported generation options configurable in the same UI. The first profile uses the existing Pi provider path to a cloud model. It does not hard-code which model or provider to use. A later profile can target an approved local endpoint on the server or a runner if it implements the same streamed text and cancellation contract. Select the talker independently of the thinker. Keep its tool and approval rules unchanged. [Talker design](voice-calls.md#the-talker) · [Pi 1.6.0 model configuration][pi-model-config] · [Pi SDK][pi-sdk]

### Runtime options

Expose these controls only where the pinned runtime and model support them. Keep host-wide settings, such as thread pools and maximum batches, under administrator control.

| Runtime | Controls the adapter can map |
|---|---|
| **ORT Node 1.31.1 and ORT Web 1.22.0** | Select the ONNX artifact, then `executionProviders`. Node exposes thread and graph optimization settings and EP-specific settings such as CUDA `deviceId`. Web exposes `wasm` or `webgpu` and `env.wasm.numThreads`, subject to browser isolation. No general precision selector converts the loaded ONNX graph. With raw ONNX VAD or Smart Turn, apply probability and timing thresholds in the model adapter, not as ORT session flags. [Node types][ort-session-options] · [Web flags][web-flags] · [Smart Turn contract](voice-research-apis-turns.md#smart-turn-v32-cpu-typescript-inference-contract) |
| **Transformers.js 3.8.1 and kokoro-js 1.2.1** | Select the model ID, `device` and available `dtype` variants. Transformers.js can accept separate dtypes for model modules. kokoro-js exposes `voice` and `speed` on generation and streaming. Do not offer a dtype or device combination that the installed graph cannot run. [Transformers.js dtypes][transformers-dtypes] · [kokoro-js API][kokoro-js-options] |
| **Browser speech services** | The browser or OS supplies the recognized speech service and exposed voices. Map language where supported, and TTS `voice`, `rate`, and `pitch`. There is no portable choice of an arbitrary STT checkpoint, dtype, or GPU. A browser API is not proof that processing is local. [Web Speech API][web-speech] |
| **sherpa-onnx-node 2.0.3** | Map model family files and `provider`/`numThreads`. The provider depends on the build in §1. VAD exposes `threshold`, `minSpeechDuration`, and `minSilenceDuration`. STT exposes decoding controls where the recognizer supports them. TTS exposes speaker `sid` and `speed` where the model supports them. Choose the ONNX precision by file variant. [Node types][sherpa-options] · [TTS model limits][sherpa-tts-options] |
| **NeMo-Speech.cpp 0.3.0 and transcribe.cpp 0.4.2** | Select the GGUF file/quantization, backend or device, and worker thread settings. NeMo exposes Nemotron `rnnt_right_context`, which changes the input chunk and latency. In transcribe.cpp, a model can require a language hint; select it only where supported. Do not infer that every GGUF backend exposes the same voice or decoding options. [NeMo server][nemo-server] · [NeMo flags][nemo-bench] · [transcribe.cpp API][transcribe-options] |
| **whisper.cpp 1.9.6 and faster-whisper 1.2.1** | whisper.cpp exposes model file, GPU enable/disable, language, beam size, and optional VAD model/thresholds. faster-whisper exposes `device`, `device_index`, `compute_type`, threads and workers, plus language, beam size and optional VAD parameters. Query supported compute types; CTranslate2 MPS can resolve an INT8 request to FP16. Keep these VAD options separate from the call's VAD and turn engines. Do not make an STT adapter trim or end a turn unless the profile selects that behavior. [whisper.cpp server flags][whisper-server-options] · [faster-whisper API][fw-options] · [CTranslate2 precision][ct2-quantization] |
| **Kokoro-FastAPI 0.10.0 and Piper 1.8.0** | Kokoro-FastAPI selects a deployed model name, `voice`, `speed`, and output format. Device and model installation belong to the service, not to an individual request. Piper selects the ONNX voice pack and `use_cuda` at load. Its synthesis controls include `speaker_id`, `length_scale`, and `noise_scale`. More `length_scale` means slower speech. [Kokoro request schema][kokoro-options] · [Piper API][piper-api] · [Piper options][piper-options] |
| **Kyutai streaming STT and llama.cpp 1.0.0 TTS demo** | Kyutai's Rust service config sets the model and tokenizer files, batch size, and an ASR delay that must match the checkpoint. Do not offer that delay as a generic VAD threshold. The llama.cpp TTS demo accepts a GGUF variant, GPU offload options and model-specific controls such as language or a reference voice. Refer to §1 before treating the demo as a production engine. [Kyutai config][kyutai-config] · [llama.cpp TTS options][llama-tts] |
| **Cloud speech and talker** | Use only the model, voice, speed, language, and endpointing controls that each cloud API exposes. Do not show a local device or dtype for a managed service that does not expose them. With Pi, expose the model's supported thinking levels, output token limit, and supported sampling options. A local talker server such as `llama-server` can separately select a GGUF file, device, GPU layers, and context size at load. [Cloud speech options](voice-research-apis-turns.md) · [Pi options][pi-model-config] · [llama-server options][llama-server-options] |

### Desktop override: a registry hook, not a second pipeline

The app already uses pinned, SHA-256-checked downloads for [sherpa-onnx-node 2.0.1 and Silero][gui-models]. Its [dictation worker][gui-worker] uses CPU, accepts 16 kHz audio, runs an offline recognizer, and handles one active dictation. The [preload][gui-preload] offers a `SpeechRecognition` substitute for dictation. That substitute cannot implement turn detection and TTS. Reuse its catalog, download checks, worker lifecycle, and top-frame/origin checks; do not reuse its single-session API for calls.

- **App:** Extend the existing [embedder capability contract][pp-embed] with a versioned `speechEngines` capability. Through the isolated preload, expose discovery and typed `open`, audio/text input, output, `abort`, and `close` methods. Run the native engines in a utility process, not in the renderer. Advertise the installed VAD, turn, STT, and TTS engines independently. For example, use sherpa for VAD and STT, ORT for Smart Turn, and a native Kokoro adapter for TTS. Use narrow IPC for control and bounded typed arrays or an [Electron MessagePort][electron-ports] for audio. Validate the top frame, server origin, call ID, engine ID, format, and size in the main process. Close ports and stop workers on navigation or call end. Do not expose generic IPC or Node objects. Prefer IPC to a loopback WebSocket; a socket alternative must also authenticate the page and pass browser connectivity and CSP checks.
- **Page and setting:** Add **Use this computer's engines** later, after the browser fallback passes its tests. The setting defaults to **On** once the capability exists. Before opening a call, check the setting and feature-detect `window.pocketHost.speechEngines`. When On, wrap the advertised native engines and insert them before the server default for each eligible `Auto` speech stage. When Off, do not register those entries. The normal profile applies; Off does not force the browser. The **Browser only** preset selects the browser for all four speech stages. The setting does not change the separately selected talker. A missing, older, or busy app follows the same registry fallback rules as any other entry.
- **Audio path:** The page still owns mic permission, frame capture, and speaker playback. Send only the input each selected engine needs. Desktop Smart Turn and Desktop TTS can run next to server STT. If all four speech stages run on the desktop, the page sends no mic or TTS audio to the server or Monolith. A remote talker still receives text. No Electron-specific branch bypasses the registry.

### First engines and release checks

| Order | What to try and what must pass |
|---|---|
| **1. Build and test the browser fallback** | Use the catalog and settings for all five stages from the first build. For **Browser only**, run VAD, turn detection, STT, and TTS in the page's browser engines. Use the configured cloud talker via Pi Pocket; only the speech path is browser-only. Test a full call on a phone and in a desktop browser with no IPC, runner worker, or remote speech service. Test one-thread WASM without isolation and with WebGPU unavailable. Check model load failures, mic permission, playback, interruptions, and turn accuracy. Keep this preset as a regression test and fallback. [Browser runtime limits](#3-browser-and-electron-limits) |
| **2. Add a selectable native speech host** | Start with a catalog profile for sherpa Silero VAD, ORT Smart Turn v3.2 CPU, Parakeet TDT v3 INT8, and Kokoro. On Linux NVIDIA, test a sherpa CUDA sidecar with compatible exports. On Monolith with NVIDIA, try [NeMo-Speech.cpp STT][nemo-release] and test Kokoro with [ORT DirectML][ort-dml] or a matched sherpa GPU build. On Apple silicon, test CoreML or a [Metal sidecar][nemo-install]. Confirm device placement and compare against the CPU profile. Keep the browser preset available. Do not require Python on client hosts. |
| **3. Add the desktop override** | Add the native bridge and default-On toggle only after the browser fallback works without either. Test an eligible desktop engine taking priority over Monolith for each of the four speech stages. Test a mixed profile, all four local, the toggle Off, the browser preset, and a failed desktop engine. Confirm the actual host and that no call audio crosses the network when all four speech stages are local. [Embedder contract][pp-embed] |
| **4. Test real calls; then raise capacity** | Run 1, 2, 4, then more simultaneous calls. Test Windows, Linux, Mac, and a phone on Wi-Fi and cellular. Report cold load separately from warm p50/p95 from last mic sample to first sound. Record stage times, queue delay, interruption delay, wrong endpoints, audio drops, CPU, and VRAM. Include another app using the GPU, lost links, and reconnect. Set the call limit from these data. [Design targets](voice-calls.md#measure-before-we-choose-defaults) |
| **5. Add alternatives for a measured need** | Try Nemotron for partial text, MagpieTTS for GPU first audio, or Pocket TTS when buffering text delays the reply. Use the [cloud API report](voice-research-apis-turns.md#recommendations) for provider choices. Require consent for cloud speech fallback, separate from the talker. Verify that a browser or OS speech service is local before using it in a local-only profile. Revisit Opus and WebRTC if bandwidth or TCP stalls are the measured limit. |

**Main risks:** Drivers and execution providers can fail or use the CPU without a speed gain. A GPU may run out of memory when STT and TTS peak together. A runner can sleep or share its link with tool traffic. Small chunks, cancellation, and bounded admission protect calls better than promised stream counts. A failed or unavailable local engine must not change the privacy policy. Test those failures before using a chosen host as the default for everyone.

[pp-runners]: https://github.com/vitalNohj/pi-pocket/blob/4da60ff0fbe1550c59d30edc8a3718a1a59a9495/docs/runners.md
[pp-embed]: https://github.com/vitalNohj/pi-pocket/blob/4da60ff0fbe1550c59d30edc8a3718a1a59a9495/docs/embedders.md
[pp-artifacts]: https://github.com/vitalNohj/pi-pocket/blob/4da60ff0fbe1550c59d30edc8a3718a1a59a9495/src/server/http/artifact-assets.ts
[gui-models]: https://github.com/vitalNohj/pi-pocket-desktop/blob/2c3d841faeca4bb54711ba8d19af4c4937234eb3/src/main/dictation/dictation-catalog.ts
[gui-worker]: https://github.com/vitalNohj/pi-pocket-desktop/blob/2c3d841faeca4bb54711ba8d19af4c4937234eb3/src/main/dictation/dictation-worker.ts
[gui-preload]: https://github.com/vitalNohj/pi-pocket-desktop/blob/2c3d841faeca4bb54711ba8d19af4c4937234eb3/src/preload/server.ts
[gui-package]: https://github.com/vitalNohj/pi-pocket-desktop/blob/2c3d841faeca4bb54711ba8d19af4c4937234eb3/package.json
[ort-node]: https://unpkg.com/onnxruntime-node@1.31.1/README.md
[ort-files]: https://unpkg.com/onnxruntime-node@1.31.1/?meta
[ort-manifest]: https://unpkg.com/onnxruntime-node@1.31.1/script/install-metadata.js
[ort-install]: https://unpkg.com/onnxruntime-node@1.31.1/script/install.js
[ort-reg]: https://registry.npmjs.org/onnxruntime-node
[ort-nuget]: https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime.Gpu.Linux/1.31.1
[ort-old]: https://unpkg.com/onnxruntime-node@1.22.0/?meta
[ort-old-readme]: https://unpkg.com/onnxruntime-node@1.22.0/README.md
[ort-backend]: https://unpkg.com/onnxruntime-node@1.31.1/lib/backend.ts
[ort-eps]: https://onnxruntime.ai/docs/execution-providers/
[ort-cuda]: https://onnxruntime.ai/docs/execution-providers/CUDA-ExecutionProvider.html#requirements
[ort-dml]: https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html
[ort-coreml]: https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html
[ort-webgpu]: https://onnxruntime.ai/docs/execution-providers/WebGPU-ExecutionProvider.html
[ort-build]: https://onnxruntime.ai/docs/build/inferencing.html#apis-and-language-bindings
[ort-threads]: https://onnxruntime.ai/docs/performance/tune-performance/threading.html
[sherpa-npm]: https://registry.npmjs.org/sherpa-onnx-node/2.0.3
[sherpa-builds]: https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.3/.github/workflows
[sherpa-release]: https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.3
[sherpa-win]: https://k2-fsa.github.io/sherpa/onnx/install/windows/build-cuda.html
[sherpa-cmake]: https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.3/CMakeLists.txt
[sherpa-provider]: https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.3/sherpa-onnx/csrc/session.cc
[sherpa-js]: https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.3/nodejs-addon-examples
[sherpa-ws]: https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.3/sherpa-onnx/csrc/online-websocket-server-impl.cc
[nemo-release]: https://github.com/NVIDIA/NeMo-Speech.cpp/releases/tag/v0.3.0
[nemo-install]: https://github.com/NVIDIA/NeMo-Speech.cpp/blob/v0.3.0/docs/install.md
[nemo-server]: https://github.com/NVIDIA/NeMo-Speech.cpp/blob/v0.3.0/docs/server.md
[nemo-batch]: https://github.com/NVIDIA/NeMo-Speech.cpp/blob/v0.3.0/tools/bench_asr_batching.cpp
[nemo-bench]: https://github.com/NVIDIA/NeMo-Speech.cpp/blob/v0.3.0/BENCHMARK.md
[nemotron35]: https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b
[whisper-release]: https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6
[whisper-cpp]: https://github.com/ggml-org/whisper.cpp/tree/v1.9.6
[whisper-weights]: https://huggingface.co/ggerganov/whisper.cpp/tree/main
[whisper-stream]: https://github.com/ggml-org/whisper.cpp/tree/v1.9.6/examples/stream
[whisper-server]: https://github.com/ggml-org/whisper.cpp/blob/v1.9.6/examples/server/server.cpp
[whisper-openai]: https://huggingface.co/openai/whisper-large-v3-turbo
[whisper-cpp-bench]: https://github.com/handy-computer/transcribe.cpp/blob/v0.4.2/docs/models/whisper-large-v3-turbo.md#performance
[whisper-turbo]: https://github.com/SYSTRAN/faster-whisper/issues/1030
[whisper-3060]: https://github.com/SYSTRAN/faster-whisper/issues/1030#issuecomment-2389988069
[transcribe-release]: https://github.com/handy-computer/transcribe.cpp/releases/tag/v0.4.2
[transcribe-home]: https://github.com/handy-computer/transcribe.cpp/tree/v0.4.2
[faster]: https://github.com/SYSTRAN/faster-whisper/tree/v1.2.1
[fw-pypi]: https://pypi.org/project/faster-whisper/1.2.1/#files
[ct2-pypi]: https://pypi.org/project/ctranslate2/4.9.1/#files
[ct2-hw]: https://github.com/OpenNMT/CTranslate2/blob/v4.9.1/docs/hardware_support.md
[ct2-parallel]: https://opennmt.net/CTranslate2/parallel.html
[kokoro-api]: https://github.com/remsky/Kokoro-FastAPI/tree/v0.10.0#performance--benchmarks
[kokoro-image]: https://github.com/remsky/Kokoro-FastAPI/pkgs/container/kokoro-fastapi-gpu
[kokoro-logs]: https://github.com/remsky/Kokoro-FastAPI/blob/v0.10.0/examples/assorted_checks/benchmarks/output_data/first_token_benchmark_stream.json
[kokoro-stats]: https://github.com/remsky/Kokoro-FastAPI/tree/v0.10.0/examples/assorted_checks/benchmarks/output_data
[nvigi]: https://github.com/NVIDIA-RTX/NVIGI-KokoroTTSPlugin/blob/984a588fd712a7ff3fafa91c51c670f0f034ffaa/README.md#performance
[llama-release]: https://github.com/ggml-org/llama.cpp/releases/tag/v1.0.0
[llama-tts]: https://github.com/ggml-org/llama.cpp/tree/v1.0.0/tools/tts
[piper-release]: https://github.com/OHF-Voice/piper1-gpl/releases/tag/v1.8.0
[piper-api]: https://github.com/OHF-Voice/piper1-gpl/blob/v1.8.0/docs/API_PYTHON.md
[kyutai-repo]: https://github.com/kyutai-labs/delayed-streams-modeling#stt
[kyutai-1]: https://huggingface.co/kyutai/stt-1b-en_fr
[kyutai-26]: https://huggingface.co/kyutai/stt-2.6b-en
[kyutai-1-files]: https://huggingface.co/kyutai/stt-1b-en_fr/tree/1c34c6b4f7e9299bb61985f145052ff131005dde
[kyutai-26-files]: https://huggingface.co/kyutai/stt-2.6b-en/tree/a07aec56d22be5589cd0bc8709c75b6cf3e3039d
[moshi-metal]: https://github.com/kyutai-labs/moshi/blob/main/rust/moshi-server/Cargo.toml
[picovoice]: https://picovoice.ai/docs/benchmark/tts/
[parakeet]: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3
[parakeet-trial]: https://github.com/groxaxo/parakeet-tdt-0.6b-v3-fastapi-openai/blob/main/docs/tensorrt-trial.md
[parakeet-sidecar]: https://github.com/groxaxo/parakeet-tdt-0.6b-v3-fastapi-openai#benchmark
[parakeet-web]: https://github.com/ysdede/parakeet.js
[parakeet-web-test]: https://github.com/thiswillbeyourgithub/parakeet_web#choosing-between-cpu-and-gpu
[canary-card]: https://huggingface.co/nvidia/canary-180m-flash
[canary-cpp]: https://github.com/handy-computer/transcribe.cpp/blob/v0.4.2/docs/models/canary.md
[canary-small]: https://github.com/handy-computer/transcribe.cpp/blob/v0.4.2/docs/models/canary-180m-flash.md#performance
[canary-v2]: https://github.com/handy-computer/transcribe.cpp/blob/v0.4.2/docs/models/canary-1b-v2.md#performance
[moon-release]: https://github.com/moonshine-ai/moonshine/releases/tag/v0.1.6
[moon-bench]: https://moonshine-voice.readthedocs.io/en/stable/using/benchmarks/
[moon-paper]: https://arxiv.org/abs/2602.12241
[web-flags]: https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html
[web-ops]: https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html
[webgpu-spec]: https://www.w3.org/TR/webgpu/
[quick-tts]: https://quick-tts.com/blog/kokoro-webgpu-benchmarks.html
[html-isolation]: https://html.spec.whatwg.org/multipage/browsers.html#cross-origin-isolation
[coep]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Embedder-Policy
[isolation-perm]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/cross-origin-isolated
[iframe-credentialless]: https://developer.chrome.com/blog/iframe-credentialless
[dip]: https://developer.chrome.com/blog/document-isolation-policy
[electron-headers]: https://www.electronjs.org/docs/latest/api/web-request#webrequestonheadersreceivedfilter-listener
[electron-ipc]: https://www.electronjs.org/docs/latest/tutorial/context-isolation
[electron-ports]: https://www.electronjs.org/docs/latest/tutorial/message-ports
[rfc6455]: https://www.rfc-editor.org/rfc/rfc6455.html
[rfc6716]: https://www.rfc-editor.org/rfc/rfc6716.html
[rfc7587]: https://www.rfc-editor.org/rfc/rfc7587.html
[ws-api]: https://developer.mozilla.org/en-US/docs/Web/API/WebSocket
[recorder]: https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/dataavailable_event
[webrtc]: https://www.w3.org/TR/webrtc/
[rtc-stats]: https://www.w3.org/TR/webrtc-stats/#dom-rtcinboundrtpstreamstats-jitterbufferdelay
[pipecat-small]: https://docs.pipecat.ai/api-reference/server/services/transport/small-webrtc
[pipecat-daily]: https://docs.pipecat.ai/api-reference/server/services/transport/daily
[pipecat-ws]: https://docs.pipecat.ai/api-reference/server/services/transport/fastapi-websocket
[livekit]: https://docs.livekit.io/transport/
[livekit-sfu]: https://github.com/livekit/livekit
[livekit-ws]: https://livekit.com/blog/why-webrtc-beats-websockets-for-voice-ai-agents
[pi-model-config]: https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/models-configuration.md
[pi-sdk]: https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/docs/sdk.md
[ort-session-options]: https://unpkg.com/onnxruntime-common@1.31.1/lib/inference-session.ts
[transformers-dtypes]: https://huggingface.co/docs/transformers.js/v3.8.1/guides/dtypes
[kokoro-js-options]: https://unpkg.com/kokoro-js@1.2.1/types/kokoro.d.ts
[web-speech]: https://webaudio.github.io/web-speech-api/
[sherpa-options]: https://unpkg.com/sherpa-onnx-node@2.0.3/types.js
[sherpa-tts-options]: https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.3/sherpa-onnx/csrc/offline-tts.h
[transcribe-options]: https://github.com/handy-computer/transcribe.cpp/blob/v0.4.2/include/transcribe.h
[whisper-server-options]: https://github.com/ggml-org/whisper.cpp/tree/v1.9.6/examples/server
[fw-options]: https://github.com/SYSTRAN/faster-whisper/blob/v1.2.1/faster_whisper/transcribe.py
[ct2-quantization]: https://opennmt.net/CTranslate2/quantization.html
[kokoro-options]: https://github.com/remsky/Kokoro-FastAPI/blob/v0.10.0/api/src/structures/schemas.py
[piper-options]: https://github.com/OHF-Voice/piper1-gpl/blob/v1.8.0/src/piper/config.py
[kyutai-config]: https://github.com/kyutai-labs/delayed-streams-modeling/blob/main/configs/config-stt-en_fr-hf.toml
[llama-server-options]: https://github.com/ggml-org/llama.cpp/tree/v1.0.0/tools/server
