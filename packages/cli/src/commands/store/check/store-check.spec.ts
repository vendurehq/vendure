import { COMMAND_EXIT_CODES, fail } from '@vendure/common/lib/command';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../../command-host/__tests__/command-harness.js';
import { localAdminApiErrors } from '../../../shared/local-admin-api.js';
import { stripAnsi } from '../../../shared/strip-ansi.js';

import { storeCheckDefinition } from './store-check.command.js';
import { storeCheckErrors } from './store-check.errors.js';
import { render } from './store-check.render.js';
import { output, StoreCheckOutput } from './store-check.schema.js';

const send = vi.hoisted(() => vi.fn());

vi.mock('../../../shared/local-admin-api.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../shared/local-admin-api.js')>()),
    sendLocalAdminRequest: send,
}));

vi.mock('../../devserver/devserver.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../devserver/devserver.js')>()),
    resolveDevServerStateProject: () => '/project',
}));

const taxFinding = {
    code: 'store.tax.inclusive-rate-unknown',
    severity: 'ERROR' as const,
    message: 'Market "default" of store "default" has prices that include tax, but ...',
    storeId: '1',
    entityType: 'Zone',
    entityId: '2',
    countryCode: null,
    taxCategoryId: '3',
    fixes: [
        {
            id: 'tax-rate.create',
            path: ['admin_create_tax_rate'],
            input: { input: { name: 'Standard Europe', taxCategoryId: 3, target: { zoneId: 2 } } },
            description: 'Add a rate for the zone "Europe".',
        },
    ],
};

const passwordWarning = {
    code: 'store.auth.default-superadmin-password',
    severity: 'WARNING' as const,
    message: 'The superadmin still has the default password.',
    storeId: null,
    countryCode: null,
    taxCategoryId: null,
    fixes: [],
};

/** A JSON-RPC response of the Store MCP, as `fetch` returns it. */
function mcpResponse(body: unknown, status = 200) {
    return {
        status,
        headers: { get: () => 'application/json' },
        text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
    };
}

function report(ready: boolean, findings: unknown[]) {
    return mcpResponse({
        jsonrpc: '2.0',
        id: 1,
        result: { content: [{ type: 'text', text: '' }], structuredContent: { ready, findings } },
    });
}

function toolError(text: string) {
    return mcpResponse({
        jsonrpc: '2.0',
        id: 1,
        result: { isError: true, content: [{ type: 'text', text }] },
    });
}

describe('vendure store check', () => {
    beforeEach(() => {
        send.mockReset();
    });

    it('calls the check_store tool of the local Store MCP', async () => {
        send.mockResolvedValue(report(true, []));
        await runCommandInHarness(storeCheckDefinition, {});
        expect(send).toHaveBeenCalledWith(
            '/project',
            'mcp-admin',
            expect.objectContaining({
                method: 'tools/call',
                params: { name: 'check_store', arguments: {} },
            }),
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
    });

    it('is ok for a ready store, and the output matches the output schema', async () => {
        send.mockResolvedValue(report(true, [passwordWarning]));
        const { envelope, exitCode } = await runCommandInHarness(storeCheckDefinition, {});
        expect(envelope.status).toBe('ok');
        expect(exitCode).toBe(0);
        expect(output.parse(envelope.output)).toEqual({ ready: true, findings: [passwordWarning] });
    });

    it('fails with the report as output and a non-zero exit when the store is not ready', async () => {
        send.mockResolvedValue(report(false, [taxFinding, passwordWarning]));
        const { envelope, exitCode } = await runCommandInHarness(storeCheckDefinition, {});
        expect(envelope.status).toBe('failed');
        expect(exitCode).toBe(COMMAND_EXIT_CODES.failed);
        const parsed = output.parse(envelope.output);
        expect(parsed.ready).toBe(false);
        expect(parsed.findings.map(f => f.code)).toEqual([taxFinding.code, passwordWarning.code]);
    });

    it('passes on the error of the local Admin API helper', async () => {
        send.mockResolvedValue(fail(localAdminApiErrors.notRunning, {}));
        const { envelope, exitCode } = await runCommandInHarness(storeCheckDefinition, {});
        expect(envelope.status).toBe('error');
        expect(envelope.error?.code).toBe('devserver.not-running');
        expect(exitCode).toBe(localAdminApiErrors.notRunning.exit);
    });

    it('reports a Store MCP without the check_store tool', async () => {
        send.mockResolvedValue(toolError('Unknown MCP tool: check_store'));
        const { envelope, exitCode } = await runCommandInHarness(storeCheckDefinition, {});
        expect(envelope.status).toBe('error');
        expect(envelope.error?.code).toBe('store.check.not-supported');
        expect(envelope.error?.message).toContain('Unknown MCP tool: check_store');
        expect(exitCode).toBe(storeCheckErrors.notSupported.exit);
    });

    it('explains a refused credential by the local trust of the McpPlugin', async () => {
        send.mockResolvedValue(mcpResponse({ message: 'Unauthorized' }, 401));
        const { envelope } = await runCommandInHarness(storeCheckDefinition, {});
        expect(envelope.error?.code).toBe('store.check.not-authorized');
        expect(envelope.error?.message).toContain('`localTrust: false`');
        expect(envelope.error?.fixes).toEqual([
            expect.objectContaining({ path: ['devserver', 'logs'], input: { minSeverity: 'warn' } }),
        ]);
    });

    // The MCP SDK gives a refused tool call no code, so the text is not matched
    it('reports any refused or failed tool call with its message, and a fix that reads the logs', async () => {
        send.mockResolvedValue(toolError('MCP tool is disabled: check_store'));
        const { envelope } = await runCommandInHarness(storeCheckDefinition, {});
        expect(envelope.error?.code).toBe('store.check.not-supported');
        expect(envelope.error?.message).toContain('MCP tool is disabled: check_store');
        expect(envelope.error?.fixes).toEqual([expect.objectContaining({ path: ['devserver', 'logs'] })]);
    });

    it('reports a JSON-RPC error', async () => {
        send.mockResolvedValue(
            mcpResponse({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'Bad' } }, 400),
        );
        const { envelope } = await runCommandInHarness(storeCheckDefinition, {});
        expect(envelope.error?.code).toBe('store.check.query-failed');
        expect(envelope.error?.message).toContain('Bad');
    });

    it('reports a response without a report', async () => {
        send.mockResolvedValue(mcpResponse({ jsonrpc: '2.0', id: 1, result: {} }));
        const { envelope } = await runCommandInHarness(storeCheckDefinition, {});
        expect(envelope.error?.code).toBe('store.check.query-failed');
        expect(envelope.error?.message).toContain('The response has no report.');
    });
});

describe('render()', () => {
    it('prints each finding with its tool call fixes', () => {
        const out: StoreCheckOutput = { ready: false, findings: [taxFinding, passwordWarning] };
        const text = stripAnsi(render(out));
        expect(text).toContain('error store.tax.inclusive-rate-unknown');
        expect(text).toContain(
            'admin_create_tax_rate {"input":{"name":"Standard Europe","taxCategoryId":3,"target":{"zoneId":2}}}',
        );
        expect(text).toContain('warning store.auth.default-superadmin-password');
        expect(text).toContain('The store cannot take orders: 1 error, 1 warning.');
    });

    it('prints the id of a fix that no tool makes', () => {
        const finding = {
            ...taxFinding,
            fixes: [{ id: 'acme.logo.upload', input: { a: 1 }, description: 'Upload a logo.' }],
        };
        const text = stripAnsi(render({ ready: false, findings: [finding] }));
        expect(text).toContain('acme.logo.upload {"a":1}');
    });

    it('says when the store can take orders', () => {
        expect(stripAnsi(render({ ready: true, findings: [] }))).toBe('The store can take orders.');
    });
});
