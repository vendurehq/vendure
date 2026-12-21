import { afterEach, describe, expect, it, vi } from 'vitest';

import { presentForPeople } from '../command-host/present.js';

import { addDefinition } from './add/add.command.js';
import { migrateDefinition } from './migrate/migrate.command.js';

// The command chosen from the menu printed its own result, so the menu's output, the path it
// ran, is not printed after it.
describe.each([
    ['vendure add', addDefinition, ['add', 'plugin']],
    ['vendure migrate', migrateDefinition, ['migrate', 'run']],
])('%s presented to a person', (_, definition, command) => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each([
        ['the chosen command', command],
        ['a cancelled menu', null],
    ])('prints nothing of its own after %s', async (__, chosen) => {
        const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

        await presentForPeople(definition, {
            envelope: { schemaVersion: 1, status: 'ok', output: { command: chosen }, notices: [] },
            exitCode: 0,
            input: {},
        });

        expect(write).not.toHaveBeenCalled();
    });
});
