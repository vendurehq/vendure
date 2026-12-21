import { defineError } from '@vendure/common/lib/command';

export const storeCheckErrors = {
    notAuthorized: defineError<Record<string, never>>({
        code: 'store.check.not-authorized',
        exit: 1,
        message: () =>
            'The Store MCP did not accept the credential of the vendure dev run. Only the McpPlugin ' +
            'accepts it, with its local trust on. Most often the Vendure config passes ' +
            '`localTrust: false` to `McpPlugin.init()`. When the McpPlugin turns local trust off, it ' +
            'logs why at startup.',
        fix: () => [
            {
                path: ['devserver', 'logs'],
                input: { minSeverity: 'warn' },
                description: 'Read the startup warning that says why local trust is off',
            },
        ],
    }),
    notSupported: defineError<Record<string, never>>({
        code: 'store.check.not-supported',
        exit: 1,
        message: () =>
            'The Store MCP of the dev server has no check_store tool. It runs a version of ' +
            '@vendure/mcp-plugin without the store check.',
    }),
    queryFailed: defineError<{ message: string }>({
        code: 'store.check.query-failed',
        exit: 1,
        message: ({ message }) => `The check_store call failed: ${message}`,
        fix: () => [
            {
                path: ['devserver', 'logs'],
                input: {},
                description: 'Read the server logs',
            },
        ],
    }),
};
