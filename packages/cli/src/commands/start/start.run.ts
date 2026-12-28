import { CommandContext, fail, failed } from '@vendure/common/lib/command';

import { startErrors } from './start.errors.js';
import type { StartTarget } from './start.js';

type StartInput = {
    target: StartTarget;
    serverEntry?: string;
    workerEntry?: string;
};

/**
 * Runs the built server and worker until they end, or until the caller stops the run. Their output
 * reaches the caller as `output` events, which the host prints for a person as they come.
 */
export async function run(input: StartInput, ctx: CommandContext) {
    const { runStart } = await import('./start.js');
    const { target, ...options } = input;
    const result = await runStart(target, options, {
        io: {
            write: (stream, text) => ctx.output(text, stream),
            error: message => ctx.notice('warning', message),
        },
        signal: ctx.signal,
        cwd: ctx.cwd,
    });
    if (result.startError !== undefined) {
        return fail(startErrors.startFailed, { message: result.startError });
    }
    // A run that a person or a signal stopped ended as it should. One that ended by itself with an
    // error did not.
    const output = { processExitCode: result.exitCode, stopped: result.stopped };
    return result.exitCode !== 0 && !result.stopped ? failed(output) : output;
}
