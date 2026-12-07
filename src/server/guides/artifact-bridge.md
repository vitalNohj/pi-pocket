# Artifact pages that talk to the app

In the app's viewer, an HTML artifact can ask the app for two things with `parent.postMessage(message, "*")`. Answers come as message events: take only those with `event.source === parent`. Only the page the frame first loads is heard: a page it goes on to (a link, location) gets no answer. A card in a reply (`artifact` with `inline: true`, or `artifact_inline` before 0.28) gets the same messages as the viewer.

- `{type:"pocket-follow-up", text, selection}`: puts a message in the person's message box, for them to read and send; it is never sent by itself, and the viewer closes so the box shows. Send it from a button's click or tap: the app takes it only right after the person taps or presses a key on the page (focus alone does not count; a tap serves one follow-up), and once every 2 seconds. text is up to 2,000 characters; selection, optional, is JSON up to 2,000. The app answers `{type:"pocket-follow-up", ok, error}`. Use it for "Ask Pi about this" buttons.
- `{type:"pocket-state-get", requestId, schema}` and `{type:"pocket-state-set", requestId, state, schema}`: load and save up to 16 KB of JSON for the person using the artifact, so its controls survive a reload and follow them to other devices. requestId is 1 to 64 letters, digits, and _ . : - (others get no answer). The app answers `{type:"pocket-state", requestId, ok, state, at, error}`; state is null when nothing is saved. A set with state null clears it. schema, optional, is a string such as "v1" (up to 64 letters, digits, and . _ : -; a number is refused): change it when the state's shape changes, and older state then reads as null. Save after changes settle (at most 20 saves in 10 seconds).
- Only HTML artifacts have this (not Markdown or SVG). Neither works in a published link or a tab of its own: the page must still work when no answer comes.

## Links in the artifact viewer

Use ordinary links for **Back** and **Forward** in the viewer:

- A same-frame link like `<a href="#details">` goes to that anchor in the current HTML or Markdown page, even in a bundle. Use an explicit `id` on the target. A link to `#` goes to the top.
- A same-frame link like `<a href="chapters/details.html#summary">` can open another `.html` or `.htm` file in the same version's bundle. The viewer checks the file against that version's manifest. It opens the file in the same sandbox. The file can use ordinary links but cannot request a follow-up or saved state.
- Back and Forward keep the exact version, file, anchor, and the page's last reported scroll position. They also track version changes in the viewer. Reload returns to the current tracked location without adding an entry. A new tracked location after Back replaces the forward steps.

Let the click bubble to Window to use viewer history. The viewer leaves a click alone when a page handler cancels it. If a handler stops propagation before the viewer sees the click but does not cancel it, the browser follows the link without tracking it. In a bundle, a bare fragment in that case can resolve against the bundle directory instead of the current page.

Links with a query to another page, other file types, links to other sites, and links that open a new tab or download a file keep their browser behavior and are not tracked. Script-driven navigation, form submissions, text fragments, and custom routers are not tracked either. If the page leaves the tracked document on its own, the viewer cannot read where it went and hides its navigation controls. Reload returns to the last tracked location. The viewer does not keep the scroll position of elements inside the page or change the app's Back action. These controls do not apply to a card in a reply, a published page, or a tab of its own.
