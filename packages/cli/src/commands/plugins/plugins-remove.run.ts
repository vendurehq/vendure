import { fail } from '@vendure/common/lib/command';

import { pluginsErrors } from './plugins.errors.js';

/** Disables a package in the list it is enabled in. */
export async function run(input: { packageName: string; global?: boolean }) {
    const { disablePlugin, enabledByEnvironment, readEnabledPlugins, resolveTargetScope } =
        await import('./plugins.js');
    const packageName = input.packageName.trim();
    const scope = resolveTargetScope(input.global === true);
    if (!scope) {
        return fail(pluginsErrors.noProjectPackageJson, {});
    }
    if (scope.kind === 'global' && enabledByEnvironment(packageName)) {
        return fail(pluginsErrors.enabledByEnvironment, { packageName });
    }
    const enabled = readEnabledPlugins(scope.kind);
    if (!enabled.includes(packageName)) {
        const other = scope.kind === 'global' ? 'project' : 'global';
        return fail(pluginsErrors.notEnabled, {
            packageName,
            scope: scope.kind,
            enabled,
            enabledInOther: readEnabledPlugins(other).includes(packageName),
        });
    }
    return { packageName, scope: scope.kind, enabled: false, file: disablePlugin(packageName, scope.kind) };
}
