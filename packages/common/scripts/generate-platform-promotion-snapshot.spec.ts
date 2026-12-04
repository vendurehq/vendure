import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { platformPromotionSnapshot } from '../src/platform-promotion-snapshot';

import { generatePlatformPromotionSnapshot } from './generate-platform-promotion-snapshot';

describe('generatePlatformPromotionSnapshot()', () => {
    const existingSnapshot = '// existing snapshot\n';
    let dir: string;
    let outputFile: string;

    function writeCatalog(body: unknown) {
        const file = path.join(dir, 'catalog.json');
        fs.writeFileSync(file, JSON.stringify(body));
        return file;
    }

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-promotion-'));
        outputFile = path.join(dir, 'platform-promotion-snapshot.ts');
        fs.writeFileSync(outputFile, existingSnapshot);
        vi.stubEnv('VENDURE_DASHBOARD_SKIP_PLATFORM_CATALOG_FETCH', '');
        // No test may reach a real host.
        vi.stubGlobal(
            'fetch',
            vi.fn(() => Promise.reject(new Error('Unexpected fetch'))),
        );
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('writes a valid dashboardPromotion', async () => {
        const source = writeCatalog({ offers: [], dashboardPromotion: platformPromotionSnapshot });

        await expect(generatePlatformPromotionSnapshot(source, outputFile)).resolves.toBe(true);
        const written = fs.readFileSync(outputFile, 'utf-8');
        expect(written).toContain('export const platformPromotionSnapshot: DashboardPromotionV1 = {');
        expect(written).toContain(platformPromotionSnapshot.capabilities[0].key);
    });

    // #5898 - a write failure must not truncate the last complete fallback snapshot.
    it.each([false, true])('preserves the snapshot when writing fails (partial write: %s)', async partial => {
        const source = writeCatalog({ dashboardPromotion: platformPromotionSnapshot });
        const filesBefore = fs.readdirSync(dir).sort();
        const writeFileSync = fs.writeFileSync.bind(fs);
        vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
            if (partial) {
                // Actually truncate and partially write the target before simulating disk exhaustion.
                writeFileSync(file, String(data).slice(0, 12), options);
            }
            throw Object.assign(new Error('simulated disk full'), { code: 'ENOSPC' });
        });

        await expect(generatePlatformPromotionSnapshot(source, outputFile)).resolves.toBe(false);

        expect(fs.readFileSync(outputFile, 'utf-8')).toBe(existingSnapshot);
        expect(fs.readdirSync(dir).sort()).toEqual(filesBefore);
        expect(console.warn).toHaveBeenCalledWith(
            'Platform catalog snapshot not changed: simulated disk full',
        );
    });

    // #5898 - a failed replacement must preserve the destination and remove temporary files.
    it('preserves the snapshot when renaming fails', async () => {
        const source = writeCatalog({ dashboardPromotion: platformPromotionSnapshot });
        const filesBefore = fs.readdirSync(dir).sort();
        vi.spyOn(fs, 'renameSync').mockImplementation(() => {
            throw Object.assign(new Error('simulated rename failure'), { code: 'EACCES' });
        });

        await expect(generatePlatformPromotionSnapshot(source, outputFile)).resolves.toBe(false);

        expect(fs.readFileSync(outputFile, 'utf-8')).toBe(existingSnapshot);
        expect(fs.readdirSync(dir).sort()).toEqual(filesBefore);
        expect(console.warn).toHaveBeenCalledWith(
            'Platform catalog snapshot not changed: simulated rename failure',
        );
    });

    // #5898 - the atomic replacement must also support generating a snapshot for the first time.
    it('creates a snapshot when the destination does not exist', async () => {
        const source = writeCatalog({ dashboardPromotion: platformPromotionSnapshot });
        fs.unlinkSync(outputFile);

        await expect(generatePlatformPromotionSnapshot(source, outputFile)).resolves.toBe(true);

        expect(fs.readFileSync(outputFile, 'utf-8')).toContain(
            'export const platformPromotionSnapshot: DashboardPromotionV1 = {',
        );
        expect(fs.readdirSync(dir).sort()).toEqual(['catalog.json', 'platform-promotion-snapshot.ts']);
    });

    // #5898 - a failure creating the temporary directory must leave the fallback intact.
    it('preserves the snapshot when the temporary directory cannot be created', async () => {
        const source = writeCatalog({ dashboardPromotion: platformPromotionSnapshot });
        vi.spyOn(fs, 'mkdtempSync').mockImplementation(() => {
            throw new Error('simulated directory creation failure');
        });

        await expect(generatePlatformPromotionSnapshot(source, outputFile)).resolves.toBe(false);
        expect(fs.readFileSync(outputFile, 'utf-8')).toBe(existingSnapshot);
        expect(fs.readdirSync(dir).sort()).toEqual(['catalog.json', 'platform-promotion-snapshot.ts']);
    });

    // #5898 - a cleanup error after a successful replacement must not report the refresh as failed.
    it('reports success when cleanup fails after the snapshot is replaced', async () => {
        const source = writeCatalog({ dashboardPromotion: platformPromotionSnapshot });
        vi.spyOn(fs, 'rmSync').mockImplementation(() => {
            throw new Error('simulated cleanup failure');
        });

        await expect(generatePlatformPromotionSnapshot(source, outputFile)).resolves.toBe(true);

        expect(fs.readFileSync(outputFile, 'utf-8')).toContain(
            'export const platformPromotionSnapshot: DashboardPromotionV1 = {',
        );
        expect(console.warn).toHaveBeenCalledOnce();
        expect(console.warn).toHaveBeenCalledWith(
            'Could not remove temporary platform catalog snapshot: simulated cleanup failure',
        );
    });

    // #5898 - a cleanup error after a failed replacement must not hide the original failure.
    it('reports the rename failure when cleanup also fails', async () => {
        const source = writeCatalog({ dashboardPromotion: platformPromotionSnapshot });
        vi.spyOn(fs, 'rmSync').mockImplementation(() => {
            throw new Error('simulated cleanup failure');
        });
        vi.spyOn(fs, 'renameSync').mockImplementation(() => {
            throw new Error('simulated rename failure');
        });

        await expect(generatePlatformPromotionSnapshot(source, outputFile)).resolves.toBe(false);

        expect(fs.readFileSync(outputFile, 'utf-8')).toBe(existingSnapshot);
        expect(console.warn).toHaveBeenCalledWith(
            'Platform catalog snapshot not changed: simulated rename failure',
        );
        expect(console.warn).toHaveBeenCalledWith(
            'Could not remove temporary platform catalog snapshot: simulated cleanup failure',
        );
    });

    // #5898 - concurrent refreshes must not share a temporary file.
    it('uses a separate temporary directory for each refresh', async () => {
        const source = writeCatalog({ dashboardPromotion: platformPromotionSnapshot });
        const mkdtempSync = vi.spyOn(fs, 'mkdtempSync');

        await expect(
            Promise.all([
                generatePlatformPromotionSnapshot(source, outputFile),
                generatePlatformPromotionSnapshot(source, outputFile),
            ]),
        ).resolves.toEqual([true, true]);

        const temporaryDirectories = mkdtempSync.mock.results.map(result => result.value as string);
        expect(temporaryDirectories).toHaveLength(2);
        expect(temporaryDirectories[0]).not.toBe(temporaryDirectories[1]);
        expect(temporaryDirectories.map(d => path.dirname(d))).toEqual([dir, dir]);
        expect(fs.readFileSync(outputFile, 'utf-8')).toContain(platformPromotionSnapshot.capabilities[0].key);
        expect(fs.readdirSync(dir).sort()).toEqual(['catalog.json', 'platform-promotion-snapshot.ts']);
    });

    it('keeps the snapshot and warns for an invalid dashboardPromotion', async () => {
        const [first, ...rest] = platformPromotionSnapshot.capabilities;
        const source = writeCatalog({
            dashboardPromotion: {
                ...platformPromotionSnapshot,
                capabilities: [{ ...first, benefits: ['only one'] }, ...rest],
            },
        });

        await expect(generatePlatformPromotionSnapshot(source, outputFile)).resolves.toBe(false);
        expect(fs.readFileSync(outputFile, 'utf-8')).toBe(existingSnapshot);
        expect(console.warn).toHaveBeenCalledOnce();
    });

    it('keeps the snapshot and warns when the source cannot be read', async () => {
        await expect(
            generatePlatformPromotionSnapshot(path.join(dir, 'missing.json'), outputFile),
        ).resolves.toBe(false);
        expect(fs.readFileSync(outputFile, 'utf-8')).toBe(existingSnapshot);
        expect(console.warn).toHaveBeenCalledOnce();
    });

    it('keeps the snapshot and sends no request when the skip variable is set', async () => {
        vi.stubEnv('VENDURE_DASHBOARD_SKIP_PLATFORM_CATALOG_FETCH', 'true');

        await expect(
            generatePlatformPromotionSnapshot('https://catalog.invalid/v1/catalog', outputFile),
        ).resolves.toBe(false);
        expect(fetch).not.toHaveBeenCalled();
        expect(fs.readFileSync(outputFile, 'utf-8')).toBe(existingSnapshot);
    });
});
