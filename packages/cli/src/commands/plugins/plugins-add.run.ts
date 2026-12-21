import { fail } from '@vendure/common/lib/command';

import { pluginsErrors } from './plugins.errors.js';

/**
 * Enables a package. A package the scope could not load is refused, using the scope's own rules,
 * so that it never writes an allowlist entry that startup would then report as broken.
 */
export async function run(input: { packageName: string; global?: boolean }) {
    const { enablePlugin, resolveTargetScope } = await import('./plugins.js');
    const packageName = input.packageName.trim();
    const scope = resolveTargetScope(input.global === true);
    if (!scope) {
        return fail(pluginsErrors.noProjectPackageJson, {});
    }
    const ineligible = scope.check(packageName);
    if (ineligible) {
        return fail(pluginsErrors.cannotEnable, { packageName, scope: scope.kind, reason: ineligible });
    }
    return { packageName, scope: scope.kind, enabled: true, file: enablePlugin(packageName, scope.kind) };
}
