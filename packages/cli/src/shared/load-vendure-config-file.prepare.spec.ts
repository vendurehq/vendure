import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project } from 'ts-morph';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { registerPaths } = vi.hoisted(() => ({
    registerPaths: vi.fn(),
}));
vi.mock('tsconfig-paths', () => ({ register: registerPaths }));

import { loadVendureConfigFile, requireProjectModule } from './load-vendure-config-file.js';
import { VendureConfigRef } from './vendure-config-ref.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-cli-prepare-'));

function write(file: string, content: string) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return full;
}

describe('requireProjectModule', () => {
    beforeEach(() => {
        registerPaths.mockClear();
    });
    afterAll(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('registers the path mappings of a tsconfig once, and those of another tsconfig again', async () => {
        write(
            'tsconfig.base.json',
            JSON.stringify({ compilerOptions: { paths: { '@lib/*': ['./libs/*'] } } }),
        );
        write('apps/a/tsconfig.json', JSON.stringify({ extends: '../../tsconfig.base.json' }));
        write('apps/b/tsconfig.json', JSON.stringify({ extends: '../../tsconfig.base.json' }));
        const first = write('apps/a/first.js', 'module.exports = { value: 1 };');
        const second = write('apps/a/second.js', 'module.exports = { value: 2 };');
        const other = write('apps/b/other.js', 'module.exports = { value: 3 };');

        expect(await requireProjectModule(first)).toEqual({ value: 1 });
        expect(await requireProjectModule(second)).toEqual({ value: 2 });
        expect(registerPaths).toHaveBeenCalledTimes(1);
        // The mappings resolve against the tsconfig that declares them, not the one that extends it.
        expect(registerPaths).toHaveBeenCalledWith({ baseUrl: root, paths: { '@lib/*': ['./libs/*'] } });

        expect(await requireProjectModule(other)).toEqual({ value: 3 });
        expect(registerPaths).toHaveBeenCalledTimes(2);
    });

    it('uses only the paths of the derived tsconfig when both declare them', async () => {
        write(
            'tsconfig.shared.json',
            JSON.stringify({ compilerOptions: { paths: { '@base/*': ['./base/*'] } } }),
        );
        write(
            'apps/c/tsconfig.json',
            JSON.stringify({
                extends: '../../tsconfig.shared.json',
                compilerOptions: { paths: { '@own/*': ['./own/*'] } },
            }),
        );
        const file = write('apps/c/index.js', 'module.exports = {};');

        await requireProjectModule(file);
        expect(registerPaths).toHaveBeenCalledWith({
            baseUrl: path.join(root, 'apps', 'c'),
            paths: { '@own/*': ['./own/*'] },
        });
    });

    it('reads a tsconfig again after it failed to load', async () => {
        const tsconfig = write('apps/d/tsconfig.json', '{ not json');
        const file = write('apps/d/index.js', 'module.exports = {};');

        await expect(requireProjectModule(file)).rejects.toThrow(/TS1005/);
        fs.writeFileSync(tsconfig, JSON.stringify({ compilerOptions: { paths: { '@d/*': ['./d/*'] } } }));
        await requireProjectModule(file);
        expect(registerPaths).toHaveBeenCalledTimes(1);
    });
});

describe('loadVendureConfigFile', () => {
    afterAll(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    /** Loads the config of a file that is named with `--config`. */
    function load(file: string, content: string) {
        write('config/tsconfig.json', '{}');
        const full = write(`config/${file}`, content);
        const project = new Project({ skipLoadingLibFiles: true });
        project.addSourceFileAtPath(full);
        return loadVendureConfigFile(new VendureConfigRef(project, file));
    }

    // OSS-2097 — the message has to say what to change in the file
    it('names the file and the annotation when the config has no VendureConfig type', async () => {
        const error = await load('untyped.ts', 'export const config = { dbConnectionOptions: {} };').catch(
            e => e as Error,
        );

        expect((error as Error).message).toContain(path.join(root, 'config/untyped.ts'));
        expect((error as Error).message).toContain('export const config: VendureConfig = ');
    });

    it('names the variable when the config is not exported', async () => {
        const source = 'interface VendureConfig {}\nconst shopConfig: VendureConfig = {};';

        await expect(load('private.ts', source)).rejects.toThrow(
            /private\.ts declares the VendureConfig "shopConfig", but does not export it under that name/,
        );
    });
});
