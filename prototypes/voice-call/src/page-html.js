// PROTOTYPE: the panel body. Pi Pocket supplies the title and panel navigation. Four tabs: Talk (the call),
// Transcript (what was said), Work (the side tasks and the session's own lines), Timings (diagnostics).
const tab = (id, label, path, extra = "") =>
    `<button type="button" role="tab" class="vcp-tab" id="tab-${id}" data-tab="${id}" aria-controls="pane-${id}" aria-selected="false" tabindex="-1" title="${label}">` +
    `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg><span>${label}</span>${extra}</button>`;

export const PAGE_HTML = `
<div class="vcp-top">
    <div class="vcp-tablist" role="tablist" aria-label="Call views">
        ${tab("talk", "Talk", '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/>')}
        ${tab("transcript", "Transcript", '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>')}
        ${tab("work", "Work", '<circle cx="6" cy="18" r="2.5"/><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-4 5-9.5 6.5"/>',
            '<span class="vcp-count" id="workCount" hidden></span>')}
        ${tab("timings", "Timings", '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>')}
    </div>
    <div class="vcp-tools">
        <button type="button" class="vcp-icon" id="minimize" aria-label="Minimize to a bubble" title="Minimize to a bubble">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>
        </button>
        <button type="button" class="vcp-icon vcp-gear" id="settings" aria-label="Voice call settings" title="Voice call settings">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/>
                <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00-.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001.1 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>
            </svg>
        </button>
    </div>
</div>
<section class="vcp-pane vcp-talk" id="pane-talk" role="tabpanel" aria-labelledby="tab-talk">
    <button type="button" class="vcp-needs" id="needsBanner" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17v.5"/></svg>
        <span id="needsText"></span><span class="vcp-needs-go">See work</span>
    </button>
    <div class="vcp-hero">
        <div class="vcp-orb" id="orb" aria-hidden="true"></div>
        <div class="vcp-hero-text">
            <div class="vcp-phase" id="phase" role="status">Ready to call</div>
            <p class="vcp-engines"><span id="engineText"></span>
                <button type="button" class="vcp-link" id="engines" title="Change engines" aria-label="Change engines">Change</button></p>
        </div>
        <div class="vcp-controls">
            <button type="button" class="button primary vcp-start" id="start">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/></svg>Start call</button>
            <button type="button" class="vcp-round" id="mute" aria-label="Mute" aria-pressed="false" title="Mute" hidden>
                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/>
                    <path d="M5 11a7 7 0 0014 0M12 18v3"/><path class="vcp-mic-slash" d="M3 3l18 18"/>
                </svg>
            </button>
            <button type="button" class="vcp-round vcp-end" id="end" aria-label="End call" title="End call" hidden>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 14c5-5 13-5 18 0l-2 3-4-1.5v-3a10 10 0 00-6 0v3L5 17z"/></svg>
            </button>
        </div>
        <p class="error-box" id="callError" role="alert" hidden></p>
        <section class="vcp-last" id="lastCall" aria-label="Last call" hidden>
            <header><span id="lastHead"></span><button type="button" class="vcp-link" data-go="transcript">Transcript</button></header>
            <p class="vcp-last-you" id="lastYou"></p>
            <p class="vcp-last-pi" id="lastPi"></p>
        </section>
    </div>
    <div class="vcp-captions" id="captions" role="region" aria-label="Live captions" tabindex="0">
        <p class="vcp-cap vcp-cap-you" id="capYou" hidden><span class="vcp-who">You</span><span id="capYouText"></span></p>
        <p class="vcp-cap vcp-cap-pi" id="capPi" hidden><span class="vcp-who">Pi</span><span class="vcp-said" id="capSaid"></span><span class="vcp-tosay" id="capRest"></span></p>
    </div>
</section>
<section class="vcp-pane" id="pane-transcript" role="tabpanel" aria-labelledby="tab-transcript" hidden>
    <div id="chat" class="vcp-chat" role="region" aria-label="Call transcript" tabindex="0" hidden></div>
    <p class="vcp-empty">What you and Pi say in a call shows here.</p>
</section>
<section class="vcp-pane" id="pane-work" role="tabpanel" aria-labelledby="tab-work" hidden>
    <div class="vcp-board">
        <p class="vcp-board-head" id="boardHead">Side tasks show here during a call.</p>
        <div class="vcp-lanes" id="lanes"></div>
        <section class="vcp-worklog-box" aria-labelledby="workLogTitle">
            <h3 id="workLogTitle">The session's own work</h3>
            <div class="vcp-worklog" id="workLog" role="log" aria-labelledby="workLogTitle"></div>
            <p class="vcp-empty">What the session's agent does during a call shows here.</p>
        </section>
    </div>
</section>
<section class="vcp-pane" id="pane-timings" role="tabpanel" aria-labelledby="tab-timings" hidden>
    <div class="vcp-tm">
        <div class="vcp-big"><strong id="bigMs" hidden></strong><span id="bigNote">Timings show after your first turn.</span></div>
        <ol class="vcp-fall" id="fall" aria-label="Steps of the last turn"></ol>
        <details class="vcp-diagnostics" id="diagnostics">
            <summary>Table, log, and what the talker got</summary>
            <div class="vcp-diagnostic-body">
                <table id="timings"><tr><td class="muted">Timings show after your first turn.</td></tr></table>
                <div id="summary"></div>
                <div class="vcp-diag-row">
                    <span class="muted">Speech probability: <span id="prob">0.00</span></span>
                    <button type="button" class="button vcp-quiet" id="clear">Clear history</button>
                </div>
                <details class="vcp-prompt">
                    <summary>What the talker got (last turn)</summary>
                    <pre class="vcp-prompt-head" id="promptHead">Shows after the first reply.</pre>
                    <pre class="vcp-prompt-body" id="prompt"></pre>
                </details>
                <div class="vcp-log" id="log" role="region" aria-label="Call log" tabindex="0"></div>
            </div>
        </details>
    </div>
</section>`;
