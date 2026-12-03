// No device access or model downloads. Keep the worker messages available for the assertions.
export function stubMedia() {
    const media = window.voiceMediaStub = {
        workers: {}, gates: [], stopped: 0, closed: 0, terminated: 0, played: 0, holdMic: false, holdSpeech: false,
        transcript: "Can we test the call?",
        finishLoad() {
            const { vad, stt, tts } = this.workers;
            vad.emit({ type: "ready", ms: 1, threads: 1, smartTurnProvider: "wasm" });
            for (const worker of [stt, tts]) {
                const { device, model } = worker.load;
                worker.emit({ type: "ready", ms: 1, device, model, dtype: "q8" });
            }
        },
    };
    Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => ({ info: {} }) } });
    navigator.mediaDevices.getUserMedia = async () => {
        const mic = { getTracks: () => [{ stop: () => { media.stopped++; } }] };
        if (media.holdMic) return new Promise((resolve) => { media.grantMic = () => resolve(mic); });
        return mic;
    };
    window.AudioContext = class {
        state = "running";
        currentTime = 1;
        audioWorklet = { addModule: async () => {} };
        destination = {};
        createMediaStreamSource() { return { connect() {} }; }
        // Pi's voice goes through a gain and an analyser (the orb reads its level).
        createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
        createAnalyser() {
            return { fftSize: 512, frequencyBinCount: 256, connect() {}, disconnect() {}, getByteTimeDomainData(a) { a.fill(128); }, getFloatTimeDomainData(a) { a.fill(0); } };
        }
        createBuffer(_channel, length, rate) { return { duration: length / rate, copyToChannel() {} }; }
        createBufferSource() {
            return { playbackRate: {}, connect() {}, disconnect() {}, start() { media.played++; }, stop() {} };
        }
        async close() { this.state = "closed"; media.closed++; }
    };
    window.AudioWorkletNode = class {
        port = { postMessage(msg) { if (typeof msg.muted === "boolean") media.gates.push(msg); } };
    };
    window.Worker = class {
        constructor(url) {
            this.name = new URL(url).pathname.split("/").pop().split("-")[0];
            media.workers[this.name] = this;
        }
        sent = [];
        emit(data) { if (!this.ended) this.onmessage({ data }); }
        postMessage(msg) {
            this.sent.push(msg);
            if (msg.type === "load") {
                this.load = msg;
                if (this.name === "tts") queueMicrotask(() => this.emit({
                    type: "progress", status: "progress", file: "voice.onnx", loaded: 120e6, total: 380e6,
                }));
            }
            if (msg.type === "transcribe") queueMicrotask(() => this.emit({
                type: "text", id: msg.id, text: media.transcript, ms: 1,
            }));
            if (msg.type === "say" && !media.holdSpeech) queueMicrotask(() => this.emit({
                type: "audio", id: msg.id, gen: msg.gen, text: msg.text, at: performance.timeOrigin + performance.now(),
                audio: new Float32Array(2400), rate: 24000, ms: 1,
            }));
        }
        terminate() { this.ended = true; media.terminated++; }
    };
}
