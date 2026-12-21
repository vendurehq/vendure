import { CommandContext, fail } from '@vendure/common/lib/command';
import fs from 'fs-extra';
import path from 'node:path';

import { codemodErrors } from './codemod.errors.js';
import { CodemodName, CODEMODS } from './codemods.js';
import { runWithReporter } from './shared/report.js';

type CodemodInput = { transform: CodemodName; path?: string };

/** Runs one codemod. Its messages reach the caller as notices and progress. */
export async function run(input: CodemodInput, ctx: CommandContext) {
    // The codemod runs on the directory the caller ran in, not the process's own.
    const targetPath = path.resolve(ctx.cwd, input.path ?? '.');
    if (input.path !== undefined) {
        if (!fs.existsSync(targetPath)) {
            return fail(codemodErrors.pathInvalid, { path: targetPath, reason: 'missing' });
        }
        if (!fs.statSync(targetPath).isDirectory()) {
            return fail(codemodErrors.pathInvalid, { path: targetPath, reason: 'not-a-directory' });
        }
    }
    try {
        await runWithReporter(
            {
                info: message => ctx.notice('info', message),
                warn: message => ctx.notice('warning', message),
                progress: message => ctx.progress(message),
            },
            () => CODEMODS[input.transform].run(targetPath),
        );
    } catch (e) {
        return fail(codemodErrors.failed, {
            transform: input.transform,
            message: e instanceof Error ? e.message : String(e),
        });
    }
    return { transform: input.transform, path: targetPath };
}
