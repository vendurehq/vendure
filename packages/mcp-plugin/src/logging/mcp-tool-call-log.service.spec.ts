import { REDACTED_SECRET_PLACEHOLDER } from '@vendure/common/lib/shared-constants';
import { Logger } from '@vendure/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { McpToolCallLog } from '../entities/mcp-tool-call-log.entity';
import { McpToolCallEvent } from '../events/mcp-tool-call.event';
import { resolveMcpPluginOptions } from '../resolve-options';
import { McpPluginOptions } from '../types';

import { McpToolCallLogService } from './mcp-tool-call-log.service';

/** Options to steer the persistence / event-publish mocks. */
interface LoggingFailures {
    saveThrows?: boolean;
    publishThrows?: boolean;
}

function build(options: McpPluginOptions, failures: LoggingFailures = {}) {
    const savedLogs: McpToolCallLog[] = [];
    const publishedEvents: McpToolCallEvent[] = [];
    const save = vi.fn((entity: McpToolCallLog) => {
        if (failures.saveThrows) {
            return Promise.reject(new Error('save failed'));
        }
        entity.id = savedLogs.length + 1;
        savedLogs.push(entity);
        return Promise.resolve(entity);
    });
    const getRepository = vi.fn(() => ({ save }));
    const connection = { getRepository };
    const publish = vi.fn((event: McpToolCallEvent) => {
        if (failures.publishThrows) {
            return Promise.reject(new Error('subscriber failed'));
        }
        publishedEvents.push(event);
        return Promise.resolve();
    });
    const eventBus = { publish };
    const service = new McpToolCallLogService(
        connection as any,
        eventBus as any,
        resolveMcpPluginOptions(options),
        { hasSecretArg: (code: string, name: string) => code === 'card-handler' && name === 'apiKey' } as any,
    );
    return { service, savedLogs, publishedEvents, save, publish };
}

/** Minimal registered-tool stand-in for the logger (only name/pluginSource are read). */
function toolStub(name: string, pluginSource: string | null = 'TestPlugin') {
    return { name, pluginSource } as any;
}

describe('McpToolCallLogService tool-call logging', () => {
    let warnSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => {
        warnSpy.mockRestore();
    });

    it('does not store input/output under the default metadata capture', async () => {
        const { service, savedLogs } = build({});
        await service.logToolCall({
            executionContext: { ctx: { apiType: 'shop', store: { id: 1 } } } as any,
            tool: toolStub('t'),
            input: { email: 'a@b.com', note: 'hi' },
            output: { customer: { emailAddress: 'a@b.com' } },
            durationMs: 1,
            status: 'success',
        });
        expect(savedLogs[0].input).toBeNull();
        expect(savedLogs[0].output).toBeNull();
    });

    it("stores raw input/output verbatim when capture is 'full' and no redact function is set", async () => {
        const { service, savedLogs } = build({ logging: { capture: 'full' } });
        const input = { email: 'a@b.com', nested: { password: 'p' } };
        const output = { token: 'shown' };
        await service.logToolCall({
            executionContext: { ctx: { apiType: 'shop', store: { id: 1 } } } as any,
            tool: toolStub('t'),
            input,
            output,
            durationMs: 1,
            status: 'success',
        });
        expect(savedLogs[0].input).toEqual(input);
        expect(savedLogs[0].output).toEqual(output);
    });

    it('never stores a secret config arg in plain text, even before the operator redact function runs', async () => {
        const redact = vi.fn((call: { input: unknown; output: unknown }) => call);
        const { service, savedLogs } = build({ logging: { capture: 'full', redact } });
        const input = {
            id: '1',
            input: { handler: { code: 'card-handler', args: { apiKey: 'sk_live_secret', mode: 'live' } } },
        };
        await service.logToolCall({
            executionContext: { ctx: { apiType: 'admin', store: { id: 1 } } } as any,
            tool: toolStub('update_payment_method'),
            input,
            output: {
                handler: { code: 'card-handler', arguments: [{ name: 'apiKey', value: 'sk_live_secret' }] },
            },
            durationMs: 1,
            status: 'success',
        });
        expect(JSON.stringify(savedLogs[0])).not.toContain('sk_live_secret');
        expect(JSON.stringify(redact.mock.calls[0][0])).not.toContain('sk_live_secret');
        expect(savedLogs[0].input).toEqual({
            id: '1',
            input: {
                handler: {
                    code: 'card-handler',
                    args: { apiKey: REDACTED_SECRET_PLACEHOLDER, mode: 'live' },
                },
            },
        });
        // The tool ran with the real value, so the input it was given is left unchanged.
        expect(input.input.handler.args.apiKey).toBe('sk_live_secret');
    });

    it("applies the operator redact function when capture is 'full', persisting exactly what it returns", async () => {
        const seen: unknown[] = [];
        const redact = vi.fn((entry: { toolName: string; input: unknown; output: unknown }) => {
            seen.push(entry);
            return { input: { redacted: true }, output: null };
        });
        const { service, savedLogs } = build({ logging: { capture: 'full', redact } });
        await service.logToolCall({
            executionContext: { ctx: { apiType: 'shop', store: { id: 1 } } } as any,
            tool: toolStub('my_tool'),
            input: { email: 'a@b.com' },
            output: { secret: 1 },
            durationMs: 1,
            status: 'success',
        });
        expect(redact).toHaveBeenCalledOnce();
        expect(seen[0]).toEqual({
            toolName: 'my_tool',
            input: { email: 'a@b.com' },
            output: { secret: 1 },
        });
        expect(savedLogs[0].input).toEqual({ redacted: true });
        expect(savedLogs[0].output).toBeNull();
    });

    it('records the call without bodies and still publishes when the redact function throws', async () => {
        const redact = vi.fn(() => {
            throw new Error('boom');
        });
        const { service, savedLogs, publishedEvents, save } = build({ logging: { capture: 'full', redact } });
        await expect(
            service.logToolCall({
                executionContext: { ctx: { apiType: 'shop', store: { id: 1 } } } as any,
                tool: toolStub('my_tool'),
                input: { email: 'a@b.com' },
                output: { secret: 1 },
                durationMs: 1,
                status: 'success',
            }),
        ).resolves.toBeUndefined();
        // A broken redact function must not prevent the row from being saved: it is still saved
        // (with its metadata) and published, just with no bodies rather than the raw (unredacted)
        // ones.
        expect(save).toHaveBeenCalledOnce();
        expect(savedLogs).toHaveLength(1);
        expect(savedLogs[0].input).toBeNull();
        expect(savedLogs[0].output).toBeNull();
        expect(publishedEvents).toHaveLength(1);
        expect(warnSpy).toHaveBeenCalledOnce();
        expect(warnSpy.mock.calls[0][0]).toMatch(/logging\.redact/);
    });

    it('replaces an oversized body with a marker while a small body is stored verbatim', async () => {
        const { service, savedLogs, publishedEvents, save } = build({
            logging: { capture: 'full', maxBodyBytes: 50 },
        });
        const bigInput = { blob: 'x'.repeat(200) };
        const smallOutput = { ok: true };
        await service.logToolCall({
            executionContext: { ctx: { apiType: 'shop', store: { id: 1 } } } as any,
            tool: toolStub('t'),
            input: bigInput,
            output: smallOutput,
            durationMs: 1,
            status: 'success',
        });
        expect(save).toHaveBeenCalledOnce();
        const stored = savedLogs[0].input as { omitted: string; bytes: number };
        expect(stored.omitted).toMatch(/logging\.maxBodyBytes/);
        expect(stored.bytes).toBeGreaterThan(50);
        expect(savedLogs[0].output).toEqual(smallOutput);
        expect(publishedEvents).toHaveLength(1);
    });

    it('caps a body after redact has run, so an oversized redacted body still yields a marker', async () => {
        const redact = vi.fn(() => ({ input: { blob: 'x'.repeat(200) }, output: null }));
        const { service, savedLogs } = build({ logging: { capture: 'full', redact, maxBodyBytes: 50 } });
        await service.logToolCall({
            executionContext: { ctx: { apiType: 'shop', store: { id: 1 } } } as any,
            tool: toolStub('t'),
            input: { email: 'a@b.com' },
            output: { secret: 1 },
            durationMs: 1,
            status: 'success',
        });
        expect(redact).toHaveBeenCalledOnce();
        expect(savedLogs[0].input).toHaveProperty('omitted');
        expect(savedLogs[0].output).toBeNull();
    });

    it('publishes a McpToolCallEvent carrying the persisted row, for success and error', async () => {
        const { service, savedLogs, publishedEvents } = build({});
        const ctx = { apiType: 'shop', store: { id: 1 } } as any;
        await service.logToolCall({
            executionContext: { ctx } as any,
            tool: toolStub('t'),
            input: { email: 'a@b.com' },
            output: {},
            durationMs: 1,
            status: 'success',
        });
        await service.logToolCall({
            executionContext: { ctx } as any,
            tool: toolStub('t'),
            input: {},
            output: { message: 'boom' },
            durationMs: 1,
            status: 'error',
        });
        expect(publishedEvents).toHaveLength(2);
        expect(publishedEvents[0]).toBeInstanceOf(McpToolCallEvent);
        expect(publishedEvents[0].entry).toBe(savedLogs[0]);
        expect(publishedEvents[1].entry).toBe(savedLogs[1]);
        expect(publishedEvents[0].ctx).toBe(ctx);
        // Default metadata capture: the persisted row (and thus the event) carries no input body.
        expect(publishedEvents[0].entry.input).toBeNull();
    });

    // Unit tests cannot observe fields set by the entity constructor, so resolution is called directly.
    describe('actor resolution', () => {
        function resolve(grant: unknown, ctx: unknown) {
            const { service } = build({});
            return {
                actor: (service as any).resolveActor(grant, ctx),
                actorType: (service as any).resolveActorType(grant, ctx),
            };
        }

        it('takes actor and actorType from the grant when there is one', () => {
            const grant = { actorId: 42, actorType: 'customer' };
            const ctx = { apiType: 'admin', activeUserId: 7 };
            expect(resolve(grant, ctx)).toEqual({ actor: '42', actorType: 'customer' });
        });

        it('falls back to the logged-in user of an admin request', () => {
            expect(resolve(undefined, { apiType: 'admin', activeUserId: 7 })).toEqual({
                actor: '7',
                actorType: 'admin',
            });
        });

        it('falls back to the logged-in user of a shop request as a customer', () => {
            expect(resolve(undefined, { apiType: 'shop', activeUserId: 7 })).toEqual({
                actor: '7',
                actorType: 'customer',
            });
        });

        it('reports an anonymous shop request with no actor', () => {
            expect(resolve(undefined, { apiType: 'shop' })).toEqual({
                actor: null,
                actorType: 'anonymous',
            });
        });

        it('reports an anonymous admin request as admin with no actor', () => {
            expect(resolve(undefined, { apiType: 'admin' })).toEqual({
                actor: null,
                actorType: 'admin',
            });
        });
    });

    it('never throws and warns when the write fails (no event published)', async () => {
        const { service, publishedEvents } = build({}, { saveThrows: true });
        await expect(
            service.logToolCall({
                executionContext: { ctx: { apiType: 'shop', store: { id: 1 } } } as any,
                tool: toolStub('t'),
                input: {},
                output: {},
                durationMs: 1,
                status: 'success',
            }),
        ).resolves.toBeUndefined();
        expect(publishedEvents).toHaveLength(0);
        expect(warnSpy).toHaveBeenCalledOnce();
        expect(warnSpy.mock.calls[0][0]).toMatch(/Failed to record MCP tool call/);
    });

    it('never throws and warns distinctly when publish rejects after the row is saved', async () => {
        const { service, savedLogs } = build({}, { publishThrows: true });
        await expect(
            service.logToolCall({
                executionContext: { ctx: { apiType: 'shop', store: { id: 1 } } } as any,
                tool: toolStub('t'),
                input: {},
                output: {},
                durationMs: 1,
                status: 'success',
            }),
        ).resolves.toBeUndefined();
        expect(savedLogs).toHaveLength(1);
        expect(warnSpy).toHaveBeenCalledOnce();
        expect(warnSpy.mock.calls[0][0]).toMatch(/publishing its McpToolCallEvent failed/);
    });
});
