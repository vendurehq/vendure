import { createCancellation, createHostEnvironment, executeWithCancellation } from './commander-adapter.js';
import { HostResult } from './host.js';
import { presentForPeople } from './present.js';

/**
 * Runs one of the CLI's own `defineCommand` commands for a person, as `vendure <path>` would, and
 * returns its result: the envelope, and the exit code. The menus of `vendure add` and
 * `vendure migrate` use it, only while a person is at the terminal. They pass what they already
 * know, and the host asks for the rest.
 *
 * When the person typed something other than `vendure <path>`, such as `vendure add` and a choice of its menu, a result
 * that is `incomplete` names `vendure <path>` with the input given so far, so the missing flags
 * apply to that command line.
 *
 * It runs the CLI's own declaration, without the extensions of CLI plugins.
 */
export async function runCoreCommand(
    path: string[],
    input: Record<string, unknown> = {},
    options: {
        /**
         * The signal of the run that called it. The command stops when it aborts, and the process's
         * signals are left to that run, which already listens to them.
         */
        signal?: AbortSignal;
    } = {},
): Promise<HostResult> {
    const { coreCommandDefinitions } = await import('./core-commands.js');
    const key = path.join(' ');
    const def = coreCommandDefinitions.find(candidate => candidate.path.join(' ') === key);
    if (!def) {
        throw new Error(`The CLI has no command "${key}"`);
    }
    const defined = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    const controller = options.signal ? followSignal(options.signal) : createCancellation();
    const result = await executeWithCancellation(def, defined, createHostEnvironment(controller), controller);
    await presentForPeople(def, result, { path, input: defined });
    return result;
}

/** A controller that aborts when `signal` does. */
function followSignal(signal: AbortSignal): AbortController {
    const controller = new AbortController();
    if (signal.aborted) {
        controller.abort();
    } else {
        signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return controller;
}
