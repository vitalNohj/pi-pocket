# Phonon-2 Web, single-threaded build

Files from the published Space https://huggingface.co/spaces/unvop/phonon-2-web (folder `pkg-st/`, copied 2026-11-25),
built from https://github.com/unvop/phonon-2-web. Apache-2.0 (see `LICENSE` and `NOTICE`). The worker
`src/phonon2-worker.js` uses the single-threaded build because the call page is not cross-origin isolated.
