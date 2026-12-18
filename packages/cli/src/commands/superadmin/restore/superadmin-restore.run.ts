import { CommandContext, CommandRunResult, fail, isErrorResult } from '@vendure/common/lib/command';
import { randomBytes } from 'node:crypto';

import { withCoreRunningInCli } from '../../../shared/project-core.js';

import { passwordInvalid, restoreFailed } from './superadmin-restore.errors.js';
import { openAdminProject, openProjectCore, ProjectCore } from './superadmin-restore.project.js';
import { RestoreSuperadminInput, RestoreSuperadminOutput } from './superadmin-restore.schema.js';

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
    const core = openProjectCore(ctx);
    if (isErrorResult(core)) {
        return core;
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
                    return fail(passwordInvalid, { message: result.message, generated });
                case 'restored':
                    if (!result.created) {
                        noteCachedSessions(app, core, ctx);
                    }
                    return {
                        identifier: result.administrator.emailAddress,
                        administratorId: String(result.administrator.id),
                        created: result.created,
                        undeleted: result.undeleted,
                        reenabled: result.reenabled,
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
export function warnWithoutNativeAdminLogin(app: ProjectApp, core: ProjectCore, ctx: CommandContext) {
    const strategies = app.get(core.ConfigService).authOptions.adminAuthenticationStrategy;
    if (!strategies.some(strategy => strategy.name === core.NATIVE_AUTH_STRATEGY_NAME)) {
        ctx.notice(
            'warning',
            'The Admin API has no native authentication strategy, so the new password cannot be used to log in. ' +
                'The administrator holds the SuperAdmin role through any other strategy it logs in with.',
        );
    }
}

/**
 * The sessions are deleted in the database and in the session cache of this process. A running
 * server whose session cache is in its own memory, as with the default cache, does not see that
 * and accepts the cached sessions until `sessionCacheTTL` expires.
 */
function noteCachedSessions(app: ProjectApp, core: ProjectCore, ctx: CommandContext) {
    const ttl = app.get(core.ConfigService).authOptions.sessionCacheTTL;
    const duration = typeof ttl === 'number' ? `${ttl} seconds` : ttl;
    ctx.notice(
        'info',
        `A running server that keeps its session cache in memory, as it does by default, accepts the ` +
            `administrator's old sessions for up to ${duration} ` +
            '(sessionCacheTTL). Restart it to end them now. A shared cache, such as Redis, is already cleared.',
    );
}

/** 24 characters from 144 random bits, using only letters, digits, `-` and `_`. */
function generatePassword(): string {
    return randomBytes(18).toString('base64url');
}
