/**
 * The server's heap limit. Node stops its own limit near 4 GB, whatever memory the machine has, and a server that
 * reaches it ends at once ("heap out of memory"), which interrupts every session. The server holds the conversations
 * at work in memory, so its need follows their size, not a fixed figure. On a machine with more memory than Node counts
 * on, the launcher gives the server a quarter of it: the same share Node takes on a smaller machine.
 */

/** Node's default old-space limit stops here, in MB. */
const NODE_LIMIT_MB = 4096;
/** The share of the memory that the server's heap may take. */
const SHARE = 4;
/** Someone set the limit already (`NODE_OPTIONS`, which the server gets too): V8 reads `-` and `_` as the same. */
const CHOSEN = /(?:^|\s)--max[-_]old[-_]space[-_]size(?:[=\s]|$)/;

export interface Memory {
    /** `os.totalmem()`. */
    total: number;
    /** `process.constrainedMemory()`: a container's or a service's limit; 0 or a huge number when there is none. */
    constrained: number;
}

/**
 * The flags that set the server's heap limit: none where Node's default is right (16 GB of memory or less), or where
 * `NODE_OPTIONS` names a limit, which then stays the server's.
 */
export function serverHeapFlags(memory: Memory, nodeOptions: string | undefined): string[] {
    if (nodeOptions !== undefined && CHOSEN.test(nodeOptions)) {
        return [];
    }

    const usable =
        memory.constrained > 0 && memory.constrained < memory.total
            ? memory.constrained
            : memory.total;
    const limit = Math.floor(usable / SHARE / 1024 ** 2);

    return limit > NODE_LIMIT_MB ? [`--max-old-space-size=${limit}`] : [];
}
