// Agent Teams' browser module: how calls of its team tool show, in a line in transcripts and peek tiles, and in
// the summary of a group of calls. It only describes; it adds no routes.
export const pocketApi = 1;

const LABELS = {
    start: "start session",
    send: "message session",
    list: "list sessions",
    computers: "list computers",
};

const text = (value) => (typeof value === "string" ? value : "");

export default function setup(pocket) {
    pocket.toolCall({
        tool: "team",
        icon: "fork",
        label: (args) => LABELS[args.action] ?? "linked sessions",
        subject: (args) =>
            [
                args.action === "start" ? text(args.title) : "",
                // Where it runs, when Pi named another computer.
                args.action === "start" && text(args.computer).trim() !== ""
                    ? `on ${text(args.computer).trim()}`
                    : "",
                text(args.message),
            ]
                .filter((part) => part !== "")
                .join(" · "),
        summary: (args) =>
            args.action === "start"
                ? { verb: "started", noun: "session" }
                : args.action === "send"
                  ? { verb: "messaged", noun: "session", by: "to" }
                  : args.action === "computers"
                    ? { verb: "checked computers" }
                    : { verb: "checked linked sessions" },
    });
}
