/** Give Pi a release checklist, but leave its tool and instructions out of subagents. */
import { obj } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import type { Host, Web } from "../../types/pocket.d.ts";

// No files or commands: this example can run on a linked computer too.
export const remoteSessions = true;
export const pocketApi = 2;

const brief = defineExtension({
    name: "example-session-brief",
    sections: [
        section(
            "session_brief",
            () => "Read the release checklist with session_brief before a release.",
        ),
    ],
    tools: [
        defineTool({
            name: "session_brief",
            description: "Read the release checklist.",
            parameters: obj({}),
            replay: "safe",
            execute: async () => ({
                output: [
                    {
                        type: "text" as const,
                        text: "List the changes, the checks, and how to undo the release.",
                    },
                ],
            }),
        }),
    ],
});

export default function createBrief(host: Host, web: Web) {
    // A server that has not restarted since the update can still have the older host.
    if (typeof host.leaveOutOfSubagents === "function") {
        web.onDispose(host.leaveOutOfSubagents(brief.name, () => true));
    }

    return brief;
}
