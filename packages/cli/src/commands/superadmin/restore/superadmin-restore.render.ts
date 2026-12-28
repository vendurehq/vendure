import { log } from '@clack/prompts';
import { isSecretFileReference } from '@vendure/common/lib/command';

import { RestoreSuperadminOutput } from './superadmin-restore.schema.js';

export function render(output: RestoreSuperadminOutput): void {
    const changes = [
        output.created ? 'created the administrator' : undefined,
        output.undeleted ? 'restored the deleted administrator' : undefined,
        output.reenabled ? 'enabled the disabled administrator' : undefined,
        'set a new password',
        output.created ? undefined : 'ended its sessions',
        output.roleAssigned ? 'assigned the SuperAdmin role' : 'it already held the SuperAdmin role',
    ].filter(Boolean);
    log.success(`SuperAdmin access restored for ${output.identifier}: ${changes.join(', ')}.`);
    // A host that keeps secrets out of the output puts a file reference here instead.
    const generated: unknown = output.generatedPassword;
    if (isSecretFileReference(generated)) {
        log.info(`The generated password is in ${generated.secretFile}, which only you can read.`);
    } else if (typeof generated === 'string') {
        log.info(`Generated password: ${generated}\nIt is shown once. Change it after you log in.`);
    }
}
