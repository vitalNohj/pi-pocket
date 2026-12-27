// Voice Call's microphone tap. It runs in an AudioContext at 16 kHz, and sends 512-sample frames (32 ms) to the
// listening worker, on the port that it gets. While the call speaks it sends nothing: the call is half duplex.
class Capture extends AudioWorkletProcessor {
    constructor(options) {
        super();
        this.frame = new Float32Array(512);
        this.filled = 0;
        this.out = null;
        // Muted from the start when the call thinks or speaks as the microphone comes up.
        this.muted = options?.processorOptions?.muted === true;

        this.port.onmessage = (event) => {
            const message = event.data;

            if (message?.port) {
                this.out = message.port;
            }

            if (typeof message?.muted === "boolean") {
                this.muted = message.muted;
                this.filled = 0;
                // On the audio port, so that the worker drops what came before the change, in order.
                this.out?.postMessage({ epoch: message.epoch });
            }
        };
    }

    process(inputs) {
        const channel = inputs[0]?.[0];

        if (channel !== undefined && this.out !== null && !this.muted) {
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

registerProcessor("voice-call-capture", Capture);
