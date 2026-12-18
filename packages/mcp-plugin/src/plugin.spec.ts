import { preloadSchemas } from '@modelcontextprotocol/server';
import { LOCAL_TRUST_SECRET_ENV_VAR, localTrustStatePath } from '@vendure/common/lib/local-trust';
import { ConfigService, getConfigurationFunction, I18nService, Logger, ProcessContext } from '@vendure/core';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MCP_SETTINGS_NAMESPACE, MCP_TOOL_TOGGLES_FIELD_NAME, mcpServerPermission } from './constants';
import { ResolvedMcpPluginOptions } from './internal-types';
import { LOCAL_TRUST_OFF } from './local-trust/local-trust-activation';
import { LocalTrustService } from './local-trust/local-trust.service';
import { McpPlugin } from './plugin';
import { resolveMcpPluginOptions } from './resolve-options';
import { mcpOauthRetentionTask } from './tasks/mcp-oauth-retention.task';
import { McpPluginOptions } from './types';

// Only `preloadSchemas` is stubbed; everything else in the SDK stays real, because the plugin
// module graph loads the transport controller from the same package.
vi.mock('@modelcontextprotocol/server', async importOriginal => ({
    ...(await importOriginal<typeof import('@modelcontextprotocol/server')>()),
    preloadSchemas: vi.fn(),
}));

/** Runs the plugin's real `configuration` hook against a minimal config and returns it. */
async function runConfiguration() {
    const config = {
        apiOptions: { port: 3000 },
        authOptions: { customPermissions: [] },
        settingsStoreFields: {},
        schedulerOptions: { tasks: [] },
    } as any;
    await getConfigurationFunction(McpPlugin)?.(config);
    return config;
}

/** Resolves a ScheduledTask's (function-form) schedule to "H:M" without cron-time-generator. */
function resolveDayTime(task: any): string {
    const schedule = task.options.schedule as (cron: {
        everyDayAt: (h: number, m: number) => string;
    }) => string;
    return schedule({ everyDayAt: (h, m) => `${h}:${m}` });
}

describe('McpPlugin production config guard', () => {
    let savedOptions: ResolvedMcpPluginOptions;
    let savedNodeEnv: string | undefined;

    beforeEach(() => {
        savedOptions = McpPlugin.options;
        savedNodeEnv = process.env.NODE_ENV;
    });

    afterEach(() => {
        McpPlugin.options = savedOptions;
        process.env.NODE_ENV = savedNodeEnv;
    });

    function createPlugin(isServer: boolean): McpPlugin {
        const processContext = { isServer } as ProcessContext;
        return new McpPlugin(processContext, {} as I18nService, {} as ConfigService, {} as LocalTrustService);
    }

    function setOauth(oauth: McpPluginOptions['oauth']): void {
        McpPlugin.options = resolveMcpPluginOptions({ toolExposure: 'direct', oauth });
    }

    it('throws in production when the issuer is a localhost URL', () => {
        process.env.NODE_ENV = 'production';
        setOauth({ tokenSecret: 'x', issuer: 'http://localhost:3500' });
        const plugin = createPlugin(true);
        expect(() => plugin.onApplicationBootstrap()).toThrow();
    });

    it('does not throw in production when issuer and storefrontConsentUrl are public URLs', () => {
        process.env.NODE_ENV = 'production';
        setOauth({
            tokenSecret: 'x',
            issuer: 'https://shop.example.com',
            storefrontConsentUrl: 'https://shop.example.com/mcp/authorize',
        });
        const plugin = createPlugin(true);
        expect(() => plugin.onApplicationBootstrap()).not.toThrow();
    });

    // A deployment that only uses the admin toolset must be able to start in production
    // without ever configuring a storefront consent page.
    it('does not throw in production when the issuer is public and storefrontConsentUrl is unset', () => {
        process.env.NODE_ENV = 'production';
        setOauth({ tokenSecret: 'x', issuer: 'https://shop.example.com' });
        const plugin = createPlugin(true);
        expect(() => plugin.onApplicationBootstrap()).not.toThrow();
    });

    it('throws in production when the storefrontConsentUrl is a public but plain-HTTP URL', () => {
        process.env.NODE_ENV = 'production';
        setOauth({
            tokenSecret: 'x',
            issuer: 'https://shop.example.com',
            storefrontConsentUrl: 'http://shop.example.com/mcp/authorize',
        });
        const plugin = createPlugin(true);
        expect(() => plugin.onApplicationBootstrap()).toThrow();
    });

    // Every OAuth and MCP URL is built from the issuer, and the `.well-known` documents are
    // served at the server root, so an issuer with a path yields URLs nothing serves. Refused
    // in development too, because that is where such a misconfiguration is discovered cheaply.
    it('throws when the issuer is more than a scheme, host and port', () => {
        process.env.NODE_ENV = 'development';
        setOauth({ tokenSecret: 'x', issuer: 'https://example.com/vendure' });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(
            /oauth\.issuer must be a URL with a scheme and no path/,
        );

        setOauth({ tokenSecret: 'x', issuer: 'https://example.com?tenant=1' });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(
            /oauth\.issuer must be a URL with a scheme and no path/,
        );

        setOauth({ tokenSecret: 'x', issuer: 'https://example.com#frag' });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(
            /oauth\.issuer must be a URL with a scheme and no path/,
        );
    });

    // Left to run, a schemeless issuer boots fine and then turns the first unauthenticated
    // request's 401 into a 500, because building the challenge URL from it throws.
    it('throws when the issuer is not a URL at all', () => {
        process.env.NODE_ENV = 'development';
        setOauth({ tokenSecret: 'x', issuer: 'example.com' });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(
            /oauth\.issuer must be a URL with a scheme and no path/,
        );
    });

    it('accepts an issuer that is a bare origin, with or without a trailing slash', () => {
        process.env.NODE_ENV = 'development';
        setOauth({ tokenSecret: 'x', issuer: 'https://example.com' });
        expect(() => createPlugin(true).onApplicationBootstrap()).not.toThrow();

        setOauth({ tokenSecret: 'x', issuer: 'https://example.com/' });
        expect(() => createPlugin(true).onApplicationBootstrap()).not.toThrow();
    });

    // `new URL(path, issuer)` silently ignores the issuer when the path is a full URL or a
    // "//host/path" form, sending the consent page's requests to the wrong host. Refused in
    // development too, so the misconfiguration is discovered cheaply.
    it('throws when adminConsentPath is not a server-relative path', () => {
        process.env.NODE_ENV = 'development';
        setOauth({
            tokenSecret: 'x',
            issuer: 'https://example.com',
            adminConsentPath: 'https://dashboard.example.com/mcp/authorize',
        });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(/adminConsentPath/);

        setOauth({
            tokenSecret: 'x',
            issuer: 'https://example.com',
            adminConsentPath: '//dashboard.example.com/mcp/authorize',
        });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(/adminConsentPath/);

        setOauth({
            tokenSecret: 'x',
            issuer: 'https://example.com',
            adminConsentPath: '/\\evil.com/x',
        });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(/adminConsentPath/);

        setOauth({
            tokenSecret: 'x',
            issuer: 'https://example.com',
            adminConsentPath: '/\\/evil.com/x',
        });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(/adminConsentPath/);

        setOauth({
            tokenSecret: 'x',
            issuer: 'https://example.com',
            adminConsentPath: '/custom/consent/page',
        });
        expect(() => createPlugin(true).onApplicationBootstrap()).not.toThrow();

        setOauth({
            tokenSecret: 'x',
            issuer: 'https://example.com',
            adminConsentPath: '/custom/consent/page?theme=dark',
        });
        expect(() => createPlugin(true).onApplicationBootstrap()).not.toThrow();
    });

    // A consent URL without a scheme is read as a relative path by whatever client follows it,
    // so it is refused everywhere, not only in production.
    it('throws outside production when storefrontConsentUrl has no scheme', () => {
        process.env.NODE_ENV = 'development';
        setOauth({
            tokenSecret: 'x',
            issuer: 'https://example.com',
            storefrontConsentUrl: 'shop.example.com/mcp/authorize',
        });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(
            /storefrontConsentUrl must be a full URL/,
        );

        setOauth({
            tokenSecret: 'x',
            issuer: 'https://example.com',
            storefrontConsentUrl: 'https://shop.example.com/mcp/authorize',
        });
        expect(() => createPlugin(true).onApplicationBootstrap()).not.toThrow();
    });

    it('throws when oauth is configured without a tokenSecret', () => {
        process.env.NODE_ENV = 'development';
        setOauth({ issuer: 'https://example.com' } as any);
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(/tokenSecret/);
    });

    it('does not throw when not running on the server process', () => {
        process.env.NODE_ENV = 'production';
        setOauth({ tokenSecret: 'x', issuer: 'http://localhost:3500' });
        const plugin = createPlugin(false);
        expect(() => plugin.onApplicationBootstrap()).not.toThrow();
    });

    it('does not throw when oauth is not configured', () => {
        process.env.NODE_ENV = 'production';
        setOauth(undefined);
        const plugin = createPlugin(true);
        expect(() => plugin.onApplicationBootstrap()).not.toThrow();
    });

    it('throws in production when the issuer is public but plain HTTP', () => {
        process.env.NODE_ENV = 'production';
        setOauth({ tokenSecret: 'x', issuer: 'http://example.com' });
        expect(() => createPlugin(true).onApplicationBootstrap()).toThrow(
            /oauth\.issuer must be a public https URL/,
        );
    });

    it('does not throw outside production when the issuer is plain HTTP', () => {
        process.env.NODE_ENV = 'development';
        setOauth({ tokenSecret: 'x', issuer: 'http://example.com' });
        expect(() => createPlugin(true).onApplicationBootstrap()).not.toThrow();
    });

    it('warns instead of throwing when NODE_ENV is unset and the issuer is a loopback URL', () => {
        delete process.env.NODE_ENV;
        setOauth({ tokenSecret: 'x', issuer: 'http://localhost:3500' });
        const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        try {
            expect(() => createPlugin(true).onApplicationBootstrap()).not.toThrow();
            expect(warnSpy).toHaveBeenCalledOnce();
            expect(warnSpy.mock.calls[0][0]).toMatch(
                /Unsafe for production: oauth\.issuer must be a public https URL/,
            );
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('warns when NODE_ENV is unset and allowLoopbackCimdDocuments is enabled', () => {
        delete process.env.NODE_ENV;
        setOauth({
            tokenSecret: 'x',
            issuer: 'https://example.com',
            allowLoopbackCimdDocuments: true,
        });
        const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        try {
            expect(() => createPlugin(true).onApplicationBootstrap()).not.toThrow();
            expect(warnSpy).toHaveBeenCalledOnce();
            expect(warnSpy.mock.calls[0][0]).toMatch(
                /Unsafe for production: oauth\.allowLoopbackCimdDocuments must be false in production/,
            );
        } finally {
            warnSpy.mockRestore();
        }
    });

    // The e2e suites run under NODE_ENV=test with loopback issuers, so this tier stays silent.
    it('warns nothing under NODE_ENV=test', () => {
        process.env.NODE_ENV = 'test';
        setOauth({
            tokenSecret: 'x',
            issuer: 'http://localhost:3500',
            allowLoopbackCimdDocuments: true,
        });
        const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        try {
            expect(() => createPlugin(true).onApplicationBootstrap()).not.toThrow();
            expect(warnSpy).not.toHaveBeenCalled();
        } finally {
            warnSpy.mockRestore();
        }
    });
});

describe('McpPlugin SDK schema preload', () => {
    let savedOptions: ResolvedMcpPluginOptions;

    beforeEach(() => {
        savedOptions = McpPlugin.options;
    });
    afterEach(() => {
        McpPlugin.options = savedOptions;
    });

    it('builds the MCP SDK wire schemas at bootstrap instead of on the first request', () => {
        McpPlugin.init({});
        vi.mocked(preloadSchemas).mockClear();
        new McpPlugin({ isServer: true } as ProcessContext, {} as I18nService).onApplicationBootstrap();
        expect(preloadSchemas).toHaveBeenCalledOnce();
    });
});

describe('McpPlugin logging options + retention task', () => {
    let savedOptions: ResolvedMcpPluginOptions;

    beforeEach(() => {
        savedOptions = McpPlugin.options;
    });
    afterEach(() => {
        McpPlugin.options = savedOptions;
    });

    it("applies logging defaults (ttlDays 30, capture 'metadata', 02:30 retention) when omitted", async () => {
        McpPlugin.init({});
        expect(McpPlugin.options.logging?.ttlDays).toBe(30);
        expect(McpPlugin.options.logging?.capture).toBe('metadata');
        const config = await runConfiguration();
        const task = config.schedulerOptions.tasks.find((t: any) => t.id === 'mcp-tool-call-log-retention');
        expect(task).toBeDefined();
        expect(resolveDayTime(task)).toBe('2:30');
    });

    it('registers the retention task with the configured schedule (configured wins over default)', async () => {
        McpPlugin.init({ logging: { retentionSchedule: cron => cron.everyDayAt(4, 15) } });
        const config = await runConfiguration();
        const task = config.schedulerOptions.tasks.find((t: any) => t.id === 'mcp-tool-call-log-retention');
        expect(resolveDayTime(task)).toBe('4:15');
    });

    it('accepts a plain cron-string schedule, like core does', async () => {
        McpPlugin.init({ logging: { retentionSchedule: '0 3 * * *' } });
        const config = await runConfiguration();
        const task = config.schedulerOptions.tasks.find((t: any) => t.id === 'mcp-tool-call-log-retention');
        expect(task.options.schedule).toBe('0 3 * * *');
    });

    it("warns at bootstrap when capture is 'full' without a redact function", () => {
        McpPlugin.init({ logging: { capture: 'full' } });
        const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        new McpPlugin({ isServer: true } as ProcessContext, {} as I18nService).onApplicationBootstrap();
        expect(warnSpy).toHaveBeenCalledOnce();
        warnSpy.mockRestore();
    });

    it("does not warn when capture is 'full' with a redact function", () => {
        McpPlugin.init({ logging: { capture: 'full', redact: ({ input, output }) => ({ input, output }) } });
        const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        new McpPlugin({ isServer: true } as ProcessContext, {} as I18nService).onApplicationBootstrap();
        expect(warnSpy).not.toHaveBeenCalled();
        warnSpy.mockRestore();
    });

    it('does not warn under the default metadata capture', () => {
        McpPlugin.init({});
        const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        new McpPlugin({ isServer: true } as ProcessContext, {} as I18nService).onApplicationBootstrap();
        expect(warnSpy).not.toHaveBeenCalled();
        warnSpy.mockRestore();
    });

    it('warns in production when no dnsRebinding allowlist is configured', () => {
        McpPlugin.init({});
        const previousNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        try {
            new McpPlugin({ isServer: true } as ProcessContext, {} as I18nService).onApplicationBootstrap();
            expect(warnSpy).toHaveBeenCalledOnce();
            expect(warnSpy.mock.calls[0][0]).toMatch(/dnsRebinding is not set/);
        } finally {
            warnSpy.mockRestore();
            process.env.NODE_ENV = previousNodeEnv;
        }
    });

    it('does not warn in production when an allowlist is configured', () => {
        McpPlugin.init({ dnsRebinding: { allowedHosts: ['shop.example.com'] } });
        const previousNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        try {
            new McpPlugin({ isServer: true } as ProcessContext, {} as I18nService).onApplicationBootstrap();
            expect(warnSpy).not.toHaveBeenCalled();
        } finally {
            warnSpy.mockRestore();
            process.env.NODE_ENV = previousNodeEnv;
        }
    });
});

describe('McpPlugin default issuer', () => {
    let savedOptions: ResolvedMcpPluginOptions;

    beforeEach(() => {
        savedOptions = McpPlugin.options;
    });
    afterEach(() => {
        McpPlugin.options = savedOptions;
    });

    // A server on port 0 (as in the e2e tests) learns its real port only after it listens.
    it('reads the port of the config when the issuer is needed', async () => {
        McpPlugin.init({ oauth: { tokenSecret: 'x' } });
        const config = await runConfiguration();
        config.apiOptions.port = 41234;

        expect(McpPlugin.options.oauth?.issuer).toBe('http://localhost:41234');
    });

    it('follows the config of the latest boot', async () => {
        McpPlugin.init({ oauth: { tokenSecret: 'x' } });
        await runConfiguration();
        const config = await runConfiguration();
        config.apiOptions.port = 41235;

        expect(McpPlugin.options.oauth?.issuer).toBe('http://localhost:41235');
    });

    it('keeps an issuer that the options set', async () => {
        McpPlugin.init({ oauth: { tokenSecret: 'x', issuer: 'https://shop.example.com' } });
        await runConfiguration();

        expect(McpPlugin.options.oauth?.issuer).toBe('https://shop.example.com');
    });
});

describe('McpPlugin OAuth retention task', () => {
    let savedOptions: ResolvedMcpPluginOptions;
    let savedSchedule: (typeof mcpOauthRetentionTask)['options']['schedule'];

    beforeEach(() => {
        savedOptions = McpPlugin.options;
        // `configure()` mutates the shared task instance, so a schedule set by one case would
        // otherwise leak into the next.
        savedSchedule = mcpOauthRetentionTask.options.schedule;
    });
    afterEach(() => {
        McpPlugin.options = savedOptions;
        mcpOauthRetentionTask.configure({ schedule: savedSchedule });
    });

    const oauthTask = (config: any) =>
        config.schedulerOptions.tasks.find((t: any) => t.id === 'mcp-oauth-retention');

    // 03:30 rather than 02:30, so the two sweeps do not run at the same time on every Vendure instance.
    it('registers the OAuth retention task at 03:30 when no schedule is given', async () => {
        McpPlugin.init({});
        const config = await runConfiguration();
        expect(oauthTask(config)).toBeDefined();
        expect(resolveDayTime(oauthTask(config))).toBe('3:30');
    });

    it('registers the OAuth retention task with the configured schedule', async () => {
        McpPlugin.init({
            oauth: { tokenSecret: 'x', retentionSchedule: cron => cron.everyDayAt(5, 45) },
        });
        const config = await runConfiguration();
        expect(resolveDayTime(oauthTask(config))).toBe('5:45');
    });

    // The task owns the 03:30 default, so merging the OAuth defaults must not supply one.
    it('falls back to 03:30 when oauth is configured without a schedule', async () => {
        McpPlugin.init({ oauth: { tokenSecret: 'x' } });
        expect(McpPlugin.options.oauth?.retentionSchedule).toBeUndefined();
        expect(resolveDayTime(oauthTask(await runConfiguration()))).toBe('3:30');
    });

    // The sweep exists to bound tables that fill up whether or not OAuth was configured.
    it('registers the task even when oauth is not configured', async () => {
        McpPlugin.init({});
        expect(McpPlugin.options.oauth).toBeUndefined();
        expect(oauthTask(await runConfiguration())).toBeDefined();
    });
});

describe.skipIf(process.getuid === undefined)('McpPlugin local trust activation', () => {
    const secret = 'dGhpcy1pcy1hLXRlc3Qtc2VjcmV0LW9mLTMyLWJ5dGVz';
    let savedOptions: ResolvedMcpPluginOptions;
    let projectDir: string;

    beforeEach(() => {
        savedOptions = McpPlugin.options;
        McpPlugin.localTrustState.processRead = LOCAL_TRUST_OFF;
        McpPlugin.localTrustState.activation = LOCAL_TRUST_OFF;
        projectDir = mkdtempSync(path.join(tmpdir(), 'mcp-plugin-spec-'));
        const file = localTrustStatePath(projectDir);
        mkdirSync(path.dirname(file));
        writeFileSync(file, JSON.stringify({ secret }));
        chmodSync(file, 0o600);
        vi.spyOn(process, 'cwd').mockReturnValue(projectDir);
    });

    afterEach(() => {
        McpPlugin.options = savedOptions;
        McpPlugin.localTrustState.processRead = LOCAL_TRUST_OFF;
        McpPlugin.localTrustState.activation = LOCAL_TRUST_OFF;
        delete process.env[LOCAL_TRUST_SECRET_ENV_VAR];
        vi.restoreAllMocks();
        rmSync(projectDir, { recursive: true, force: true });
    });

    async function configure(options: McpPluginOptions, tokenMethod?: unknown) {
        McpPlugin.options = resolveMcpPluginOptions(options);
        const config = {
            apiOptions: { port: 3000 },
            authOptions: { customPermissions: [], tokenMethod },
            settingsStoreFields: {},
            schedulerOptions: { tasks: [] },
        } as any;
        await getConfigurationFunction(McpPlugin)?.(config);
        return config;
    }

    it("adds 'bearer' to the token method when local trust turns on", async () => {
        process.env[LOCAL_TRUST_SECRET_ENV_VAR] = secret;
        const config = await configure({}, 'cookie');
        expect(McpPlugin.localTrustState.activation.enabled).toBe(true);
        expect(config.authOptions.tokenMethod).toEqual(['cookie', 'bearer']);
    });

    it('leaves a token method that already includes bearer as it is', async () => {
        process.env[LOCAL_TRUST_SECRET_ENV_VAR] = secret;
        const config = await configure({}, ['bearer', 'api-key']);
        expect(config.authOptions.tokenMethod).toEqual(['bearer', 'api-key']);
    });

    it('changes nothing when local trust stays off', async () => {
        const config = await configure({}, 'cookie');
        expect(McpPlugin.localTrustState.activation.enabled).toBe(false);
        expect(config.authOptions.tokenMethod).toBe('cookie');
    });

    // runMigrations() and then bootstrap() both run the configuration hooks, and the first run
    // deletes the secret from the environment.
    it('keeps what the first run read for later runs in the same process', async () => {
        process.env[LOCAL_TRUST_SECRET_ENV_VAR] = secret;
        await configure({});
        expect(process.env[LOCAL_TRUST_SECRET_ENV_VAR]).toBeUndefined();
        const config = await configure({}, 'cookie');
        expect(McpPlugin.localTrustState.activation.enabled).toBe(true);
        expect(config.authOptions.tokenMethod).toEqual(['cookie', 'bearer']);
    });

    it('turns local trust off for a later run configured with localTrust: false', async () => {
        process.env[LOCAL_TRUST_SECRET_ENV_VAR] = secret;
        await configure({});
        await configure({ localTrust: false });
        expect(McpPlugin.localTrustState.activation.enabled).toBe(false);
    });
});

describe('McpPlugin permission scopes and settings store registration', () => {
    it('restricts McpServer CRUD permissions to global and store scopes (never seller)', () => {
        const metadata = mcpServerPermission.getMetadata();
        expect(metadata).toHaveLength(4);
        for (const entry of metadata) {
            expect(entry.scopes).toEqual(['global', 'store']);
            expect(entry.scopes).not.toContain('seller');
        }
    });

    it('registers mcp.tool-toggles as readonly so Store admins cannot overwrite global toggles via settings store API', async () => {
        McpPlugin.init({});
        const config = await runConfiguration();
        const fields = config.settingsStoreFields[MCP_SETTINGS_NAMESPACE];
        const toggleField = fields.find((f: any) => f.name === MCP_TOOL_TOGGLES_FIELD_NAME);
        expect(toggleField).toBeDefined();
        expect(toggleField.readonly).toBe(true);
    });
});
