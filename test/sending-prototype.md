# Sending where Thinking appears

**Throwaway UI. Do not merge or deploy this branch.** Keep the message in the box and put the send status in the same line above it that normally says Thinking. No bubble or label below Send.

From this worktree, with dependencies installed:

```sh
npm run preview:sending
```

Open the two links printed in the terminal: sign in to the scratch app, then open the Launch checklist session. It uses a temporary data folder and a scripted model. It listens only on `127.0.0.9:8897`, with no connection to the live service or its data. Stop it with Ctrl+C.

- Type a message and press Send in the session, floating PiP, or PiP Board. Open PiP with Alt+A and use Appearance to switch its place.
- **Sending…** appears where **Thinking** normally does. The prompt remains visible and read-only. No temporary message appears in the transcript.
- **Deliver** lets the request reach the scratch server. If the view is behind, the same line says **Updating history…**. The box clears when the real message appears in the transcript or waiting strip. Once Pi starts the reply, that line says **Thinking**.
- **Refuse** simulates a refusal. The prompt stays in the box and becomes editable.

The preview assumes one sender and no other message producers. A release needs the exact link from submission to stored entry, plus a recovery policy for reconnects and uncertain outcomes.
