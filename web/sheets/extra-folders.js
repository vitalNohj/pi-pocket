import { useState } from "preact/hooks";
import { api, closeSheet, store } from "../store.js";
import { html, Sheet } from "../ui.js";
import { CwdSheet } from "./folder.js";
import { ExtraFolderFields } from "./extra-folder-fields.js";

/** The saved grants in the session's info, with controls for people who may change its folder. */
export function ExtraFoldersSheet({ conversation }) {
    const [pick, setPick] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const { turns } = store.state.view;
    const editable =
        conversation.canChangeFolders && (!turns?.on || turns.driver === store.state.me?.id);
    const route = `c/${conversation.id}/extra-folders`;

    const change = async (path, access) => {
        setPick(null);
        setBusy(true);
        setError(null);

        try {
            if (access === undefined) {
                await api(`${route}?path=${encodeURIComponent(path)}`, undefined, {
                    method: "DELETE",
                });
            } else {
                await api(route, { path, access });
            }
        } catch (failure) {
            setError(failure.message);
        } finally {
            setBusy(false);
        }
    };

    if (pick !== null && editable) {
        return html`<${CwdSheet}
            mode="pick"
            runner=${conversation.runner ?? null}
            start=${conversation.cwd}
            title="Choose an extra folder"
            onCancel=${() => setPick(null)}
            onPick=${(path) => change(path, pick)}
        />`;
    }

    return html`<${Sheet} title="Extra folders" onClose=${closeSheet}>
        <p class="small muted">Folders on ${conversation.runnerName ?? "this server"} that this session can use.</p>
        <${ExtraFolderFields}
            folders=${conversation.extraFolders ?? []}
            onAdd=${editable && conversation.runnerOnline !== false ? setPick : null}
            onRemove=${editable ? change : null}
            disabled=${busy}
            heading=${false}
        />
        ${error && html`<p role="alert" class="error-box small">${error}</p>`}
    <//>`;
}
