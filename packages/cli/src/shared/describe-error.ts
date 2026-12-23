/** The errors that JavaScript itself throws when code does something it cannot do. */
const BUG_ERRORS = ['TypeError', 'ReferenceError', 'RangeError'];

const MAX_STACK_FRAMES = 6;

/**
 * The message of a thrown value, for the details of a coded error.
 *
 * The message of an error that JavaScript itself throws, such as "Cannot convert undefined or null
 * to object", says nothing about where it comes from, so a bug of a package reads as a problem of
 * the project. For such an error, or one that has it as its `cause`, the text also has the first
 * lines of the stack and says that it is probably a bug. Node.js throws the same errors, with a `code`,
 * for a value it refuses, such as a port that is out of range: that can come from the config.
 */
export function describeError(e: unknown): string {
    const message = e instanceof Error ? e.message : String(e);
    const bug = findBug(e);
    if (!bug) {
        return message;
    }
    const frames = (bug.stack ?? '')
        .split('\n')
        .filter(line => /^\s+at /.test(line))
        .slice(0, MAX_STACK_FRAMES)
        .map(line => `    ${line.trim()}`);
    const { code } = bug as Error & { code?: unknown };
    const refusedByNode = typeof code === 'string' && code.startsWith('ERR_');
    return [
        message,
        ...(frames.length ? [`${bug.name} thrown:`, ...frames] : []),
        refusedByNode
            ? 'Node.js refused a value. Check the values in your config first, such as the port of the database.'
            : 'This is probably a bug in the code that threw it: Vendure, or a plugin or migration of the project. ' +
              'If the first lines of the stack are in a @vendure package, report it at ' +
              'https://github.com/vendurehq/vendure/issues with this output.',
    ].join('\n');
}

function findBug(e: unknown): Error | undefined {
    const seen = new Set<unknown>();
    for (let current = e; current instanceof Error && !seen.has(current);) {
        if (BUG_ERRORS.includes(current.name)) {
            return current;
        }
        seen.add(current);
        current = (current as Error & { cause?: unknown }).cause;
    }
    return undefined;
}
