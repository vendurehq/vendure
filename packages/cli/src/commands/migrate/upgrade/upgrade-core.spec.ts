import { describe, expect, it, vi } from 'vitest';

import { loadV4ProjectCore, loadV4RehearseCore } from './upgrade-core.js';

const fn = () => undefined;

// The project's @vendure/core and @vendure/core/upgrade, each with only its own functions
const project = vi.hoisted(() => ({
    core: {} as Record<string, unknown>,
    upgrade: undefined as Record<string, unknown> | undefined,
}));

vi.mock('../../../shared/project-core.js', () => ({
    requireProjectCore: () => project.core,
    requireProjectCoreUpgrade: () => {
        if (!project.upgrade) {
            throw new Error("Cannot find module '@vendure/core/upgrade'");
        }
        return project.upgrade;
    },
}));

const target = { coreVersion: '4.0.0' };

describe('loadV4ProjectCore()', () => {
    it('takes the migration functions from @vendure/core and the upgrade ones from @vendure/core/upgrade', () => {
        project.core = { runMigrations: fn, generateMigration: fn };
        project.upgrade = {
            verifyV4UpgradeOfDatabase: fn,
            generateV4UpgradeFinishMigration: fn,
            generateV4UpgradeSchemaMigration: fn,
            previewOrderPricingBackfillOfDatabase: fn,
        };
        expect(Object.keys(loadV4ProjectCore('run', target, '/')).sort()).toEqual([
            'generateMigration',
            'generateV4UpgradeFinishMigration',
            'generateV4UpgradeSchemaMigration',
            'runMigrations',
            'verifyV4UpgradeOfDatabase',
        ]);
        expect(loadV4RehearseCore('rehearse', target, '/')).toHaveProperty(
            'previewOrderPricingBackfillOfDatabase',
            fn,
        );
    });

    it('asks for the v4 packages when the core has no upgrade entry point, as a v3 core', () => {
        project.core = { runMigrations: fn, generateMigration: fn };
        project.upgrade = undefined;
        expect(loadV4ProjectCore('run', { coreVersion: '3.9.1' }, '/')).toEqual({
            vendureResult: 'error',
            code: 'migrate.upgrade-needs-v4-packages',
            details: { phase: 'run', version: '3.9.1' },
        });
    });

    it('asks for the v4 packages when the upgrade entry point lacks a function', () => {
        project.core = { runMigrations: fn, generateMigration: fn };
        project.upgrade = { verifyV4UpgradeOfDatabase: fn };
        expect(loadV4ProjectCore('verify', target, '/')).toMatchObject({
            code: 'migrate.upgrade-needs-v4-packages',
        });
    });
});
