// This script replaces app.js in the CI package only. It renders a real Window Controls Overlay surface.
const root = document.documentElement;
let dark = new URLSearchParams(location.search).get("mode") === "dark";

root.dataset.tiling = "on";

function showTheme() {
    root.dataset.mode = dark ? "dark" : "light";
    root.style.setProperty("--o-bg", dark ? "#212833" : "#f5f1e9");
    root.style.setProperty("--o-bg-darker", dark ? "#171c25" : "#e3dccd");
    root.style.setProperty("--o-fg", dark ? "#d7e0ea" : "#25303b");
    root.style.setProperty("--o-fg-bright", dark ? "#f5f7fa" : "#182330");
    root.style.setProperty("--o-accent", dark ? "#87c9b0" : "#195a48");
    document.querySelector(".topbar").textContent = `Pi Pocket · ${dark ? "Dark" : "Light"}`;
}

const style = document.createElement("style");

style.textContent = `
    .fixture { width: 100vw; height: 100vh; padding: 8px; display: grid; grid-template-columns: 230px minmax(0, 1fr); gap: 8px; }
    .fixture .window { min-width: 0; height: 100%; border: 1px solid var(--line); }
    .fixture .topbar { height: 48px; padding: 4px 14px; font-weight: 600; }
    .fixture .home-list { padding: 22px; }
    .fixture main { padding: 20px 28px; }
    .fixture button, .fixture a { display: inline-grid; place-items: center; width: 128px; height: 48px; color: var(--text);
        border: 1px solid var(--line); border-radius: 8px; background: var(--bg); }
    .fixture .hits { position: fixed; top: 190px; left: 280px; display: flex; gap: 8px; }
    .fixture #modal { position: fixed; top: 250px; left: 280px; }
    /* A modal as the app's sheets and extensions open one: the page behind it dimmed and inert. */
    #fixture-modal { position: fixed; inset: 120px auto auto 300px; margin: 0; width: 300px; height: 160px; padding: 0;
        border: 1px solid var(--line); border-radius: 12px; background: var(--bg); color: var(--text); }
    #fixture-modal::backdrop { background: rgb(0 0 0 / 55%); }
    #fixture-modal button { position: absolute; top: 8px; right: 8px; width: 32px; height: 32px; }
    #fixture-modal p { margin: 56px 20px 0; }
`;
document.head.append(style);
document.body.innerHTML = `
    <div id="app" class="fixture layout">
        <aside class="home-list window"><h2>Sessions</h2><p>Native window fixture</p><p>Installer smoke</p></aside>
        <section class="window">
            <header class="topbar"></header>
            <main>
                <h1>Window actions</h1>
                <p>System buttons · Page controls · File downloads</p>
                <span class="hits">
                    <button id="theme"><span>Dark theme</span></button>
                    <button id="extra"><span>Extra window</span></button>
                    <a id="download" download="window-fixture.txt">Session file</a>
                    <a id="save" download="window-dialog.txt">Save dialog</a>
                </span>
                <button id="modal"><span>Open modal</span></button>
            </main>
        </section>
    </div>
    <dialog id="fixture-modal" aria-label="Fixture modal">
        <button id="modal-close" aria-label="Close modal">×</button>
        <p>A modal over the page</p>
    </dialog>
`;

showTheme();
await import("/window-controls.js");
document.querySelector("#theme").addEventListener("click", () => {
    dark = !dark;
    showTheme();
});
document.querySelector("#modal").addEventListener("click", () => {
    document.querySelector("#fixture-modal").showModal();
});
document.querySelector("#modal-close").addEventListener("click", () => {
    document.querySelector("#fixture-modal").close();
});
document.querySelector("#extra").addEventListener("click", () => {
    window.open(new URL(`?mode=${dark ? "light" : "dark"}`, location.href), "_blank");
});
document.querySelector("#save").href = URL.createObjectURL(
    new Blob(["A different download\n"], { type: "text/plain" }),
);

// Use the installed server's real session route, file access checks, and Content-Disposition. No model runs.
if (!dark) {
    const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Pocket": "1" },
        body: JSON.stringify({ cwd: folder }),
    });
    const session = await response.json();

    if (!response.ok || !session.id) {
        document.querySelector("#download").textContent = "Fixture needs a session";
    } else {
        document.querySelector("#download").href =
            `/api/c/${session.id}/download?path=window-fixture.txt`;
    }
}

await fetch("/api/me"); // Gives the installer the usual signed-in readiness signal.
