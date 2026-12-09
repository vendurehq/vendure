import { CommandContext, ErrorResult } from '@vendure/common/lib/command';

import { configErrorResult, loadProjectConfig, ProjectConfig } from '../../../shared/load-project-config.js';

import { configUnreadable } from './superadmin-restore.errors.js';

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
