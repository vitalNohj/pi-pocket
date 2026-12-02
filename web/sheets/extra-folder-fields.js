import { useState } from "preact/hooks";
import { html, Icon } from "../ui.js";

const MAX_FOLDERS = 16;
const accessText = (access) => (access === "read-write" ? "Read and write" : "Read only");

/** Shared list in New session and in the session's settings. */
export function ExtraFolderFields({ folders, onAdd, onRemove, disabled = false, heading = true }) {
    const [access, setAccess] = useState("read");
    const full = folders.length >= MAX_FOLDERS;

    return html`<section class="extra-folders" aria-label="Extra folders">
        ${heading && html`<h3>Extra folders</h3>`}
        ${
            folders.length > 0
                ? html`<ul class="extra-folder-list">
                      ${folders.map(
                          (folder) => html`<li key=${folder.path}>
                          <bdi class="mono" title=${folder.path}>${folder.path}</bdi>
                          <span class="small muted">${accessText(folder.access)}</span>
                          ${
                              onRemove &&
                              html`<button
                              type="button"
                              class="icon-button extra-folder-remove"
                              aria-label=${`Remove ${folder.path}`}
                              title="Remove extra folder"
                              disabled=${disabled}
                              onClick=${() => onRemove(folder.path)}
                          >
                              <${Icon} name="close" size=${14} />
                          </button>`
                          }
                      </li>`,
                      )}
                  </ul>`
                : !heading && html`<p class="small muted">No extra folders.</p>`
        }
        ${
            onAdd &&
            html`<div class="extra-folder-controls">
            <select
                aria-label="Extra folder access"
                value=${access}
                disabled=${disabled || full}
                onChange=${(event) => setAccess(event.currentTarget.value)}
            >
                <option value="read">Read only</option>
                <option value="read-write">Read and write</option>
            </select>
            <button
                type="button"
                class="button small extra-folder-add"
                disabled=${disabled || full}
                onClick=${() => onAdd(access)}
            >
                <${Icon} name="plus" size=${14} /> Add folder…
            </button>
            ${full && html`<span class="small muted">${MAX_FOLDERS} folders added</span>`}
        </div>`
        }
    </section>`;
}
