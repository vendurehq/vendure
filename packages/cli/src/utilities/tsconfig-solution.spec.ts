import fs from 'fs-extra';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ts } from 'ts-morph';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTsMorphProject } from './ast-utils.js';
import { getSolutionReferences, resolveSolutionTsConfig } from './tsconfig-solution.js';

describe('solution tsconfig', () => {
    let dir: string;
    let originalCwd: string;

    beforeEach(() => {
        originalCwd = process.cwd();
        dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'vendure-solution-tsconfig-')));
    });
    afterEach(() => {
        process.chdir(originalCwd);
        fs.removeSync(dir);
    });

    const file = (name: string) => path.join(dir, name);
    const writeSolution = (references: string[]) =>
        fs.outputFileSync(
            file('tsconfig.json'),
            // JSON with comments and trailing commas, as TypeScript reads it.
            `{
                // Lists no files of its own.
                "files": [],
                "references": [${references.map(reference => `{ "path": "${reference}" },`).join('\n')}],
            }`,
        );

    describe('getSolutionReferences()', () => {
        it('returns undefined for a config that lists files', () => {
            fs.outputJsonSync(file('tsconfig.json'), {
                include: ['src'],
                references: [{ path: './a.json' }],
            });
            expect(getSolutionReferences(file('tsconfig.json'))).toBeUndefined();
            fs.outputJsonSync(file('tsconfig.json'), { compilerOptions: {} });
            expect(getSolutionReferences(file('tsconfig.json'))).toBeUndefined();
            fs.outputJsonSync(file('tsconfig.json'), { files: ['a.ts'], references: [{ path: './a.json' }] });
            expect(getSolutionReferences(file('tsconfig.json'))).toBeUndefined();
        });

        it('returns the existing references, the app config first', () => {
            fs.outputJsonSync(file('tsconfig.node.json'), {});
            fs.outputJsonSync(file('tsconfig.app.json'), {});
            fs.outputJsonSync(file('packages/lib/tsconfig.json'), {});
            writeSolution([
                './tsconfig.node.json',
                './tsconfig.app.json',
                './packages/lib',
                './missing.json',
            ]);

            expect(getSolutionReferences(file('tsconfig.json'))).toEqual([
                file('tsconfig.app.json'),
                file('tsconfig.node.json'),
                file('packages/lib/tsconfig.json'),
            ]);
        });
    });

    describe('resolveSolutionTsConfig()', () => {
        it('resolves to the app config, following nested solutions', () => {
            fs.outputJsonSync(file('tsconfig.app.json'), {
                files: [],
                references: [{ path: './inner.json' }],
            });
            fs.outputJsonSync(file('inner.json'), { compilerOptions: { target: 'es2020' } });
            writeSolution(['./tsconfig.app.json']);

            expect(resolveSolutionTsConfig(file('tsconfig.json'))).toBe(file('inner.json'));
        });

        it('resolves to the referenced config that includes the given file', () => {
            fs.outputFileSync(file('src/app.ts'), '');
            fs.outputFileSync(file('server/main.ts'), '');
            fs.outputJsonSync(file('tsconfig.app.json'), { include: ['src'] });
            fs.outputJsonSync(file('tsconfig.server.json'), { include: ['server'] });
            writeSolution(['./tsconfig.app.json', './tsconfig.server.json']);

            expect(resolveSolutionTsConfig(file('tsconfig.json'), file('server/main.ts'))).toBe(
                file('tsconfig.server.json'),
            );
            expect(resolveSolutionTsConfig(file('tsconfig.json'), file('src/app.ts'))).toBe(
                file('tsconfig.app.json'),
            );
            expect(resolveSolutionTsConfig(file('tsconfig.json'), file('elsewhere.ts'))).toBe(
                file('tsconfig.app.json'),
            );
        });

        it('returns any other config as it is, and survives a reference cycle', () => {
            fs.outputJsonSync(file('tsconfig.json'), { compilerOptions: {} });
            expect(resolveSolutionTsConfig(file('tsconfig.json'))).toBe(file('tsconfig.json'));

            fs.outputJsonSync(file('a.json'), { files: [], references: [{ path: './b.json' }] });
            fs.outputJsonSync(file('b.json'), { files: [], references: [{ path: './a.json' }] });
            expect(() => resolveSolutionTsConfig(file('a.json'))).not.toThrow();
        });

        it('returns a solution with no existing reference as it is', () => {
            writeSolution(['./missing.json']);
            expect(resolveSolutionTsConfig(file('tsconfig.json'))).toBe(file('tsconfig.json'));
        });
    });

    describe('getTsMorphProject()', () => {
        it('opens the source of the configs that a solution tsconfig references', async () => {
            fs.outputJsonSync(file('package.json'), { dependencies: { '@vendure/core': '4.0.0' } });
            fs.outputFileSync(file('src/app.ts'), 'export const app = 1;');
            fs.outputFileSync(file('scripts/tool.ts'), 'export const tool = 1;');
            fs.outputJsonSync(file('tsconfig.app.json'), {
                compilerOptions: { target: 'es2020' },
                include: ['src'],
            });
            fs.outputJsonSync(file('tsconfig.scripts.json'), { include: ['scripts'] });
            writeSolution(['./tsconfig.scripts.json', './tsconfig.app.json']);
            process.chdir(dir);

            const { project, vendureTsConfig, tsConfigPath } = await getTsMorphProject();

            expect(project.getSourceFiles().map(sourceFile => sourceFile.getBaseName())).toEqual(
                expect.arrayContaining(['app.ts', 'tool.ts']),
            );
            // The directory of the project, which a solution tsconfig with no files used to lack.
            expect(project.getDirectory('.')?.getPath()).toBe(dir);
            expect(tsConfigPath).toBe(file('tsconfig.json'));
            expect(vendureTsConfig).toBe(file('tsconfig.json'));
            expect(project.getCompilerOptions().target).toBe(ts.ScriptTarget.ES2020);
        });
    });
});
