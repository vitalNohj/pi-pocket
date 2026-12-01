// The model picker: a menu over the model chip, searchable once there are many models; and the same menu for the model
// and thinking level new sessions start with.
import { useEffect, useRef, useState } from "preact/hooks";
import { actions, api, attempt, closeSheet, managesServer, openSheet, store } from "../store.js";
import { useDragToClose } from "../gestures.js";
import { favoriteModels, setModelFavorite } from "../model-favorites.js";
import { openUsage, serverNow, sessionUsage, UsageMeter } from "./usage.js";
import { summary, USAGE_ICONS, usedShare } from "../usage.js";
import { chooseLevel, chooseModel, copyDraft, modelOf } from "../copy-draft.js";
import { goBack } from "../back.js";
import {
    anchorStyle,
    BOTTOM_SHEETS,
    formatTokens,
    html,
    Icon,
    MODEL_SEARCH_AT,
    popAnchor,
    scrimPress,
    Spinner,
} from "../ui.js";

/**
 * Over the message box on a wide screen the picker is as wide as its content (style.css's `.model-menu.fit`), at least
 * 330px; on a phone it is the width `popAnchor` gives.
 */
const FITS = matchMedia("(min-width: 700px)");

const coarsePointer = matchMedia("(pointer: coarse)").matches;

/**
 * Where the picker opens: above the message box's model chip (`popAnchor`). On a wide screen `box` is the picker as
 * wide as its content, and it moves left as far as that width needs to stay on the screen.
 */
const modelAnchor = (box) =>
    FITS.matches && box ? popAnchor(".model-chip", box.offsetWidth) : popAnchor(".model-chip");

/** Whether the server keeps a default model: one started before it did sends none, and would ignore one. */
export const defaultsKept = () => store.state.server?.defaultModel !== undefined;

/** A model chosen as the default (`server.defaultModel`) and its thinking level, in a few words: "Opus 4.5 · high". */
export function defaultLabel(chosen, models) {
    if (!chosen) {
        return "";
    }

    const model = models.find(
        (each) => each.provider === chosen.provider && each.id === chosen.modelId,
    );

    // Not signed in any more, or gone from its provider: new sessions start with it anyway, and say so, rather than
    // with a model nobody chose for them.
    if (!model) {
        return `${chosen.modelId} (not signed in)`;
    }

    return `${model.name}${model.reasoning ? ` · ${chosen.thinkingLevel ?? "off"}` : ""}${model.signIn ? " (needs sign-in)" : ""}`;
}

/** Whether a model is one the picker's search finds: each word in its id or name, as `/model` finds them. */
const matches = (model, query) => {
    const haystack = `${model.provider}/${model.id} ${model.name}`.toLowerCase();

    return query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .every((word) => haystack.includes(word));
};

/** What the usage row says of the session's provider: its tightest window, or why it has none. */
function usageWords(view, now) {
    const words = summary(view, now);

    if (words !== null) {
        return words.text;
    }

    return view.state === "no-data"
        ? "no usage yet"
        : view.state === "not-reported"
          ? "does not report usage"
          : view.state === "ok"
            ? "limits open"
            : "reset, waiting for new numbers";
}

/** One row over the models: the session's provider and how much of its limits is left, opening every provider's. */
function UsageRow() {
    const now = serverNow();
    const view = sessionUsage(now);

    if (view === null) {
        return null;
    }

    const { state, window } = view;
    const numbers = (state === "ok" || state === "low") && window?.left !== undefined;

    return html`<button
        class="model-usage"
        data-part="model-usage"
        data-state=${state}
        onClick=${() => openUsage("model")}
    >
        <span class="model-usage-name">${view.provider.name}</span>
        <span class="model-usage-what">
            ${state === "limited" && html`<${Icon} name="clock" size=${12} />`}
            ${state === "low" && html`<${Icon} path=${USAGE_ICONS.warn} size=${12} />`}
            ${numbers && html`<${UsageMeter} state=${state} used=${usedShare(window)} />`}
            <span>${usageWords(view, now)}</span>
        </span>
        <span class="model-usage-all">All providers <${Icon} name="chevron" size=${12} /></span>
    </button>`;
}

/**
 * Every model's row, unseen and no taller than nothing, so that a picker as wide as its content is as wide as its
 * widest model's row whatever the search, scope, or filter shows: its width does not jump while they change. Each row
 * has the room of a real one (style.css's `.model-sizer`): its name as bold as the current model's, and room for the
 * check and the star.
 */
function Sizer({ models, sub }) {
    return html`<div class="model-sizer" aria-hidden="true">
        ${models.map(
            (model) =>
                html`<div class="model-sizer-row" key=${`${model.provider}/${model.id}`}>
                    <span class="pop-menu-row-text">
                        <span class="pop-menu-row-name">${model.name}</span>
                        <span class="pop-menu-row-sub">${sub(model)}</span>
                    </span>
                </div>`,
        )}
    </div>`;
}

/**
 * The model picker: a menu that opens up from the message box's model chip, with the current model first and checked,
 * and how hard Pi thinks below, then, for the owner, Make default. Arrows and Enter pick, and Tab switches between the
 * scoped models (Pi's `enabledModels`) and all of them; a search box shows when there are many models, or when
 * `/model son` opened it already searching. Opened for the default (`forDefault`, from the menu), it picks the model
 * and thinking level new sessions start with instead, and stays open for both. Opened to choose (`choose`, from the
 * copy sheet, `copy.js`), it changes no session: it gives the model and level to the copy sheet, and a model picked
 * goes back to it.
 */
export function ModelPicker() {
    const { models, server } = store.state;
    const [pipId] = useState(() => store.state.sheet?.pipId);
    const view = pipId === undefined ? store.state.view : store.state.pipView;
    const locked =
        pipId !== undefined &&
        (view.conversation?.id !== pipId ||
            view.live?.busy === true ||
            (view.live?.compactions?.length ?? 0) > 0);
    const configure = (change) =>
        pipId === undefined
            ? actions.configure(change)
            : api(`c/${pipId}/configure`, { ...change, pipPanel: true });
    // While the picker animates out, the store has no sheet any more.
    const [query, setQuery] = useState(store.state.sheet?.query ?? "");
    const [forDefault] = useState(() => store.state.sheet?.forDefault === true);
    const [choosing] = useState(() => store.state.sheet?.choose === true);
    // What the copy sheet has chosen so far (it changes as a level is picked here).
    const draft = choosing ? copyDraft() : null;
    const close = choosing ? goBack : closeSheet;
    // The copy's level is no store state: picking one draws the picker again.
    const [, redraw] = useState(0);
    const scopedModels = models.filter((model) => model.scoped);
    // Opened already searching (`/model gem`) for models only outside the scope: it starts with all of them.
    const [showAll, setShowAll] = useState(
        () => query.trim() !== "" && !scopedModels.some((model) => matches(model, query)),
    );
    const choices = showAll || scopedModels.length === 0 ? models : scopedModels;
    const favorites = new Set(favoriteModels());
    const [favoritesOnly, setFavoritesOnly] = useState(false);
    const [saving, setSaving] = useState(null);
    const isFavorite = (model) => favorites.has(`${model.provider}/${model.id}`);
    // Decided once: a search box that went away when emptied would take the caret with it.
    const [searchable] = useState(() => models.length > MODEL_SEARCH_AT || query !== "");
    const [picked, setPicked] = useState(0);
    // The default's picker and the copy sheet's have no chip to open from: they stay in the middle.
    const free = forDefault || choosing || pipId !== undefined;
    const [anchor, setAnchor] = useState(() => (free ? null : modelAnchor(null)));
    const box = useRef(null);
    // Content sized: over the chip, on a wide screen.
    const fit = anchor !== null && FITS.matches;
    const search = useRef(null);
    const list = useRef(null);
    const alive = useRef(true);
    // Arrows scroll the list to the model they reach; the mouse does not, or the list would run away under it.
    const keyed = useRef(false);
    const agent = view.agent;

    // On a phone, a swipe away from where it opens closes it, as a sheet's does.
    useDragToClose(box, {
        dir: anchor?.down ? "up" : "down",
        onClose: close,
        enabled: BOTTOM_SHEETS.matches,
    });
    const chosen = server?.defaultModel ?? null;
    const isDefault = (model) =>
        chosen?.provider === model?.provider && chosen?.modelId === (model?.id ?? model?.modelId);
    const defaultModel = models.find(isDefault);
    // The model and thinking level this picker sets: the session's, the default's, or the copy's.
    const current = choosing ? draft?.model : forDefault ? chosen : agent?.model;
    const isCurrent = (model) =>
        current?.provider === model.provider && current?.modelId === model.id;
    const chosenModel = choosing ? modelOf(current) : undefined;
    const levels = (choosing
        ? chosenModel?.levels
        : forDefault
          ? defaultModel?.levels
          : agent?.levels) ?? ["off"];
    // Before there is a default, the first one picked thinks as hard as this session does.
    const level = choosing
        ? (draft?.thinkingLevel ?? "off")
        : forDefault
          ? (chosen?.thinkingLevel ?? agent?.thinkingLevel ?? "off")
          : agent?.thinkingLevel;
    const reasoning = choosing
        ? chosenModel?.reasoning
        : forDefault
          ? defaultModel?.reasoning
          : agent?.reasoning;
    const shown = choices
        .filter((model) => (!favoritesOnly || isFavorite(model)) && matches(model, query))
        .sort(
            (a, b) =>
                Number(isCurrent(b)) - Number(isCurrent(a)) ||
                Number(isFavorite(b)) - Number(isFavorite(a)),
        );
    const allHasMatches =
        !showAll &&
        scopedModels.length > 0 &&
        query.trim() !== "" &&
        models.some((model) => (!favoritesOnly || isFavorite(model)) && matches(model, query));
    const lockedReason =
        pipId !== undefined && view.conversation?.id !== pipId
            ? "Loading PiP — model and thinking controls will unlock in a moment."
            : "PiP is working — wait for it to finish before changing model or thinking.";
    const busy = saving !== null;
    // The line under a model's name: its provider, and whether it is the default (or can be made it, `asDefault`) or
    // needs a sign-in.
    const sub = (model, asDefault = false) =>
        `${model.provider}${!forDefault && (asDefault || isDefault(model)) ? " · default" : ""}${model.signIn ? " · needs sign-in" : ""}`;
    // The list can change while the picker is open.
    const active = Math.max(0, Math.min(picked, shown.length - 1));
    // The session's model and level are the default already.
    const sessionIsDefault =
        !forDefault &&
        !choosing &&
        isDefault(agent?.model) &&
        (chosen?.thinkingLevel ?? "off") === (agent?.thinkingLevel ?? "off");
    const setDefault = (model, thinkingLevel) =>
        attempt(() =>
            actions.setDefaultModel({
                provider: model.provider,
                modelId: model.id ?? model.modelId,
                thinkingLevel,
            }),
        );

    // Content sized, the picker moves left as far as its width needs, before it paints: when it opens, and when that
    // width changes (more models, new usage words, a font that loads). Typing a search does not change it (`Sizer`).
    useEffect(() => {
        if (free) {
            return;
        }

        const sized = new ResizeObserver(() => {
            const placed = modelAnchor(box.current);

            setAnchor((was) =>
                was?.width === placed?.width && was?.left === placed?.left ? was : placed,
            );
        });

        sized.observe(box.current);

        return () => sized.disconnect();
    }, []);
    useEffect(() => {
        alive.current = true;
        // The default's picker has no chip to open from: it stays in the middle.
        const place = () => setAnchor(free ? null : modelAnchor(box.current));
        const onKey = (event) => event.key === "Escape" && close();

        addEventListener("resize", place);
        visualViewport?.addEventListener("resize", place);
        addEventListener("keydown", onKey);
        // Keys go to the picker, not the message box behind it. Phones keep their keyboard down until the search is tapped.
        (searchable && !coarsePointer ? search.current : box.current)?.focus({
            preventScroll: true,
        });

        return () => {
            alive.current = false;
            removeEventListener("resize", place);
            visualViewport?.removeEventListener("resize", place);
            removeEventListener("keydown", onKey);
        };
    }, []);
    useEffect(() => {
        if (!keyed.current) {
            return;
        }

        keyed.current = false;
        list.current?.querySelector(".pop-menu-row.on")?.scrollIntoView({ block: "nearest" });
    }, [active]);

    const pick = (model) => {
        if (locked || busy) {
            return;
        }

        // For the copy: back to its sheet with the model, at the nearest level it has.
        if (choosing) {
            chooseModel(model);
            close();

            return;
        }

        const spec = `${model.provider}/${model.id}`;

        // The default's picker stays open, for its thinking level.
        if (forDefault) {
            if (isCurrent(model)) {
                return;
            }

            setSaving(spec);
            void setDefault(model, level).finally(() => alive.current && setSaving(null));

            return;
        }

        if (isCurrent(model)) {
            closeSheet();

            return;
        }

        setSaving(spec);
        void attempt(async () => {
            await configure({ model: { provider: model.provider, modelId: model.id } });
            closeSheet();
        }).finally(() => alive.current && setSaving(null));
    };

    const think = (each) => {
        if (choosing) {
            chooseLevel(each);
            redraw((n) => n + 1);

            return;
        }

        if (locked || busy) {
            return;
        }

        setSaving(`think:${each}`);
        const run = forDefault
            ? setDefault(defaultModel, each)
            : attempt(() => configure({ thinkingLevel: each }));

        void run.finally(() => alive.current && setSaving(null));
    };

    // Arrows and Enter move through the models, and Tab switches scoped and all, from the search box or the picker
    // itself, not from its other buttons: there Tab and Shift+Tab move the focus as anywhere else.
    const onKeyDown = (event) => {
        if (
            event.isComposing ||
            (event.target !== search.current && event.target !== box.current)
        ) {
            return;
        }

        if (
            event.key === "Tab" &&
            scopedModels.length > 0 &&
            !(event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
        ) {
            event.preventDefault();
            setShowAll((all) => !all);
            setPicked(0);
            list.current?.scrollTo({ top: 0 });

            return;
        }

        if (shown.length === 0) {
            return;
        }

        // Alt+↑/↓ stays the app's: it switches sessions.
        const step = event.altKey
            ? 0
            : event.key === "ArrowDown"
              ? 1
              : event.key === "ArrowUp"
                ? -1
                : 0;

        if (step !== 0) {
            event.preventDefault();
            keyed.current = true;
            setPicked((active + step + shown.length) % shown.length);
        } else if (event.key === "Enter" && shown[active]) {
            event.preventDefault();
            pick(shown[active]);
        }
    };

    return html`<div
        class="overlay pop-overlay"
        onMouseDown=${scrimPress(close)}
    >
        <section
            class=${`pop-menu model-menu ${anchor ? (anchor.down ? "down" : "") : "free"} ${fit ? "fit" : ""}`}
            style=${anchorStyle(anchor && (fit ? { ...anchor, width: undefined } : anchor))}
            ref=${box}
            role="dialog"
            aria-modal="true"
            aria-label=${forDefault ? "Default model" : choosing ? "Model for the copy" : "Model"}
            aria-keyshortcuts=${scopedModels.length > 0 ? "Tab" : undefined}
            tabindex="-1"
            onKeyDown=${onKeyDown}
        >
            <div class="grip" aria-hidden="true"></div>
            <header class="pop-menu-head">
                <span>
                    ${forDefault ? "Default model" : "Model"}
                    ${forDefault && html`<span class="pop-menu-head-sub">for new sessions</span>`}
                    ${choosing && html`<span class="pop-menu-head-sub">for the copy</span>`}
                    ${
                        scopedModels.length > 0 &&
                        html`<span
                            class="model-scope"
                            role="group"
                            aria-label="Model scope"
                            title="Tab switches between scoped and all models"
                        >
                            <span aria-hidden="true">[</span>
                            <button
                                class=${!showAll ? "on" : ""}
                                aria-pressed=${!showAll}
                                title="Models from Pi’s enabledModels setting"
                                onClick=${() => {
                                    setShowAll(false);
                                    setPicked(0);
                                }}
                            >
                                scoped
                            </button>
                            <span aria-hidden="true">|</span>
                            <button
                                class=${showAll ? "on" : ""}
                                aria-pressed=${showAll}
                                title="All models with a configured sign-in"
                                onClick=${() => {
                                    setShowAll(true);
                                    setPicked(0);
                                }}
                            >
                                all
                            </button>
                            <span aria-hidden="true">]</span>
                        </span>`
                    }
                </span>
                <button class="pop-menu-link" onClick=${() => openSheet({ type: "providers" })}>
                    <${Icon} name="key" size=${13} /> Providers
                </button>
            </header>
            ${pipId === undefined && !forDefault && html`<${UsageRow} />`}
            ${
                searchable &&
                html`<label class="search pop-menu-search">
                    <${Icon} name="search" size=${15} />
                    <input
                        ref=${search}
                        placeholder="Search models"
                        aria-keyshortcuts=${scopedModels.length > 0 ? "Tab" : undefined}
                        value=${query}
                        onInput=${(event) => {
                            setQuery(event.currentTarget.value);
                            setPicked(0);
                        }}
                    />
                </label>`
            }
            ${
                favorites.size > 0 &&
                html`<div class="segmented model-filters" role="group" aria-label="Filter models">
                    <button
                        class=${favoritesOnly ? "" : "on"}
                        aria-pressed=${!favoritesOnly}
                        onClick=${() => {
                            setFavoritesOnly(false);
                            setPicked(0);
                        }}
                    >
                        All models
                    </button>
                    <button
                        class=${favoritesOnly ? "on" : ""}
                        aria-pressed=${favoritesOnly}
                        onClick=${() => {
                            setFavoritesOnly(true);
                            setPicked(0);
                        }}
                    >
                        <${Icon} name="star" size=${14} /> Favorites
                    </button>
                </div>`
            }
            ${
                locked &&
                html`<div class="pop-menu-note muted small model-locked" role="status">
                    ${lockedReason}
                </div>`
            }
            <div class="pop-menu-list" ref=${list} role="listbox" aria-label="Models">
                ${
                    models.length === 0 &&
                    html`<p class="muted pop-menu-note">
                        No models are available. Add a provider first.
                    </p>`
                }
                ${
                    models.length > 0 &&
                    shown.length === 0 &&
                    html`<div class="muted pop-menu-note model-empty">
                        <p>
                            ${favoritesOnly && query.trim() === "" ? "No favorites in this model scope." : `No model matches “${query.trim()}”.`}
                        </p>
                        ${
                            allHasMatches &&
                            html`<button
                                type="button"
                                class="button small"
                                onClick=${() => {
                                    setShowAll(true);
                                    setPicked(0);
                                }}
                            >
                                Show all models
                            </button>`
                        }
                    </div>`
                }
                ${shown.map((model, index) => {
                    const spec = `${model.provider}/${model.id}`;
                    const starred = isFavorite(model);
                    const pending = saving === spec;

                    return html`<div class="model-row-wrap" key=${spec}>
                        <button
                            class=${`pop-menu-row ${index === active ? "on" : ""} ${isCurrent(model) ? "current" : ""}`}
                            role="option"
                            aria-selected=${isCurrent(model)}
                            disabled=${locked || busy}
                            title=${`${spec} · ${formatTokens(model.contextWindow)} context${model.images ? " · images" : ""}`}
                            onMouseMove=${() => index !== active && setPicked(index)}
                            onClick=${() => pick(model)}
                        >
                            <span class="pop-menu-row-text">
                                <span class="pop-menu-row-name">${model.name}</span>
                                <span class="pop-menu-row-sub">${sub(model)}</span>
                            </span>
                            ${pending ? html`<${Spinner} />` : isCurrent(model) && html`<${Icon} name="check" size=${14} />`}
                        </button>
                        <button
                            type="button"
                            class="icon-button model-favorite model-row-star"
                            aria-label=${starred ? `Unstar ${model.name}` : `Star ${model.name}`}
                            aria-pressed=${starred}
                            title=${starred ? "Remove from favorites" : "Add to favorites"}
                            onMouseDown=${(event) => event.preventDefault()}
                            onClick=${(event) => {
                                event.stopPropagation();

                                if (favoritesOnly && starred && favorites.size <= 1) {
                                    setFavoritesOnly(false);
                                }

                                setModelFavorite(spec, !starred);
                            }}
                        >
                            <${Icon} name="star" size=${14} />
                        </button>
                    </div>`;
                })}
                ${
                    // Make default can add " · default" under the current model: room for it from the start.
                    fit &&
                    html`<${Sizer}
                        models=${models}
                        sub=${(model) => sub(model, isCurrent(model))}
                    />`
                }
            </div>
            ${
                reasoning &&
                html`<div class="pop-menu-foot">
                    <div class="label">Thinking${saving?.startsWith("think:") ? " · saving…" : ""}</div>
                    <div class="segmented model-levels" role="radiogroup" aria-label="Thinking">
                        ${levels.map(
                            (each) =>
                                html`<button
                                    role="radio"
                                    aria-checked=${level === each}
                                    disabled=${locked || busy}
                                    class=${level === each ? "on" : ""}
                                    onClick=${() => think(each)}
                                >
                                    ${each}
                                </button>`,
                        )}
                    </div>
                </div>`
            }
            ${
                pipId !== undefined || choosing || !defaultsKept()
                    ? null
                    : forDefault
                      ? html`<div class="pop-menu-foot pop-menu-default">
                          <span class="muted">
                              The owner default wins over project settings. Clear it to use a trusted project's model and thinking defaults for later new sessions. Existing sessions do not change.
                          </span>
                          ${
                              chosen
                                  ? html`<button
                                        class="pop-menu-link"
                                        onClick=${() => attempt(() => actions.setDefaultModel(null))}
                                    >
                                        Clear owner default: use project defaults, then last picked
                                    </button>`
                                  : html`<span class="muted">
                                        No owner default: new sessions use trusted project defaults, then the last model picked, then Pi's global default.
                                    </span>`
                          }
                      </div>`
                      : // Only server managers set a default.
                        managesServer() &&
                        models.some((model) => isCurrent(model)) &&
                        html`<div class="pop-menu-foot pop-menu-default">
                            ${
                                sessionIsDefault
                                    ? html`<span class="pop-menu-default-mark">
                                          <${Icon} name="check" size=${13} /> Default
                                      </span>`
                                    : html`<button
                                          class="pop-menu-link"
                                          title="New sessions start with this model and thinking level"
                                          onClick=${() => setDefault(agent.model, agent.thinkingLevel ?? "off")}
                                      >
                                          Make default
                                      </button>`
                            }
                        </div>`
            }
        </section>
    </div>`;
}
