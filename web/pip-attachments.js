// PiP's browser-only draft, kept across panel mounts. No main-composer state or conversation lookup.
/** A scoped draft. Async work holds its original scope and item/token identity, never a newer draft. */
export function createPipDraft({ loadText, saveText, upload, onError }) {
    const listeners = new Set();
    let account;
    let id;
    let generation = 0;
    // Each file's key, unique in this draft: crypto.randomUUID is missing on plain-http pages (a LAN address).
    let keys = 0;
    let state = { text: loadText(), files: [], pending: null };

    const emit = () => {
        for (const listener of listeners) {
            listener(state);
        }
    };

    const changeText = (text) => {
        state = { ...state, text };
        saveText(text);
        emit();
    };

    const removeFile = (key) => {
        const file = state.files.find((each) => each.key === key);

        if (!file) {
            return;
        }

        if (file.preview) {
            URL.revokeObjectURL(file.preview);
        }

        state = { ...state, files: state.files.filter((each) => each !== file) };
        emit();
    };

    return {
        get state() {
            return state;
        },
        subscribe(listener) {
            listeners.add(listener);

            return () => listeners.delete(listener);
        },
        /** Follow the person and PiP's id; true when that dropped the draft's files (another person or PiP). */
        scope(nextAccount, nextId) {
            // Unknown authentication during reconnect is not an account change.
            if (nextAccount === undefined) {
                return false;
            }

            const changedAccount = account !== undefined && account !== nextAccount;
            const loggedOut = nextAccount === null && account !== null;
            // A missing ID during reconnect is not evidence that PiP's conversation changed.
            const changedId = nextId !== undefined && id !== undefined && id !== nextId;

            account = nextAccount;
            id = nextAccount === null ? undefined : changedAccount ? nextId : (nextId ?? id);

            if (!changedAccount && !changedId && !loggedOut) {
                return false;
            }

            generation++;

            for (const file of state.files) {
                if (file.preview) {
                    URL.revokeObjectURL(file.preview);
                }
            }

            state = { ...state, files: [], pending: null };

            if (changedAccount || loggedOut) {
                changeText("");
            } else {
                emit();
            }

            return true;
        },
        syncText() {
            const saved = loadText();

            if (saved !== state.text) {
                changeText(saved);
            }
        },
        changeText,
        removeFile,
        addFiles(files) {
            if (id === undefined || account == null) {
                onError("PiP is not ready yet. Try again in a moment.");

                return;
            }

            const scope = generation;
            const target = id;

            for (const file of files) {
                const item = {
                    key: `file-${++keys}`,
                    name: file.name,
                    size: file.size,
                    preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
                    state: "uploading",
                };

                state = { ...state, files: [...state.files, item] };
                emit();
                upload(target, file).then(
                    (attachment) => {
                        if (scope !== generation || !state.files.includes(item)) {
                            return;
                        }

                        state = {
                            ...state,
                            files: state.files.map((each) =>
                                each === item ? { ...item, state: "done", attachment } : each,
                            ),
                        };
                        emit();
                    },
                    (error) => {
                        if (scope !== generation || !state.files.includes(item)) {
                            return;
                        }

                        removeFile(item.key);
                        onError(`Upload failed: ${error.message ?? String(error)}`);
                    },
                );
            }
        },
        begin(compact = false) {
            if (
                state.pending ||
                (!compact && state.files.some((file) => file.state === "uploading"))
            ) {
                return null;
            }

            const token = {
                generation,
                compact,
                text: state.text,
                files: compact ? [] : [...state.files],
            };

            // The words stay in the box, read only, until the server took them: nothing seems lost while they go.
            state = { ...state, pending: token };
            emit();

            return token;
        },
        finish(token, success) {
            if (token.generation !== generation || state.pending !== token) {
                return;
            }

            state = { ...state, pending: null };

            if (success) {
                for (const file of token.files) {
                    removeFile(file.key);
                }

                // Only what went leaves: what was put after it meanwhile (Ask PiP, an insert) stays.
                const went = token.text.trimEnd();

                if (state.text.startsWith(went)) {
                    changeText(state.text.slice(went.length).trimStart());
                }
            }

            emit();
        },
    };
}
