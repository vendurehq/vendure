import type {
    CommandEnvelope,
    CommandErrorDefinition,
    ErrorResult,
    ToolBehavior,
} from '@vendure/common/lib/command';
import { isErrorResult } from '@vendure/common/lib/command';
import { DEFAULT_SALES_CHANNEL_TOKEN_KEY } from '@vendure/common/lib/shared-constants';
import fs from 'node:fs';

import {
    DevServerState,
    getDevServerStateFilePath,
    isDevRunAlive,
    readDevServerState,
} from '../../commands/dev/state-file.js';
import {
    checkReadyState,
    localAdminApiErrorList,
    localAdminApiErrors,
    LocalAdminTarget,
    sendToLocalAdminTarget,
    toLocalAdminTarget,
} from '../../shared/local-admin-api.js';
import { errorResult } from '../host.js';

import { adminToolsErrors } from './admin-proxy.errors.js';

/** Proxied tools are named after their toolset on the Store MCP. */
export const ADMIN_TOOL_PREFIX = 'admin_';

/**
 * The `_meta` key under which the Store MCP lists a tool's search keywords. It matches
 * `MCP_TOOL_KEYWORDS_META_KEY` in `@vendure/mcp-plugin`, which the CLI does not depend on.
 */
export const STORE_TOOL_KEYWORDS_META_KEY = 'vendure.io/keywords';

/**
 * The header that selects the SalesChannel of a Store MCP call, until `set_active_store` names the
 * one the server reads (`apiOptions.salesChannelTokenKey`).
 */
export const SALES_CHANNEL_TOKEN_HEADER = DEFAULT_SALES_CHANNEL_TOKEN_KEY;

/** How long a check that the dev server's process is alive is reused. It runs `ps`. */
const ALIVE_CHECK_TTL_MS = 1000;

/** How often the state file is checked for a start or stop of the dev server. */
const WATCH_INTERVAL_MS = 1000;

/** How long one tool call to the Store MCP may take. */
const REQUEST_TIMEOUT_MS = 60_000;

/** How long reading the tool list may take. The CLI's own tools are listed only after it. */
const LIST_TIMEOUT_MS = 5_000;

/** The protocol version sent on each stateless request to the Store MCP. */
export const STORE_PROTOCOL_VERSION = '2025-11-25';

/** A tool of the Store MCP, as the Developer MCP offers it. */
export interface AdminTool {
    /** The name the Developer MCP lists, `admin_<name>`. */
    name: string;
    /** The name of the tool on the Store MCP. */
    storeName: string;
    description: string;
    behavior: ToolBehavior;
    keywords: string[];
    inputSchema: unknown;
    annotations: Record<string, unknown>;
    title?: string;
}

/** What one JSON-RPC request to the Store MCP returned. */
export interface StoreResponse {
    /** The HTTP status. */
    status: number;
    /** The JSON-RPC response, or undefined when the body held none. */
    body: any;
}

/**
 * Sends one JSON-RPC message to the Store MCP's admin endpoint of the project's running dev
 * server, with the run's local-trust secret as the bearer token and the given extra headers.
 * Returns `devserver.unreachable` when the server at the target cannot be reached.
 */
export type SendToStore = (
    target: LocalAdminTarget,
    message: object,
    headers: Record<string, string>,
    signal: AbortSignal,
    timeoutMs?: number,
) => Promise<StoreResponse | ErrorResult>;

export interface AdminProxyOptions {
    /** The project directory, or undefined outside a Vendure project. */
    projectDir: string | undefined;
    send?: SendToStore;
    /** Reads the state file. Tests pass their own. */
    readState?: () => DevServerState | undefined;
    /** Whether the run that wrote the state is still running. Tests pass their own. */
    isAlive?: (state: DevServerState) => boolean;
    watchIntervalMs?: number;
}

/** Whether the admin tools can be called, and why not. */
type Availability =
    | { available: true; key: string; target: LocalAdminTarget }
    | { available: false; key: string; error: CommandEnvelope };

/**
 * The `admin_*` tools of the Developer MCP. They are the tools of the Store MCP that the running
 * dev server serves on `POST /mcp/admin`, called over HTTP from the `vendure mcp` process with the
 * local-trust secret of the run.
 *
 * - The state file of the run is read lazily, on each list and call, so a restarted dev server
 *   (a new secret, a new URL) is picked up at once.
 * - The tool list comes from `tools/list` on the Store MCP. A local-trust caller sees every tool
 *   there, whatever the plugin's `toolExposure`.
 * - Results are passed through unchanged, including the `incomplete` result of a destructive tool.
 * - The active Store is kept for this connection, as the token of its SalesChannel, and sent in the
 *   SalesChannel token header. `set_active_store` returns the token and the header's name under
 *   local trust, and the server keeps no state.
 * - When the state file appears or disappears, or a call fails, listeners are told that the tool
 *   list changed.
 */
export class AdminProxy {
    private readonly send: SendToStore;
    private readonly readState: () => DevServerState | undefined;
    private readonly isAlive: (state: DevServerState) => boolean;
    private readonly listeners = new Set<() => void>();
    private cached: { key: string; tools: AdminTool[] } | undefined;
    private lastKey: string | undefined;
    private salesChannelToken: string | undefined;
    private salesChannelHeader = SALES_CHANNEL_TOKEN_HEADER;
    private aliveCheck: { key: string; until: number; alive: boolean } | undefined;
    /** Why the last `tools/list` failed while the dev server was running. */
    private listError: CommandEnvelope | undefined;
    private watchTimer: NodeJS.Timeout | undefined;

    constructor(private readonly options: AdminProxyOptions) {
        this.send = options.send ?? sendToStore;
        const projectDir = options.projectDir;
        this.readState =
            options.readState ?? (() => (projectDir ? readDevServerState(projectDir) : undefined));
        const isAlive = options.isAlive ?? isDevRunAlive;
        // Each list and call checks the state, so the `ps` behind the check is reused briefly.
        this.isAlive = state => {
            const key = `${state.pid}:${state.startedAt}`;
            const now = Date.now();
            if (this.aliveCheck?.key !== key || this.aliveCheck.until < now) {
                this.aliveCheck = { key, until: now + ALIVE_CHECK_TTL_MS, alive: isAlive(state) };
            }
            return this.aliveCheck.alive;
        };
    }

    /** Calls the listener when the admin tools may have changed. */
    onListChanged(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Starts watching the state file, so that a start or stop of the dev server is noticed. */
    watch(): void {
        if (this.watchTimer || !this.options.projectDir) {
            return;
        }
        let statePath: string;
        try {
            statePath = getDevServerStateFilePath(this.options.projectDir);
        } catch {
            // On Windows without LOCALAPPDATA there is no state file to watch, and the tools report why.
            return;
        }
        // The signature is taken first, so a file written before the key is read is at worst
        // checked once more, never missed.
        let signature = statSignature(statePath);
        this.lastKey = this.availability().key;
        // Polling, since the file and its directory may not exist yet, which fs.watch cannot follow.
        // It compares the file's stat itself, because fs.watchFile can stop reporting changes
        // after the file appears.
        this.watchTimer = setInterval(() => {
            const next = statSignature(statePath);
            if (next !== signature) {
                signature = next;
                this.checkForChange();
            }
        }, this.options.watchIntervalMs ?? WATCH_INTERVAL_MS);
        this.watchTimer.unref();
    }

    /** Stops watching the state file. */
    close(): void {
        if (this.watchTimer) {
            clearInterval(this.watchTimer);
            this.watchTimer = undefined;
        }
        this.listeners.clear();
    }

    /**
     * Tells the listeners when the state of the dev server changed since it was last seen. Also
     * called after a failed call, since a dev server that crashed leaves its state file behind.
     */
    checkForChange(): void {
        // A failed call or a changed file may mean the run has gone, so check its process again.
        this.aliveCheck = undefined;
        const key = this.availability().key;
        if (key === this.lastKey) {
            return;
        }
        this.lastKey = key;
        this.cached = undefined;
        this.listError = undefined;
        this.notify();
    }

    private notify(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }

    /**
     * The coded error that explains why the admin tools cannot be called, or undefined when they
     * can. It does not contact the dev server.
     */
    unavailable(): CommandEnvelope | undefined {
        const availability = this.availability();
        return availability.available ? this.listError : availability.error;
    }

    /**
     * The admin tools of the running dev server. Empty when the dev server is not running, the
     * Store MCP is missing, or the dev server could not be reached.
     */
    async tools(signal: AbortSignal = new AbortController().signal): Promise<AdminTool[]> {
        const availability = this.availability();
        if (!availability.available) {
            return [];
        }
        if (this.cached?.key === availability.key) {
            return this.cached.tools;
        }
        const tools: AdminTool[] = [];
        let cursor: string | undefined;
        do {
            const response = await this.request(
                availability.target,
                'tools/list',
                cursor ? { cursor } : {},
                signal,
            );
            if (!response.ok) {
                this.listError = response.error;
                return [];
            }
            const result = response.result as { tools?: any[]; nextCursor?: string };
            for (const tool of result?.tools ?? []) {
                tools.push(toAdminTool(tool));
            }
            cursor = typeof result?.nextCursor === 'string' ? result.nextCursor : undefined;
        } while (cursor);
        this.cached = { key: availability.key, tools };
        if (this.listError) {
            // The list failed before, so a client may have listed no admin tools.
            this.listError = undefined;
            this.notify();
        }
        return tools;
    }

    /** Finds an admin tool by its `admin_*` name. */
    async find(name: string, signal?: AbortSignal): Promise<AdminTool | undefined> {
        if (!name.startsWith(ADMIN_TOOL_PREFIX)) {
            return undefined;
        }
        return (await this.tools(signal)).find(tool => tool.name === name);
    }

    /**
     * Calls a tool of the Store MCP by its `admin_*` name and returns the MCP tool result as the
     * Store MCP sent it. When the call cannot be made, the result is a coded error with fixes.
     */
    async call(
        name: string,
        args: Record<string, unknown>,
        signal: AbortSignal,
        options: { readonly?: boolean } = {},
    ): Promise<object> {
        const availability = this.availability();
        if (!availability.available) {
            return toolResult(availability.error);
        }
        const storeName = name.slice(ADMIN_TOOL_PREFIX.length);
        const response = await this.request(
            availability.target,
            'tools/call',
            { name: storeName, arguments: args },
            signal,
        );
        if (!response.ok) {
            return toolResult(options.readonly ? response.error : withMayHaveRun(response.error));
        }
        const result = response.result as { structuredContent?: any; isError?: boolean } | undefined;
        this.rememberSalesChannel(storeName, result);
        return result ?? {};
    }

    /** The SalesChannel token this connection sends, set by `set_active_store`. */
    get activeSalesChannelToken(): string | undefined {
        return this.salesChannelToken;
    }

    private rememberSalesChannel(
        storeName: string,
        result: { structuredContent?: any; isError?: boolean } | undefined,
    ) {
        const { salesChannelToken, salesChannelTokenHeader } = result?.structuredContent ?? {};
        if (storeName === 'set_active_store' && !result?.isError && typeof salesChannelToken === 'string') {
            this.salesChannelToken = salesChannelToken;
            if (typeof salesChannelTokenHeader === 'string' && salesChannelTokenHeader) {
                this.salesChannelHeader = salesChannelTokenHeader;
            }
        }
    }

    private async request(
        target: LocalAdminTarget,
        method: string,
        params: object,
        signal: AbortSignal,
    ): Promise<{ ok: true; result: unknown } | { ok: false; error: CommandEnvelope }> {
        const headers: Record<string, string> = {};
        if (this.salesChannelToken) {
            headers[this.salesChannelHeader] = this.salesChannelToken;
        }
        const message = { jsonrpc: '2.0', id: 1, method, params };
        const timeoutMs = method === 'tools/list' ? LIST_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
        let response: StoreResponse | ErrorResult;
        try {
            response = await this.send(target, message, headers, signal, timeoutMs);
        } catch (e) {
            if (signal.aborted) {
                throw e;
            }
            this.checkForChange();
            if ((e as Error).name === 'TimeoutError') {
                return {
                    ok: false,
                    error: errorEnvelope(adminToolsErrors.storeTimedOut, {
                        seconds: timeoutMs / 1000,
                    }),
                };
            }
            return {
                ok: false,
                error: errorEnvelope(adminToolsErrors.storeUnreachable, { reason: (e as Error).message }),
            };
        }
        if (isErrorResult(response)) {
            // The server at the target cannot be reached. A dev server that crashed leaves its state
            // file behind, so look again.
            this.checkForChange();
            return { ok: false, error: envelopeOf(response) };
        }
        if (response.status === 404) {
            return { ok: false, error: errorEnvelope(adminToolsErrors.storeMcpMissing, {}) };
        }
        if (response.status === 401) {
            return {
                ok: false,
                error: errorEnvelope(adminToolsErrors.storeRefused, {
                    message: 'it refused the local-trust secret of this run',
                }),
            };
        }
        if (
            response.status === 400 &&
            this.salesChannelToken &&
            /sales channel/.test(String(response.body?.message ?? ''))
        ) {
            // The server refuses an unknown SalesChannel token before the tool runs. The SalesChannel
            // was deleted or its token changed, so later calls go to the default store.
            this.salesChannelToken = undefined;
            return {
                ok: false,
                error: errorEnvelope(adminToolsErrors.salesChannelRefused, {
                    message: String(response.body?.message ?? 'the SalesChannel token was refused'),
                }),
            };
        }
        if (response.body?.jsonrpc && response.body.error) {
            const { code, message: text } = response.body.error as { code?: number; message?: string };
            return {
                ok: false,
                error: errorEnvelope(adminToolsErrors.storeRefused, {
                    message: text ?? `JSON-RPC error ${String(code)}`,
                }),
            };
        }
        if (response.status < 200 || response.status >= 300) {
            return {
                ok: false,
                error: errorEnvelope(adminToolsErrors.storeRefused, {
                    message: `HTTP ${response.status}`,
                }),
            };
        }
        if (!response.body) {
            // The server answered, so the call may have run.
            return {
                ok: false,
                error: errorEnvelope(adminToolsErrors.storeUnreachable, {
                    reason: 'its answer could not be read',
                }),
            };
        }
        return { ok: true, result: response.body.result };
    }

    private availability(): Availability {
        const projectDir = this.options.projectDir;
        if (!projectDir) {
            return unavailable('no-project', errorEnvelope(adminToolsErrors.noProject, {}));
        }
        let state: DevServerState | undefined;
        try {
            state = this.readState();
        } catch {
            state = undefined;
        }
        // The local Admin API helper checks the state. This method reads the state itself, because
        // the key that tells one run, and one restart of it, from another also comes from it.
        const ready = checkReadyState(state, this.isAlive);
        if (isErrorResult(ready)) {
            const key = state ? `${state.status}:${state.startedAt}:${state.restarts}` : 'stopped';
            return unavailable(
                ready.code === localAdminApiErrors.notRunning.code ? 'stopped' : key,
                envelopeOf(ready),
            );
        }
        const target = toLocalAdminTarget(ready, 'mcp-admin');
        if (isErrorResult(target)) {
            // The plugin logs its endpoint only when local trust is on, so a missing one names that fix.
            const error =
                target.code === localAdminApiErrors.endpointUnknown.code
                    ? errorEnvelope(adminToolsErrors.storeMcpMissing, {})
                    : envelopeOf(target);
            return unavailable(`${target.code}:${ready.startedAt}:${ready.restarts}`, error);
        }
        return {
            available: true,
            key: `ready:${ready.startedAt}:${ready.restarts}:${target.url}`,
            target,
        };
    }
}

/**
 * What tells one version of the state file from another: its inode, size and times, or
 * `missing`. The writer renames a new file into place, which gives it a new inode.
 */
function statSignature(file: string): string {
    try {
        const stat = fs.statSync(file);
        return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch {
        return 'missing';
    }
}

function unavailable(key: string, error: CommandEnvelope): Availability {
    return { available: false, key: `unavailable:${key}`, error };
}

function errorEnvelope<Details>(error: CommandErrorDefinition<Details>, details: Details): CommandEnvelope {
    return errorResult(error, details).envelope;
}

/** Errors after which a write is known not to have run. */
const NOT_SENT_CODES = new Set([
    localAdminApiErrors.notRunning.code,
    localAdminApiErrors.notReady.code,
    localAdminApiErrors.endpointUnknown.code,
    localAdminApiErrors.endpointNotLocal.code,
    adminToolsErrors.storeMcpMissing.code,
    adminToolsErrors.salesChannelRefused.code,
    adminToolsErrors.storeTimedOut.code,
]);

/**
 * Adds a warning to the error of a write that may have reached the server, such as a connection
 * that dropped during a restart, so the agent checks before it calls again.
 */
function withMayHaveRun(envelope: CommandEnvelope): CommandEnvelope {
    const code = envelope.error?.code ?? '';
    const refused = /ECONNREFUSED/.test(envelope.error?.message ?? '');
    if (NOT_SENT_CODES.has(code) || refused || code === adminToolsErrors.storeRefused.code) {
        return envelope;
    }
    return {
        ...envelope,
        notices: [
            ...envelope.notices,
            {
                level: 'warning',
                message:
                    'The call may still have run. Check its effect with a read-only tool before you call it again.',
            },
        ],
    };
}

/** The envelope of a coded error from the local Admin API helper. */
function envelopeOf(result: ErrorResult): CommandEnvelope {
    const definition = localAdminApiErrorList.find(error => error.code === result.code) as
        | CommandErrorDefinition
        | undefined;
    if (!definition) {
        return errorEnvelope(adminToolsErrors.storeRefused, { message: result.code });
    }
    return errorEnvelope(definition, result.details);
}

/** An MCP tool result for an error envelope, in the shape the CLI's own tools use. */
export function toolResult(envelope: CommandEnvelope): object {
    return {
        content: [{ type: 'text', text: JSON.stringify(envelope) }],
        structuredContent: envelope,
        isError: envelope.status === 'error' || envelope.status === 'failed',
    };
}

function toAdminTool(tool: any): AdminTool {
    const annotations = (tool.annotations ?? {}) as Record<string, unknown>;
    const keywords = tool._meta?.[STORE_TOOL_KEYWORDS_META_KEY];
    return {
        name: `${ADMIN_TOOL_PREFIX}${String(tool.name)}`,
        storeName: String(tool.name),
        description: String(tool.description ?? ''),
        title: typeof tool.title === 'string' ? tool.title : undefined,
        behavior: behaviorOf(annotations),
        keywords: Array.isArray(keywords) ? keywords.filter((k): k is string => typeof k === 'string') : [],
        inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        annotations,
    };
}

/**
 * The behavior of a Store MCP tool, from its annotations. MCP treats a tool without
 * `destructiveHint` as destructive, so only an explicit `false` makes it `mutating`.
 */
export function behaviorOf(annotations: Record<string, unknown>): AdminTool['behavior'] {
    if (annotations.readOnlyHint === true) {
        return 'readonly';
    }
    return annotations.destructiveHint === false ? 'mutating' : 'destructive';
}

/**
 * Posts one JSON-RPC message to the Store MCP's admin endpoint through the local Admin API helper,
 * which sends the run's secret. The endpoint is stateless, so no `initialize` comes first.
 */
export const sendToStore: SendToStore = async (
    target,
    message,
    headers,
    signal,
    timeoutMs = REQUEST_TIMEOUT_MS,
) => {
    const response = await sendToLocalAdminTarget(target, 'mcp-admin', message, {
        headers: { ...headers, 'mcp-protocol-version': STORE_PROTOCOL_VERSION },
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (isErrorResult(response)) {
        return response;
    }
    const text = await response.text();
    return {
        status: response.status,
        body: parseStoreBody(text, response.headers.get('content-type') ?? ''),
    };
};

/** Reads a JSON or server-sent-events body, which holds one JSON-RPC response. */
export function parseStoreBody(text: string, contentType: string): any {
    if (!text) {
        return undefined;
    }
    try {
        if (contentType.includes('text/event-stream')) {
            const data = text
                .split('\n')
                .filter(line => line.startsWith('data:'))
                .map(line => line.slice('data:'.length).trim())
                .filter(Boolean);
            // Progress and log notifications may come first. The response is the frame with an id.
            const frames = data.map(frame => JSON.parse(frame));
            return frames.find(frame => frame && 'id' in frame) ?? frames[frames.length - 1];
        }
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/**
 * Adds a note to an `incomplete` result of a Store MCP tool. The Store MCP names its own tool in
 * the result, which the Developer MCP lists as `admin_*`, behind an executor in discovery mode.
 * The result itself is passed through unchanged.
 */
export function withDeveloperMcpCall(result: any, toolName: string, executor: string | undefined): object {
    const consent = result?.structuredContent?.needs?.find((need: any) => need?.kind === 'consent');
    if (result?.structuredContent?.status !== 'incomplete' || !consent) {
        return result;
    }
    const field = JSON.stringify(String(consent.consent ?? 'confirm'));
    const call = executor
        ? `call ${executor} with "tool": "${toolName}" and "input": the same input plus ${field}: "<digest>"`
        : `call ${toolName} again with the same arguments plus ${field}: "<digest>"`;
    const note = `In the Developer MCP, to give this consent, ${call}, with the digest from "needs".`;
    return {
        ...result,
        content: [...(Array.isArray(result.content) ? result.content : []), { type: 'text', text: note }],
    };
}
