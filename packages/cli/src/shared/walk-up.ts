import path from 'node:path';

/**
 * Walks from `startDir` towards the filesystem root, returning the first
 * directory the predicate accepts.
 *
 * Shared because the loop is easy to write and easy to write wrongly: the exit
 * condition is `path.dirname` returning its own argument, which is how the root
 * reports having no parent, and a `while (true)` that omits it does not
 * terminate.
 */
export function walkUp(startDir: string, accept: (dir: string) => boolean): string | undefined {
    let current = path.resolve(startDir);
    while (true) {
        if (accept(current)) {
            return current;
        }
        const parent = path.dirname(current);
        if (parent === current) {
            return undefined;
        }
        current = parent;
    }
}
