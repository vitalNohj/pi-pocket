// PROTOTYPE: the panel body. Pi Pocket supplies the title and panel navigation.
export const PAGE_HTML = `
<div class="vcp-tools">
    <button type="button" class="vcp-icon" id="minimize" aria-label="Minimize to a bubble" title="Minimize to a bubble">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>
    </button>
    <button type="button" class="vcp-icon" id="widen" aria-label="Make the panel wider" aria-pressed="false" title="Wider">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l-6 6 6 6M15 6l6 6-6 6"/></svg>
    </button>
    <button type="button" class="vcp-icon vcp-gear" id="settings" aria-label="Voice call settings" title="Voice call settings">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/>
        <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00-.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001.1 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>
    </svg>
</button>
</div>
<div class="vcp-hero">
    <div class="vcp-orb" id="orb" aria-hidden="true"></div>
    <div class="vcp-hero-text">
    <div class="vcp-phase" id="phase" role="status">Ready to call</div>
    <button type="button" class="vcp-engine-chip" id="engines" title="Change engines">
        <span class="vcp-dot" aria-hidden="true"></span><span id="engineText"></span>
    </button>
    </div>
    <div class="vcp-controls">
        <button type="button" class="button primary vcp-start" id="start">Start call</button>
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
</div>
<div id="chat" class="vcp-chat" role="region" aria-label="Call transcript" tabindex="0" hidden></div>
<details class="vcp-diagnostics" id="diagnostics">
    <summary>Diagnostics</summary>
    <div class="vcp-diagnostic-body">
        <table id="timings"><tr><td class="muted">Timings show after your first turn.</td></tr></table>
        <div id="summary"></div>
        <button type="button" class="button vcp-quiet" id="clear">Clear history</button>
        <div class="muted">Speech probability: <span id="prob">0.00</span></div>
        <details class="vcp-prompt">
            <summary>What the talker got (last turn)</summary>
            <pre class="vcp-prompt-head" id="promptHead">Shows after the first reply.</pre>
            <pre class="vcp-prompt-body" id="prompt"></pre>
        </details>
        <div class="vcp-log" id="log" role="region" aria-label="Call log" tabindex="0"></div>
    </div>
</details>`;
