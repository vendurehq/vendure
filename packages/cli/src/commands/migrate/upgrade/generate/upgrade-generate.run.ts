import { fail } from '@vendure/common/lib/command';

import { phaseNotImplemented } from '../upgrade.errors.js';

/** Not implemented yet: it reports the coded error that says so. */
export function run() {
    return Promise.resolve(fail(phaseNotImplemented, { phase: 'generate' }));
}
