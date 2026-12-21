import { CommandContext, fail, failed, isErrorResult } from '@vendure/common/lib/command';

import { parseStoreBody, STORE_PROTOCOL_VERSION } from '../../../command-host/mcp/admin-proxy.js';
import { sendLocalAdminRequest } from '../../../shared/local-admin-api.js';
import { projectResolutionFailure, resolveDevServerStateProject } from '../../devserver/devserver.js';

import { storeCheckErrors } from './store-check.errors.js';
import { StoreCheckOutput } from './store-check.schema.js';

/** The Store MCP tool that runs the store check, and maps its fixes to admin tool calls. */
export const CHECK_STORE_TOOL = 'check_store';

/**
 * Calls the `check_store` tool of the Store MCP that the `vendure dev` run serving the project
 * serves, as the superadmin, so every store is checked. The tool gives each fix as the admin tool
 * call that makes it, as the Developer MCP names it. A report that is not ready is a `failed`
 * result: the report is still the output, and the exit code is not zero.
 */
export async function run(_input: Record<string, never>, ctx: CommandContext) {
    let projectDir: string;
    try {
        projectDir = resolveDevServerStateProject(ctx);
    } catch (e) {
        return projectResolutionFailure(e);
    }
    const response = await sendLocalAdminRequest(
        projectDir,
        'mcp-admin',
        {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: CHECK_STORE_TOOL, arguments: {} },
        },
        { signal: ctx.signal, headers: { 'mcp-protocol-version': STORE_PROTOCOL_VERSION } },
    );
    if (isErrorResult(response)) {
        return response;
    }
    // Only the McpPlugin's local trust accepts the per-run secret.
    if (response.status === 401 || response.status === 403) {
        return fail(storeCheckErrors.notAuthorized, {});
    }
    const body = parseStoreBody(await response.text(), response.headers.get('content-type') ?? '');
    if (body?.error) {
        return fail(storeCheckErrors.queryFailed, {
            message: String(body.error.message ?? 'JSON-RPC error'),
        });
    }
    if (response.status < 200 || response.status >= 300) {
        return fail(storeCheckErrors.queryFailed, { message: `HTTP ${response.status}` });
    }
    const result = body?.result as
        | { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: unknown }
        | undefined;
    // The MCP SDK gives a refused or failed tool call no error code, only a text, so every one
    // of them is reported with that text
    if (result?.isError) {
        const message = result.content?.[0]?.text ?? 'The tool call failed.';
        return fail(storeCheckErrors.notSupported, { message });
    }
    const report = result?.structuredContent as StoreCheckOutput | undefined;
    if (!report || !Array.isArray(report.findings)) {
        return fail(storeCheckErrors.queryFailed, { message: 'The response has no report.' });
    }
    return report.ready ? report : failed(report);
}
