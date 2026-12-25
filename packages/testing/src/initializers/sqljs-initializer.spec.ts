import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SqljsInitializer } from './sqljs-initializer';

describe('SqljsInitializer', () => {
    let temporaryDir: string;

    /** Writes the database file, as SQL.js does with `autoSave`. */
    const save = (options: { location?: string }) => fs.writeFileSync(options.location ?? '', 'data');

    beforeEach(() => {
        temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-sqljs-'));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(temporaryDir, { recursive: true, force: true });
    });

    // #5322: another worker creates the shared data directory just before this worker's mkdir
    it('populates when another worker creates the directory just before mkdir', async () => {
        const dataDir = path.join(temporaryDir, 'data');
        const initializer = new SqljsInitializer(dataDir);
        const options = await initializer.init('first.spec.ts', { type: 'sqljs' });
        const mkdir = fs.mkdirSync;
        const mkdirSpy = vi.spyOn(fs, 'mkdirSync').mockImplementationOnce((directory, mkdirOptions) => {
            mkdir(directory, { recursive: true });
            return mkdir(directory, mkdirOptions);
        });
        const populate = vi.fn(async () => {
            expect(fs.statSync(dataDir).isDirectory()).toBe(true);
            expect(options.autoSave).toBe(true);
            expect(options.synchronize).toBe(true);
            save(options);
        });

        await initializer.populate(populate);

        expect(mkdirSpy).toHaveBeenCalledOnce();
        expect(populate).toHaveBeenCalledOnce();
        expect(options.autoSave).toBe(false);
        expect(options.synchronize).toBe(false);
    });

    it('creates missing parent directories', async () => {
        const dataDir = path.join(temporaryDir, 'nested', 'data');
        const initializer = new SqljsInitializer(dataDir);
        const options = await initializer.init('nested.spec.ts', { type: 'sqljs' });
        const populate = vi.fn(async () => {
            expect(fs.statSync(dataDir).isDirectory()).toBe(true);
            save(options);
        });

        await initializer.populate(populate);

        expect(populate).toHaveBeenCalledOnce();
    });

    it('populates a new database in an existing directory', async () => {
        const initializer = new SqljsInitializer(temporaryDir);
        const options = await initializer.init('existing.spec.ts', { type: 'sqljs' });
        const populate = vi.fn(async () => save(options));

        await initializer.populate(populate);

        expect(populate).toHaveBeenCalledOnce();
        expect(options.location).toBe(path.join(temporaryDir, 'existing.spec.ts.sqlite'));
        expect(fs.readdirSync(temporaryDir)).toEqual(['existing.spec.ts.sqlite']);
    });

    it('populates again after an interrupted run', async () => {
        const interrupted = new SqljsInitializer(temporaryDir);
        const interruptedOptions = await interrupted.init('interrupted.spec.ts', { type: 'sqljs' });
        await expect(
            interrupted.populate(async () => {
                save(interruptedOptions);
                throw new Error('interrupted');
            }),
        ).rejects.toThrow('interrupted');
        expect(fs.readdirSync(temporaryDir)).toEqual([]);
        // A server that starts with these options must not save to the removed file.
        expect(interruptedOptions).toMatchObject({
            location: path.join(temporaryDir, 'interrupted.spec.ts.sqlite'),
            autoSave: false,
            synchronize: false,
        });

        const initializer = new SqljsInitializer(temporaryDir);
        const options = await initializer.init('interrupted.spec.ts', { type: 'sqljs' });
        const populate = vi.fn(async () => save(options));
        await initializer.populate(populate);

        expect(populate).toHaveBeenCalledOnce();
    });

    it('does not populate the file that a killed run with the same process id left', async () => {
        const initializer = new SqljsInitializer(temporaryDir);
        const options = await initializer.init('killed.spec.ts', { type: 'sqljs' });
        const leftover = path.join(temporaryDir, `killed.spec.ts.sqlite.${process.pid}.partial.sqlite`);
        fs.writeFileSync(leftover, 'old data');

        await initializer.populate(async () => {
            expect(options.location).toBe(leftover);
            expect(fs.existsSync(leftover)).toBe(false);
            save(options);
        });

        expect(fs.readdirSync(temporaryDir)).toEqual(['killed.spec.ts.sqlite']);
    });

    it('does not populate an already cached database', async () => {
        const initializer = new SqljsInitializer(temporaryDir);
        await initializer.init('cached.spec.ts', { type: 'sqljs' });
        fs.writeFileSync(path.join(temporaryDir, 'cached.spec.ts.sqlite'), 'cached');
        const populate = vi.fn(async () => undefined);

        await initializer.populate(populate);

        expect(populate).not.toHaveBeenCalled();
    });
});
