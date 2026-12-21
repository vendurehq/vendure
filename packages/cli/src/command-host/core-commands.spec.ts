import { isValidErrorCode } from '@vendure/common/lib/command';
import { buildCommandManifest, mergeManifests } from '@vendure/common/lib/command/manifest';
import { describe, expect, it } from 'vitest';

import { coreCommandDefinitions } from './core-commands.js';
import { hostErrors } from './host-errors.js';
import { kebab } from './naming.js';

describe('core command definitions', () => {
    // The codes of the commands are checked when their manifest merges, below. Host errors are in
    // no manifest.
    it('use host error codes of the shape namespace.kebab-name', () => {
        const codes = Object.values(hostErrors).map(error => error.code);
        expect(codes.filter(code => !isValidErrorCode(code))).toEqual([]);
    });

    it('build into a manifest the host accepts', async () => {
        const manifest = await buildCommandManifest('@vendure/cli', '0.0.0', coreCommandDefinitions);
        const merged = mergeManifests([manifest]);
        expect(merged.map(c => c.path.join(' ')).sort()).toEqual([
            'add',
            'add api-extension',
            'add codegen',
            'add dashboard',
            'add entity',
            'add job-queue',
            'add plugin',
            'add service',
            'api',
            'auth login',
            'auth logout',
            'auth status',
            'auth wait',
            'build',
            'codemod',
            'commands',
            'console link',
            'console status',
            'console unlink',
            'dev',
            'devserver logs',
            'devserver start',
            'devserver status',
            'devserver stop',
            'devserver wait',
            'doctor',
            'explain',
            'guide',
            'mcp install',
            'migrate',
            'migrate generate',
            'migrate revert',
            'migrate run',
            'migrate upgrade finish',
            'migrate upgrade generate',
            'migrate upgrade preview',
            'migrate upgrade rehearse',
            'migrate upgrade run',
            'migrate upgrade status',
            'migrate upgrade verify',
            'plugins',
            'plugins add',
            'plugins remove',
            'schema',
            'seed',
            'start',
            'store check',
            'store merge',
            'superadmin restore',
        ]);
    });

    it.each(coreCommandDefinitions.map(def => [def.path.join(' '), def] as const))(
        '%s loads its modules',
        async (_name, def) => {
            expect((await def.schemas()).input['~standard']).toBeDefined();
            expect(typeof (await def.run()).run).toBe('function');
            if (def.plan) {
                expect(typeof (await def.plan()).plan).toBe('function');
            }
            if (def.render) {
                expect(typeof (await def.render()).render).toBe('function');
            }
        },
    );

    it.each(coreCommandDefinitions.map(def => [def.path.join(' '), def] as const))(
        '%s has examples that start with its own path and use flags it has',
        async (_name, def) => {
            const manifest = (await buildCommandManifest('@vendure/cli', '0.0.0', [def])).commands[0];
            const known = new Set([
                ...Object.keys((manifest.input.properties as object) ?? {}).map(kebab),
                'json',
                'input',
            ]);
            for (const example of def.examples ?? []) {
                const words = example.split(/\s+/);
                expect(words.slice(0, 1 + def.path.length)).toEqual(['vendure', ...def.path]);
                for (const word of words.filter(w => w.startsWith('--'))) {
                    expect(known.has(word.slice(2))).toBe(true);
                }
            }
        },
    );

    it('has a plan() on every command that declares consents', () => {
        for (const def of coreCommandDefinitions) {
            if (def.consents) {
                expect(def.plan).toBeDefined();
            }
        }
    });
});
