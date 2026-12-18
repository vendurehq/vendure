/**
 * E2E tests for `vendure superadmin restore`. Each runs through the command host against a
 * project with a SQLite database, the way the CLI runs it.
 */
import * as fs from 'fs-extra';
import * as path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { runCommandInHarness } from '../src/command-host/__tests__/command-harness.js';
import { loadMergedManifest } from '../src/command-host/manifest.js';
import { isExposed } from '../src/command-host/mcp/server.js';
import { superadminRestoreDefinition } from '../src/commands/superadmin/restore/superadmin-restore.command.js';

import { config } from './fixtures/superadmin-restore-project/src/vendure-config.js';

const PROJECT_DIR = path.join(import.meta.dirname, 'fixtures', 'superadmin-restore-project');
const DB_PATH = path.join(PROJECT_DIR, 'superadmin-restore.db');
const PRISTINE_DB_PATH = path.join(PROJECT_DIR, 'superadmin-restore.pristine.db');

const secrets: Array<{ field: string; value: string }> = [];

function run(input: Record<string, unknown>) {
    return runCommandInHarness(superadminRestoreDefinition, input, {
        projectRoot: PROJECT_DIR,
        writeSecret: (_command, field, value) => {
            secrets.push({ field, value });
            return path.join(PROJECT_DIR, `secret-${secrets.length}`);
        },
    });
}

/** Runs the command with the consent its preview asks for, as a caller that agreed would. */
async function runWithConsent(input: Record<string, unknown>) {
    const first = await run(input);
    expect(first.envelope.status).toBe('incomplete');
    const need = first.envelope.needs?.find(n => n.kind === 'consent');
    if (!need || need.kind !== 'consent') {
        throw new Error('Expected the command to ask for consent');
    }
    return run({ ...input, [need.consent]: need.digest });
}

/** Opens the database read-only, to check what a run wrote. */
async function query<T = any>(sql: string, ...params: unknown[]): Promise<T[]> {
    const Database: any = (await import('better-sqlite3')).default;
    const db = new Database(DB_PATH, { readonly: true });
    try {
        return db.prepare(sql).all(...params) as T[];
    } finally {
        db.close();
    }
}

async function passwordMatches(identifier: string, password: string): Promise<boolean> {
    const [row] = await query<{ passwordHash: string }>(
        'SELECT passwordHash FROM authentication_method WHERE identifier = ?',
        identifier,
    );
    const bcrypt = await import('bcrypt');
    return bcrypt.compare(password, row.passwordHash);
}

describe('Restore SuperAdmin command E2E', { timeout: 120_000 }, () => {
    let originalCwd: string;

    beforeAll(async () => {
        originalCwd = process.cwd();
        process.chdir(PROJECT_DIR);
        await fs.remove(DB_PATH);
        // Creates the schema and the SuperAdmin, as a first start does.
        const { bootstrapWorker, DefaultLogger, LogLevel } = await import('@vendure/core');
        const { app } = await bootstrapWorker({
            ...config,
            logger: new DefaultLogger({ level: LogLevel.Error }),
        });
        await app.close();
        await fs.copy(DB_PATH, PRISTINE_DB_PATH);
    });

    beforeEach(async () => {
        process.chdir(PROJECT_DIR);
        await fs.copy(PRISTINE_DB_PATH, DB_PATH);
        secrets.length = 0;
    });

    afterAll(async () => {
        process.chdir(originalCwd);
        await fs.remove(DB_PATH);
        await fs.remove(PRISTINE_DB_PATH);
    });

    it('asks for consent, naming the administrator and the database, and changes nothing without it', async () => {
        const result = await run({ identifier: 'superadmin', password: 'new-password' });

        expect(result.envelope.status).toBe('incomplete');
        expect(result.envelope.needs).toEqual([
            expect.objectContaining({
                kind: 'consent',
                consent: 'restoreSuperadmin',
                preview: expect.objectContaining({
                    identifier: 'superadmin',
                    database: { type: 'better-sqlite3', database: DB_PATH },
                }),
            }),
        ]);
        expect(await passwordMatches('superadmin', 'superadmin')).toBe(true);
    });

    it('sets a new password for the built-in SuperAdmin', async () => {
        const result = await runWithConsent({ identifier: 'superadmin', password: 'new-password' });

        expect(result.envelope.status).toBe('ok');
        expect(result.envelope.output).toEqual({
            identifier: 'superadmin',
            administratorId: expect.any(String),
            created: false,
            undeleted: false,
            reenabled: false,
            roleAssigned: false,
        });
        expect(await passwordMatches('superadmin', 'new-password')).toBe(true);
        // The fixture uses the default in-memory cache, which a running server keeps for itself
        expect(result.envelope.notices).toEqual([
            expect.objectContaining({ level: 'info', message: expect.stringContaining('300 seconds') }),
        ]);
    });

    it('creates a SuperAdmin with a generated password, kept out of the output', async () => {
        const result = await runWithConsent({ identifier: 'ops@example.com' });

        expect(result.envelope.status).toBe('ok');
        expect(result.envelope.output).toMatchObject({
            identifier: 'ops@example.com',
            created: true,
            roleAssigned: true,
            generatedPassword: { secretFile: path.join(PROJECT_DIR, 'secret-1') },
        });
        // A new administrator has no sessions to end
        expect(result.envelope.notices.map(n => n.message)).not.toContainEqual(
            expect.stringContaining('sessionCacheTTL'),
        );
        expect(secrets).toEqual([{ field: 'generatedPassword', value: expect.any(String) }]);
        expect(secrets[0].value).toHaveLength(24);
        expect(await passwordMatches('ops@example.com', secrets[0].value)).toBe(true);
        const holders = await query(
            `SELECT a.userId FROM role_assignment a JOIN role r ON r.id = a.roleId
             JOIN user u ON u.id = a.userId
             WHERE r.code = '__super_admin_role__' AND u.identifier = 'ops@example.com'`,
        );
        expect(holders).toHaveLength(1);
    });

    it('refuses a password the password validation strategy rejects', async () => {
        const result = await runWithConsent({ identifier: 'superadmin', password: 'ab' });

        expect(result.envelope.status).toBe('error');
        expect(result.envelope.error).toMatchObject({ code: 'superadmin.password-invalid' });
        expect(await passwordMatches('superadmin', 'superadmin')).toBe(true);
    });

    it('is not offered as an MCP tool', async () => {
        // Built from the command declarations, as the MCP server builds its tool list
        const commands = await loadMergedManifest({
            coreManifestFile: '/nonexistent/vendure-commands.json',
            plugins: [],
        });
        const command = commands.find(c => c.path.join(' ') === 'superadmin restore');

        expect(command).toBeDefined();
        expect(command && isExposed(command)).toBe(false);
    });
});
