import { CommandContext, CommandRunResult, fail, isErrorResult } from '@vendure/common/lib/command';
import { randomBytes } from 'node:crypto';

import { requireProjectCore, withCoreRunningInCli } from '../../../shared/project-core.js';

import {
    coreUnsupported,
    notAnAdministrator,
    passwordInvalid,
    restoreFailed,
} from './superadmin-restore.errors.js';
import { openAdminProject } from './superadmin-restore.project.js';
import { RestoreSuperadminInput, RestoreSuperadminOutput } from './superadmin-restore.schema.js';

type ProjectCore = ReturnType<typeof requireProjectCore>;
type ProjectApp = Awaited<ReturnType<ProjectCore['bootstrapWorker']>>['app'];

/**
 * Restores SuperAdmin access through the project's own `@vendure/core`, with Vendure bootstrapped
 * as a worker without its job queue. The host has already checked the consent.
 */
export async function run(
    input: RestoreSuperadminInput,
    ctx: CommandContext,
): Promise<CommandRunResult<RestoreSuperadminOutput>> {
    const project = await openAdminProject(input.config, ctx);
    if (isErrorResult(project)) {
        return project;
    }
    const core = requireProjectCore(ctx.cwd);
    if (typeof core.AdministratorService?.prototype?.restoreSuperAdminAccess !== 'function') {
        return fail(coreUnsupported, { version: core.VENDURE_VERSION ?? 'unknown' });
    }
    const generated = input.password === undefined;
    const password = input.password ?? generatePassword();

    ctx.progress('Restoring SuperAdmin access');
    let app: ProjectApp | undefined;
    try {
        return await withCoreRunningInCli(async () => {
            // Only errors are logged, so that the output of the command is not buried in bootstrap
            // logs, and stdout stays clean under --json.
            const logger = new core.DefaultLogger({ level: core.LogLevel.Error });
            app = (await core.bootstrapWorker({ ...project.config, logger })).app;
            warnWithoutNativeAdminLogin(app, core, ctx);
            const requestContext = await app
                .get(core.RequestContextService)
                .create({ apiType: 'admin', isGlobal: true });
            const result = await app
                .get(core.AdministratorService)
                .restoreSuperAdminAccess(requestContext, { identifier: input.identifier, password });
            switch (result.result) {
                case 'invalid-password':
                    return fail(passwordInvalid, { message: result.message });
                case 'not-an-administrator':
                    return fail(notAnAdministrator, { identifier: input.identifier });
                case 'restored':
                    return {
                        identifier: result.administrator.emailAddress,
                        administratorId: String(result.administrator.id),
                        created: result.created,
                        undeleted: result.undeleted,
                        roleAssigned: result.roleAssigned,
                        ...(generated ? { generatedPassword: password } : {}),
                    };
            }
        });
    } catch (e) {
        return fail(restoreFailed, { message: e instanceof Error ? e.message : String(e) });
    } finally {
        await app?.close();
    }
}

/**
 * The password is only useful if administrators can log in with the native strategy. A project
 * that logs administrators in through another provider only, gets the role and the restored
 * account, and is told the password does not apply.
 */
function warnWithoutNativeAdminLogin(app: ProjectApp, core: ProjectCore, ctx: CommandContext) {
    const strategies = app.get(core.ConfigService).authOptions.adminAuthenticationStrategy;
    if (!strategies.some(strategy => strategy.name === core.NATIVE_AUTH_STRATEGY_NAME)) {
        ctx.notice(
            'warning',
            'The Admin API has no native authentication strategy, so the new password cannot be used to log in. ' +
                'The administrator holds the SuperAdmin role through any other strategy it logs in with.',
        );
    }
}

/** 24 characters from 144 random bits, using only letters, digits, `-` and `_`. */
function generatePassword(): string {
    return randomBytes(18).toString('base64url');
}
