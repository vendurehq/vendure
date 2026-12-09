import { CommandContext, ErrorResult, fail } from '@vendure/common/lib/command';

import { configErrorResult, loadProjectConfig, ProjectConfig } from '../../../shared/load-project-config.js';
import { requireProjectCore } from '../../../shared/project-core.js';

import { configUnreadable, coreUnsupported, restoreFailed } from './superadmin-restore.errors.js';

export type ProjectCore = ReturnType<typeof requireProjectCore>;

/** Loads the project's Vendure config, or the error that says why it could not be loaded. */
export async function openAdminProject(
    configFile: string | undefined,
    ctx: Pick<CommandContext, 'cwd' | 'signal'>,
): Promise<ProjectConfig | ErrorResult> {
    try {
        return await loadProjectConfig({ cwd: ctx.cwd, configFile, signal: ctx.signal });
    } catch (e) {
        return configErrorResult(e, ctx.signal, configUnreadable);
    }
}

/**
 * Loads the project's `@vendure/core`, or the error that says why it cannot restore SuperAdmin
 * access: it cannot be loaded, or it is older than Vendure 4.
 */
export function openProjectCore(ctx: Pick<CommandContext, 'cwd'>): ProjectCore | ErrorResult {
    let core: ProjectCore;
    try {
        core = requireProjectCore(ctx.cwd);
    } catch (e) {
        return fail(restoreFailed, { message: e instanceof Error ? e.message : String(e) });
    }
    if (typeof core.AdministratorService?.prototype?.restoreSuperAdminAccess !== 'function') {
        return fail(coreUnsupported, { version: core.VENDURE_VERSION ?? 'unknown' });
    }
    return core;
}
