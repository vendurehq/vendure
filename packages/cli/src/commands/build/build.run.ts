import { CommandContext, fail, failed } from '@vendure/common/lib/command';

import { buildErrors } from './build.errors.js';
import type { BuildOptions, BuildTarget } from './build.js';

type BuildInput = BuildOptions & { target: BuildTarget };

/**
 * Builds the selected targets. The build tools' output and the status lines reach the caller as
 * `output` events. The progress display is drawn only for a person at a terminal, the one caller
 * the host may ask (`ctx.ask`).
 */
export async function run(input: BuildInput, ctx: CommandContext) {
    if (ctx.mcp && input.watch) {
        return fail(buildErrors.watchNotATool, {});
    }
    const { runBuild } = await import('./build.js');
    const { target, ...options } = input;
    const result = await runBuild(target, options, {
        io: {
            write: (stream, text) => ctx.output(text, stream),
            info: message => ctx.notice('info', message),
            warn: message => ctx.notice('warning', message),
            interactive: ctx.ask !== undefined,
        },
        signal: ctx.signal,
        cwd: ctx.cwd,
    });
    if (result.startError !== undefined) {
        return fail(buildErrors.startFailed, { message: result.startError });
    }
    const output = { target, processExitCode: result.exitCode, stopped: result.stopped };
    return result.exitCode !== 0 && !result.stopped ? failed(output) : output;
}
