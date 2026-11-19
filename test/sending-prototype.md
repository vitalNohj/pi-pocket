# Send status in the message box

**Throwaway UI. Do not merge or deploy this branch.** This iteration replaces the sending bubble. Keep the message in the box and show a small status below Send, not in the transcript.

From this worktree, with dependencies installed:

```sh
npm run preview:sending
```

Open the two links printed in the terminal: sign in to the scratch app, then open the Launch checklist session. It uses a temporary data folder and a scripted model. It listens only on `127.0.0.9:8897`, with no connection to the live service or its data. Stop it with Ctrl+C.

- Type a message and press Send in the session, floating PiP, or PiP Board. Open PiP with Alt+A and use Appearance to switch its place.
- **Sending…** appears below Send. The prompt remains visible and read-only, and nothing new is added to the transcript.
- **Deliver** lets the request reach the scratch server. If the view is behind, the status changes to **Updating history…**. The box clears when you can see the real message in the transcript, or in the normal waiting strip for a queued message.
- **Refuse** simulates a refusal. The prompt stays in the box and becomes editable.

The preview assumes one sender and no other message producers. A release needs the exact link from submission to stored entry, plus a recovery policy for reconnects and uncertain outcomes.
