import { defineError } from '@vendure/common/lib/command';

import { CLI_PLUGINS_ENV_VAR } from '../../shared/cli-global-plugin-config.js';

type Scope = 'global' | 'project';

/** Names the list that a command changes, so the message is unambiguous. */
export function scopeSuffix(scope: Scope): string {
    return scope === 'global' ? 'for this machine' : 'for this project';
}

export const pluginsErrors = {
    /** The project's package.json, which holds the project's list, could not be read. */
    noProjectPackageJson: defineError<Record<string, never>>({
        code: 'plugins.no-package-json',
        exit: 1,
        message: () => 'Could not find a project package.json.',
    }),
    /** The scope could not load the package, so enabling it would only break startup. */
    cannotEnable: defineError<{ packageName: string; scope: Scope; reason: string }>({
        code: 'plugins.cannot-enable',
        exit: 1,
        message: ({ packageName, scope, reason }) =>
            `Package "${packageName}" cannot be enabled ${scopeSuffix(scope)}: ${reason}`,
    }),
    /**
     * The environment variable is read afresh at every invocation, so removing the name from the
     * config file would change nothing.
     */
    enabledByEnvironment: defineError<{ packageName: string }>({
        code: 'plugins.enabled-by-environment',
        exit: 1,
        message: ({ packageName }) =>
            `Package "${packageName}" is enabled by the ${CLI_PLUGINS_ENV_VAR} environment variable, ` +
            `which this command cannot change. Unset ${CLI_PLUGINS_ENV_VAR}, or remove "${packageName}" from its value.`,
    }),
    notEnabled: defineError<{
        packageName: string;
        scope: Scope;
        enabled: string[];
        enabledInOther: boolean;
    }>({
        code: 'plugins.not-enabled',
        exit: 1,
        message: ({ packageName, scope, enabled }) =>
            `Package "${packageName}" is not an enabled CLI plugin ${scopeSuffix(scope)}, so there is nothing to remove. ` +
            (enabled.length > 0
                ? `Enabled plugins: ${enabled.join(', ')}.`
                : 'No CLI plugins are currently enabled.'),
        // The other list is the usual reason for this, so the fix names it.
        fix: ({ packageName, scope, enabledInOther }) =>
            enabledInOther
                ? [
                      {
                          description: `It is enabled ${scopeSuffix(scope === 'global' ? 'project' : 'global')}. Remove it there`,
                          path: ['plugins', 'remove'],
                          input: { packageName, global: scope !== 'global' },
                      },
                  ]
                : [],
    }),
};
