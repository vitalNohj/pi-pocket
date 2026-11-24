# Speech host

This HTTP service runs local speech on `127.0.0.1`. It can also send an audio request to a configured OpenAI-format service. It does not start a runner or a Python server.

## Start the host

Use Node.js 22.19 or later. Node runs the TypeScript files directly. Install with `npm ci`, then run `node host.ts --help` for the options. The host uses `tar` to extract the two TTS models. Windows 10 and 11 include `tar.exe`. On Linux, `tar` must support bzip2.

On a shared Linux development machine, use the CPU scope:

```sh
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- npm ci
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- node host.ts --data ./host-data
```

On Windows, use `npm ci --omit=dev` and `node host.ts --data .\host-data`.

The default port is `7843`. The default data root is `~/.pi-pocket`. `--data DIR` sets the root, not the speech folder. The host puts model files in `DIR/speech/models`. Use one host per data root. Use a separate root for tests or if the Pi Pocket data is live.

## Use the API

| Request                               | Result                                                                                                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                         | Host version, loaded model IDs, and the device and model load time for each local engine. `ok` means that the host can accept requests, not that a remote service is up.          |
| `GET /v1/models`                      | The OpenAI list format. Lists installed local models and configured upstream IDs.                                                                                                 |
| `GET /v1/speech/catalog`              | All models, install state, download sizes in bytes, and pinned files and hashes for local models.                                                                                 |
| `POST /v1/speech/models/:id/download` | Server-Sent Events. `progress` gives `stage`, `bytes`, `totalBytes`, and `file`. `done` confirms installation. If a download fails after events start, the last event is `error`. |
| `DELETE /v1/speech/models/:id`        | Unloads and deletes a local model. Returns `409` if that model has active or queued work.                                                                                         |
| `POST /v1/audio/speech`               | Audio in the requested format.                                                                                                                                                    |
| `POST /v1/audio/transcriptions`       | JSON with `text` for local audio.                                                                                                                                                 |

Download the model before the first request that uses it. The host checks the byte count and SHA-256 before it installs the model. An incomplete download is not an install. The host does one download at a time.

```sh
curl -N -X POST http://127.0.0.1:7843/v1/speech/models/kitten-nano-en-v0_8-int8/download
curl -X POST http://127.0.0.1:7843/v1/audio/speech -H 'Content-Type: application/json' \
  -d '{"model":"kitten-nano-en-v0_8-int8","input":"This is a test.","voice":"0","speed":1,"response_format":"wav"}' \
  --output clip.wav
curl -N -X POST http://127.0.0.1:7843/v1/speech/models/parakeet-tdt-0.6b-v2/download
curl -F model=parakeet-tdt-0.6b-v2 -F language=en -F file=@clip.wav \
  http://127.0.0.1:7843/v1/audio/transcriptions
```

- Local `voice` is a speaker ID string, such as `"0"`. `"default"` selects speaker `0`. `speed` defaults to `1` and accepts `0.25` to `4`.
- Local `response_format` defaults to `pcm`: 24,000 Hz, signed 16-bit little-endian mono, no header. The host writes each sentence as soon as the engine makes it. TCP, proxies, and HTTP clients can combine or divide the writes. For `wav`, the host makes all sentences first so the WAV header has the correct length.
- Local multipart input accepts uncompressed PCM WAV or 32-bit float WAV. For raw input, use `Content-Type: audio/pcm;rate=16000` and 16-bit little-endian mono samples. Select the model with `?model=parakeet-tdt-0.6b-v2`, or omit the query to use that model. The local limit is 120 seconds, with an HTTP body limit of 25 MiB. Parakeet v2 uses English. v3 detects the language. The local engines do not use the optional `language` hint.
- TTS and ASR each have a worker thread and a queue. They can run at the same time. The TTS worker serves one request at a time for all voices. Each worker keeps one model loaded. A model switch, deletion, or 10 minutes of idle time unloads it. Set `--idle-minutes` to change the idle time. If a client disconnects, the host drops queued work and stops before the next sentence. A native call in progress must finish before the worker can start another job.

### Upstreams

Save this example as `DIR/speech/speech-host.json`, or select a file with `--config FILE`:

```json
{
    "upstream": [
        { "id": "local-python-model", "baseUrl": "http://127.0.0.1:9000/v1" },
        { "id": "whisper-1", "baseUrl": "https://api.openai.com/v1", "apiKeyEnv": "OPENAI_API_KEY" }
    ]
}
```

`baseUrl` includes the API root, usually `/v1`. Use the same `id` that the remote service expects. The host reads the model ID to select the service. Then it sends the original body and query and streams the service's status, headers, and body without audio conversion. `apiKeyEnv` replaces the `Authorization` header with a bearer token from the named variable. Without it, the host keeps the caller's header. Remote codecs and response formats depend on the remote service. There is no local authentication. Give only trusted callers access to the host, especially when the config uses a paid service.

## Native builds and model sources

`sherpa-onnx-node` is pinned to `1.13.8` for its built-in phonemizer. The `2.x` addon no longer uses the model's `espeak-ng-data` for phonemization. `SHERPA_EXECUTION_PROVIDER` in `provider.ts` is the local provider selection point. The host uses `cpu`.

The [Windows x64 npm build](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/.github/workflows/npm-addon-win-x64.yaml), `sherpa-onnx-win-x64`, is CPU-only. The upstream [Windows CUDA workflow](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/.github/workflows/windows-x64-cuda.yaml) builds the native libraries with GPU support. The [v1.13.8 release](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v1.13.8) has `*-win-x64-cuda.tar.bz2` archives for CUDA 12 or 13, cuDNN 9, and ONNX Runtime 1.28.2. These archives are not Node addons. For CUDA in this host, build the Node addon against the matching GPU libraries. A provider setting alone cannot enable GPU support. This host has not been tested on Windows or a GPU.

The Parakeet files use the pins and SHA-256 values from `pi-pocket-gui/src/main/dictation/dictation-catalog.ts`. The TTS archive sizes and SHA-256 values are from the sherpa-onnx release assets for [Kokoro](https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/assets/677610079) and [Kitten](https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/assets/418191784).

## Tests

```sh
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- npm run check
systemd-run --user --scope -q --expand-environment=no -p CPUQuota=200% -- npm test
```

`node --test` checks the routes, queues, idle unload, checksums, and proxy with test services. The real test downloads about 692 MB for Kitten and Parakeet v2. It prints model load time, time to first PCM, and time to transcribe 3 seconds. If a remote download fails, the test prints the reason and skips. A checksum or inference failure fails the test.

Set `SPEECH_HOST_TEST_DATA` to a separate scratch data root to keep the models between runs. Otherwise, the test uses a temporary root and removes it. Set `SPEECH_HOST_TEST_EXTRA_MODELS=1` to also test Kokoro and Parakeet v3. That test downloads about 1.02 GB more.
