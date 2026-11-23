// PROTOTYPE. Runs in an AudioContext at 16 kHz: sends 512-sample frames (32 ms) straight to the VAD worker.
class Capture extends AudioWorkletProcessor {
    constructor() {
        super();
        this.frame = new Float32Array(512);
        this.filled = 0;
        this.out = null;
        this.muted = false;
        this.port.onmessage = (event) => {
            const msg = event.data;
            if (msg?.port) this.out = msg.port;
            if (typeof msg?.muted === "boolean") {
                this.muted = msg.muted;
                this.filled = 0;
                // Send the gate on the audio port so the reset is ordered with the frames.
                this.out?.postMessage({ inputEpoch: msg.inputEpoch });
            }
        };
    }

    process(inputs) {
        const channel = inputs[0]?.[0];
        if (channel && this.out && !this.muted) {
            for (let i = 0; i < channel.length; i++) {
                this.frame[this.filled++] = channel[i];
                if (this.filled === 512) {
                    const frame = this.frame;
                    this.out.postMessage(frame, [frame.buffer]);
                    this.frame = new Float32Array(512);
                    this.filled = 0;
                }
            }
        }
        return true;
    }
}

registerProcessor("capture", Capture);
