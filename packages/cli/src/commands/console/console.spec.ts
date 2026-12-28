import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { type Mock, afterEach, describe, expect, it, vi } from 'vitest';

import { ConsoleReporter } from './console-reporter.js';
import { render as renderStatus, statusOutput } from './console-status.run.js';
import {
    ACCOUNT_ID,
    NOW,
    OTHER_LINK_ID,
    OTHER_PROJECT_ID,
    PROJECT_ID,
    STORED_ACCESS_TOKEN,
    WORKOS_AUTHENTICATE_URL,
    accessToken,
    createCliConfigDir,
    fakeConsole,
    manifest,
    projectList,
    runConsoleForTest,
    storeLogin,
    withSingleAccount,
} from './console.fixtures.js';
import {
    ConsoleCommandDependencies,
    ConsoleCommandOptions,
    readConsoleStatus,
    resolveConsoleEndpoints,
} from './console.js';
import { PROJECT_LINK_KEEP_MANIFEST } from './project-link-gitignore.js';
import {
    ProjectLinkManifest,
    getProjectLinkManifestPath,
    resolveConsoleProjectRoot,
} from './project-link-manifest.js';

/** Runs a `vendure console` action through the engine, for its exit code. */
async function runExitCode(
    action: 'link' | 'unlink',
    options: ConsoleCommandOptions,
    dependencies: Partial<ConsoleCommandDependencies>,
): Promise<number> {
    return (await runConsoleForTest(action, options, dependencies)).exitCode;
}

const UUID_V7_LINK_ID = '33333333-3333-7333-8333-333333333333';
const INSTALLATION_ID = '77777777-7777-4777-8777-777777777777';
const LOCAL_CONSOLE = {
    appOrigin: 'http://localhost:3000',
    apiOrigin: 'http://localhost:3001',
};
const STAGING_CONSOLE = {
    appOrigin: 'https://staging.console.vendure.io',
    apiOrigin: 'https://staging.api.vendure.io',
};

const localManifest: ProjectLinkManifest = {
    ...manifest,
    schemaVersion: 1,
    console: LOCAL_CONSOLE,
};

const stagingManifest: ProjectLinkManifest = {
    ...manifest,
    schemaVersion: 1,
    console: STAGING_CONSOLE,
};

const temporaryDirectories: string[] = [];

afterEach(() => {
    vi.restoreAllMocks();
    for (const directory of temporaryDirectories.splice(0)) {
        fs.removeSync(directory);
    }
});

describe('console command', () => {
    it.each([
        ['VENDURE_CONSOLE_LINK_URL', 'VENDURE_CONSOLE_APP_URL', 'https://console.example.com'],
        ['VENDURE_CONSOLE_LINK_API_URL', 'VENDURE_CONSOLE_API_URL', ''],
    ])('refuses the removed %s variable and names %s', async (removed, replacement, value) => {
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const test = testDependencies(vendureProject(), fetchMock, {
            env: { [removed]: value },
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(test.messages.join('\n')).toContain(`${removed} is no longer supported`);
        expect(test.messages.join('\n')).toContain(`Use ${replacement} instead`);
    });

    it('resolves the default working directory when the command runs', async () => {
        const root = vendureProject();
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch);
        delete test.dependencies.cwd;
        vi.spyOn(process, 'cwd').mockReturnValue(root);

        expect(await statusOf(test)).toBe(0);
        expect(test.messages.join('\n')).toContain('Project: Not linked');
    });

    it('validates endpoint overrides', () => {
        expect(resolveConsoleEndpoints({})).toEqual({
            consoleUrl: 'https://console.vendure.io',
            apiUrl: 'https://api.vendure.io',
        });
        expect(
            resolveConsoleEndpoints({
                VENDURE_CONSOLE_APP_URL: '',
                VENDURE_CONSOLE_API_URL: '   ',
            }),
        ).toEqual({
            consoleUrl: 'https://console.vendure.io',
            apiUrl: 'https://api.vendure.io',
        });
        expect(() =>
            resolveConsoleEndpoints({
                VENDURE_CONSOLE_APP_URL: 'http://localhost:3000/path',
                VENDURE_CONSOLE_API_URL: 'http://localhost:3001',
            }),
        ).toThrow('without a path');
        expect(() =>
            resolveConsoleEndpoints({
                VENDURE_CONSOLE_APP_URL: 'http://console.example.com',
                VENDURE_CONSOLE_API_URL: 'https://api.example.com',
            }),
        ).toThrow('must use HTTPS unless it is a loopback URL');
        expect(() =>
            resolveConsoleEndpoints({
                VENDURE_CONSOLE_APP_URL: 'https://console.example.com',
                VENDURE_CONSOLE_API_URL: 'https://api.example.com',
            }),
        ).toThrow('not trusted');
        expect(() =>
            resolveConsoleEndpoints({
                VENDURE_CONSOLE_APP_URL: 'https://staging.console.vendure.io',
                VENDURE_CONSOLE_API_URL: 'https://api.example.com',
            }),
        ).toThrow('not trusted');
        expect(() =>
            resolveConsoleEndpoints({
                VENDURE_CONSOLE_APP_URL: 'https://console.vendure.io',
                VENDURE_CONSOLE_API_URL: 'https://staging.api.vendure.io',
            }),
        ).toThrow('Official Console app and API origins must be used as a matching pair');
    });

    it.each(['https://staging.api.vendure.io', ' https://staging.api.vendure.io/ '])(
        'uses the Console app that belongs to an official API set on its own (%j)',
        VENDURE_CONSOLE_API_URL => {
            const staging = {
                consoleUrl: 'https://staging.console.vendure.io',
                apiUrl: 'https://staging.api.vendure.io',
            };
            expect(resolveConsoleEndpoints({ VENDURE_CONSOLE_API_URL })).toEqual(staging);
            expect(resolveConsoleEndpoints({ VENDURE_CONSOLE_API_URL }, STAGING_CONSOLE)).toEqual(staging);
        },
    );

    it('refuses an official API set on its own that conflicts with the manifest', () => {
        expect(() =>
            resolveConsoleEndpoints({ VENDURE_CONSOLE_API_URL: 'https://api.vendure.io' }, STAGING_CONSOLE),
        ).toThrow('conflicts with the Project Link Manifest');
    });

    it('uses the production Console for the production API set on its own', () => {
        expect(resolveConsoleEndpoints({ VENDURE_CONSOLE_API_URL: 'https://api.vendure.io' })).toEqual({
            consoleUrl: 'https://console.vendure.io',
            apiUrl: 'https://api.vendure.io',
        });
    });

    it.each([
        [
            { VENDURE_CONSOLE_API_URL: 'https://api.vendure.io/v1' },
            'VENDURE_CONSOLE_API_URL must contain only',
        ],
        [{ VENDURE_CONSOLE_API_URL: 'https://evil.example' }, 'VENDURE_CONSOLE_API_URL is not trusted'],
        [
            { VENDURE_CONSOLE_API_URL: 'https://api.vendure.io:8443' },
            'VENDURE_CONSOLE_API_URL is not trusted',
        ],
        [{ VENDURE_CONSOLE_APP_URL: 'https://evil.example' }, 'VENDURE_CONSOLE_APP_URL is not trusted'],
    ])('says what is wrong with a single variable before it asks for the other one (%j)', (env, message) => {
        expect(() => resolveConsoleEndpoints(env)).toThrow(message);
    });

    it('names only the variables that are set when they conflict with the manifest', () => {
        const api = { VENDURE_CONSOLE_API_URL: 'https://api.vendure.io' };
        expect(() => resolveConsoleEndpoints(api, STAGING_CONSOLE)).toThrow(
            'Unset VENDURE_CONSOLE_API_URL to use the linked Console.',
        );
        expect(() =>
            resolveConsoleEndpoints(
                { ...api, VENDURE_CONSOLE_APP_URL: 'https://console.vendure.io' },
                STAGING_CONSOLE,
            ),
        ).toThrow('Unset VENDURE_CONSOLE_APP_URL and VENDURE_CONSOLE_API_URL to use the linked Console.');
    });

    it('names the missing variable when the other one does not say which Console to use', () => {
        expect(() => resolveConsoleEndpoints({ VENDURE_CONSOLE_API_URL: 'http://localhost:3001' })).toThrow(
            'VENDURE_CONSOLE_APP_URL is not set',
        );
        expect(() =>
            resolveConsoleEndpoints({ VENDURE_CONSOLE_APP_URL: 'https://staging.console.vendure.io' }),
        ).toThrow('VENDURE_CONSOLE_API_URL is not set');
    });

    it('uses a manifest Console when no variables are set and accepts matching variables', () => {
        expect(resolveConsoleEndpoints({}, STAGING_CONSOLE)).toEqual({
            consoleUrl: STAGING_CONSOLE.appOrigin,
            apiUrl: STAGING_CONSOLE.apiOrigin,
        });
        expect(
            resolveConsoleEndpoints(
                {
                    VENDURE_CONSOLE_APP_URL: STAGING_CONSOLE.appOrigin,
                    VENDURE_CONSOLE_API_URL: STAGING_CONSOLE.apiOrigin,
                },
                STAGING_CONSOLE,
            ),
        ).toEqual({
            consoleUrl: STAGING_CONSOLE.appOrigin,
            apiUrl: STAGING_CONSOLE.apiOrigin,
        });
    });

    it('refuses an environment Console that conflicts with the manifest and names both', () => {
        expect(() =>
            resolveConsoleEndpoints(
                {
                    VENDURE_CONSOLE_APP_URL: 'https://console.vendure.io',
                    VENDURE_CONSOLE_API_URL: 'https://api.vendure.io',
                },
                STAGING_CONSOLE,
            ),
        ).toThrow(/staging\.console\.vendure\.io[\s\S]*console\.vendure\.io/);
    });

    it('reports both Consoles and stops a command when the environment conflicts', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), stagingManifest);
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            env: {
                VENDURE_CONSOLE_APP_URL: 'https://console.vendure.io',
                VENDURE_CONSOLE_API_URL: 'https://api.vendure.io',
            },
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        const output = test.messages.join('\n');
        expect(output).toContain(STAGING_CONSOLE.appOrigin);
        expect(output).toContain('https://console.vendure.io');
        expect(output).toContain('conflicts with the Project Link Manifest');
    });

    it('refuses untrusted remote Console endpoints before any request', async () => {
        const env = {
            VENDURE_CLI_NON_INTERACTIVE: 'true',
            VENDURE_CONSOLE_APP_URL: 'https://console.staging.example.com',
            VENDURE_CONSOLE_API_URL: 'https://api.staging.example.com',
        };
        const blockedFetch = vi.fn() as unknown as typeof fetch;
        const blocked = testDependencies(vendureProject(), blockedFetch, { env });

        expect(await runExitCode('link', {}, blocked.dependencies)).toBe(1);
        expect(blockedFetch).not.toHaveBeenCalled();
        expect(blocked.messages.join('\n')).toContain('not trusted');
    });

    it('reports the official production environment to a link hook', async () => {
        const seen: Array<string | undefined> = [];
        const test = testDependencies(
            vendureProject(),
            sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest)),
            {
                env: {},
                hooks: [
                    {
                        pluginId: '@example/p',
                        hook: async context => {
                            seen.push(context.endpoints.official);
                        },
                    },
                ],
            },
        );

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(seen).toEqual(['production']);
    });

    it('refuses custom remote Console origins before an interactive prompt', async () => {
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const prompt = vi.fn(() => Promise.resolve(false));
        const test = testDependencies(vendureProject(), fetchMock, {
            env: {
                VENDURE_CONSOLE_APP_URL: 'https://console.staging.example.com',
                VENDURE_CONSOLE_API_URL: 'https://api.staging.example.com',
            },
            isNonInteractive: () => false,
            prompt,
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(prompt).not.toHaveBeenCalled();
        expect(test.messages.join('\n')).toContain('not trusted');
    });

    it('links the only project of the organization with the CLI login and writes the manifest', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);

        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
        expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toContain('.vendure/*');
        expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toContain('!.vendure/project.json');
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3001/v1/projects');
        expect(fetchMock.mock.calls[0][1]?.method).toBe('GET');
        expect(fetchMock.mock.calls[1][0]).toBe(`http://localhost:3001/v1/projects/${PROJECT_ID}/link`);
        expect(fetchMock.mock.calls[1][1]?.method).toBe('POST');
        for (const [, init] of fetchMock.mock.calls) {
            expect(init?.redirect).toBe('error');
            expect(init?.headers).toMatchObject({ Authorization: `Bearer ${STORED_ACCESS_TOKEN}` });
        }
        expect(test.messages.join('\n')).toContain('Updated');
        expect(test.messages.join('\n')).toContain('.gitignore');
    });

    // OSS-884: a link attributes the Core telemetry of this installation to the Console Project.
    it('creates the telemetry installation ID, sends it with the link and states the attribution', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);

        const installationId = fs.readFileSync(path.join(root, '.vendure', '.installation-id'), 'utf8');
        expect(installationId).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
        const [, init] = fetchMock.mock.calls[1];
        expect(init?.headers).toEqual({
            'Content-Type': 'application/json',
            Authorization: `Bearer ${STORED_ACCESS_TOKEN}`,
        });
        expect(JSON.parse(init?.body as string)).toEqual({ telemetryInstallationId: installationId });
        expect(test.messages).toContain(
            'Telemetry from this installation is attributed to Console Project Storefront. ' +
                'Set VENDURE_DISABLE_TELEMETRY=true to turn telemetry off.',
        );
    });

    it('sends the installation ID the Vendure server already uses', async () => {
        const root = vendureProject();
        fs.outputFileSync(path.join(root, '.vendure', '.installation-id'), `${INSTALLATION_ID}\n`);
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));

        expect(await runExitCode('link', {}, testDependencies(root, fetchMock).dependencies)).toBe(0);

        expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string)).toEqual({
            telemetryInstallationId: INSTALLATION_ID,
        });
    });

    it('keeps the installation ID next to the hoisted node_modules, where the server reads it', async () => {
        const { workspace, project } = vendureMonorepo();
        fs.ensureDirSync(path.join(workspace, 'node_modules'));
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));

        expect(
            await runExitCode('link', { project }, testDependencies(workspace, fetchMock).dependencies),
        ).toBe(0);

        expect(fs.existsSync(path.join(project, '.vendure', '.installation-id'))).toBe(false);
        expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string)).toEqual({
            telemetryInstallationId: fs.readFileSync(
                path.join(workspace, '.vendure', '.installation-id'),
                'utf8',
            ),
        });
    });

    it('keeps an installation ID that Console does not accept and sends none', async () => {
        const root = vendureProject();
        const idPath = path.join(root, '.vendure', '.installation-id');
        fs.outputFileSync(idPath, UUID_V7_LINK_ID);
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);

        expect(fetchMock.mock.calls[1][1]?.body).toBeUndefined();
        expect(fs.readFileSync(idPath, 'utf8')).toBe(UUID_V7_LINK_ID);
        expect(test.messages.join('\n')).toContain('telemetry installation ID that Console accepts');
    });

    it('sends no installation ID and creates none when telemetry is turned off', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(root, fetchMock, {
            env: { ...LOCAL_CONSOLE_ENV, VENDURE_DISABLE_TELEMETRY: 'true' },
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);

        expect(fetchMock.mock.calls[1][1]?.body).toBeUndefined();
        expect(fetchMock.mock.calls[1][1]?.headers).toEqual({
            Authorization: `Bearer ${STORED_ACCESS_TOKEN}`,
        });
        expect(fs.existsSync(path.join(root, '.vendure', '.installation-id'))).toBe(false);
        expect(test.messages.join('\n')).toContain('does not attribute telemetry');
    });

    // PDEV-478: a link is the step before the docs MCP grants development workflows.
    // PDEV-553: the setup guide is the one the Console card links, for the same environment.
    it.each([
        ['https://console.vendure.io', 'https://api.vendure.io', 'https://docs.vendure.io/how-to-use'],
        [STAGING_CONSOLE.appOrigin, STAGING_CONSOLE.apiOrigin, 'https://staging.docs.vendure.io/how-to-use'],
    ])(
        'points to the docs MCP setup after a link to %s without claiming it configured an assistant',
        async (appOrigin, apiOrigin, guideUrl) => {
            const root = vendureProject();
            const test = testDependencies(
                root,
                sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest)),
                {
                    env: { VENDURE_CONSOLE_APP_URL: appOrigin, VENDURE_CONSOLE_API_URL: apiOrigin },
                },
            );

            expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
            const guidance = test.messages[test.messages.length - 1];
            expect(guidance).toContain(
                'Vendure development workflows and patterns through your coding assistant',
            );
            expect(guidance).toContain('https://docs.vendure.io/mcp');
            expect(guidance).toContain('sign in with Vendure Console');
            expect(guidance).toContain('first time you use a development tool');
            expect(guidance).toContain('Acme');
            expect(guidance).toContain('did not configure or sign in to any coding assistant');
            expect(guidance).toContain(`Setup guide: ${guideUrl}`);
        },
    );

    it('uses an explicit staging Console for a new link and records it', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(root, fetchMock, {
            env: {
                VENDURE_CONSOLE_APP_URL: STAGING_CONSOLE.appOrigin,
                VENDURE_CONSOLE_API_URL: STAGING_CONSOLE.apiOrigin,
            },
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(stagingManifest);
        expect(fetchMock.mock.calls[0][0]).toBe(`${STAGING_CONSOLE.apiOrigin}/v1/projects`);
    });

    it('does not rewrite a gitignore that already has the Project Link rules', async () => {
        const root = vendureProject();
        const gitignore = ['node_modules', '.vendure/*', '!.vendure/project.json', ''].join('\n');
        fs.writeFileSync(path.join(root, '.gitignore'), gitignore);
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe(gitignore);
        expect(test.messages.join('\n')).toContain('safe to commit');
    });

    it('still writes the manifest when the project gitignore cannot be updated', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.join(root, '.gitignore'));
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
        expect(test.messages.join('\n')).toContain('Could not update');
    });

    it('links an apps/vendure monorepo from the workspace root and updates the project gitignore', async () => {
        const { workspace, project } = vendureMonorepo({ gitignore: 'node_modules\n' });
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(workspace, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fs.readJsonSync(getProjectLinkManifestPath(project))).toEqual(localManifest);
        expect(fs.readFileSync(path.join(project, '.gitignore'), 'utf8')).toContain('.vendure/*');
        expect(fs.readFileSync(path.join(workspace, '.gitignore'), 'utf8')).toBe('node_modules\n');
        expect(test.messages.join('\n')).toContain(path.join(project, '.gitignore'));
    });

    it('does not rewrite a monorepo root gitignore during link', async () => {
        const { workspace, project } = vendureMonorepo({ gitignore: '.vendure/\n' });
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(workspace, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fs.readJsonSync(getProjectLinkManifestPath(project))).toEqual(localManifest);
        expect(fs.readFileSync(path.join(workspace, '.gitignore'), 'utf8')).toBe('.vendure/\n');
        expect(fs.readFileSync(path.join(project, '.gitignore'), 'utf8')).toBe(
            '.vendure/*\n!.vendure/project.json\n',
        );
    });

    it('accepts unknown API fields, version-agnostic UUIDs and skips archived projects', async () => {
        const root = vendureProject();
        const versionSevenManifest: ProjectLinkManifest = {
            ...manifest,
            link: { id: UUID_V7_LINK_ID, protocolVersion: 1 },
        };
        const fetchMock = sequenceFetch(
            jsonResponse([
                ...projectList(),
                { id: OTHER_PROJECT_ID, name: 'Old shop', state: 'archived' },
                { id: '77777777-7777-7777-8777-777777777777', name: 'Next', state: 'future-state' },
            ]),
            jsonResponse(versionSevenManifest),
        );
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fetchMock.mock.calls[1][0]).toBe(`http://localhost:3001/v1/projects/${PROJECT_ID}/link`);
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual({
            ...versionSevenManifest,
            schemaVersion: 1,
            console: LOCAL_CONSOLE,
        });
    });

    it('asks which project to link when the organization has several', async () => {
        const root = vendureProject();
        const other = { ...manifest, project: { id: OTHER_PROJECT_ID, name: 'Wholesale' } };
        const fetchMock = sequenceFetch(
            jsonResponse(
                projectList([
                    { id: PROJECT_ID, name: 'Storefront' },
                    { id: OTHER_PROJECT_ID, name: 'Wholesale' },
                ]),
            ),
            jsonResponse(other),
        );
        const select = vi.fn(() => Promise.resolve(OTHER_PROJECT_ID));
        const test = testDependencies(root, fetchMock, { isNonInteractive: () => false, select });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(select).toHaveBeenCalledWith(expect.stringContaining('Acme'), [
            { value: PROJECT_ID, label: 'Storefront' },
            { value: OTHER_PROJECT_ID, label: 'Wholesale' },
        ]);
        expect(fetchMock.mock.calls[1][0]).toBe(`http://localhost:3001/v1/projects/${OTHER_PROJECT_ID}/link`);
        expect(fs.readJsonSync(getProjectLinkManifestPath(root)).project.name).toBe('Wholesale');
    });

    it('does not guess between several projects without a terminal, and lists them', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(
            jsonResponse(
                projectList([
                    { id: PROJECT_ID, name: 'Storefront' },
                    { id: OTHER_PROJECT_ID, name: 'Wholesale' },
                ]),
            ),
        );
        const select = vi.fn();
        const test = testDependencies(root, fetchMock, { select });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(select).not.toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledOnce();
        // CLO-1166: the refusal names the flag that chooses one, and the slugs it takes.
        expect(test.messages.join('\n')).toContain('vendure console link --console-project <id|slug>');
        expect(test.messages.join('\n')).toContain(`Wholesale (wholesale, ${OTHER_PROJECT_ID})`);
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
    });

    // CLO-1166 — --console-project chooses the Project, so a coding agent can link in a shared account
    it.each([
        { consoleProject: 'wholesale', by: 'slug' },
        { consoleProject: 'WHOLESALE', by: 'slug, ignoring case' },
        { consoleProject: OTHER_PROJECT_ID.toUpperCase(), by: 'id, ignoring case' },
    ])('links the project that --console-project names by $by without asking', async ({ consoleProject }) => {
        const root = vendureProject();
        const other = { ...manifest, project: { id: OTHER_PROJECT_ID, name: 'Wholesale' } };
        const fetchMock = sequenceFetch(
            jsonResponse(
                projectList([
                    { id: PROJECT_ID, name: 'Storefront' },
                    { id: OTHER_PROJECT_ID, name: 'Wholesale' },
                ]),
            ),
            jsonResponse(other),
        );
        const select = vi.fn();
        const test = testDependencies(root, fetchMock, { isNonInteractive: () => false, select });

        expect(await runExitCode('link', { consoleProject }, test.dependencies)).toBe(0);
        expect(select).not.toHaveBeenCalled();
        expect(fetchMock.mock.calls[1][0]).toBe(`http://localhost:3001/v1/projects/${OTHER_PROJECT_ID}/link`);
        expect(fs.readJsonSync(getProjectLinkManifestPath(root)).project.name).toBe('Wholesale');
    });

    it('links the Project --console-project names with the replaceLink consent, using the stored login', async () => {
        const root = vendureProject();
        fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
        const other = { ...manifest, project: { id: OTHER_PROJECT_ID, name: 'Wholesale' } };
        const fetchMock = sequenceFetch(
            jsonResponse(
                projectList([
                    { id: PROJECT_ID, name: 'Storefront' },
                    { id: OTHER_PROJECT_ID, name: 'Wholesale' },
                ]),
            ),
            jsonResponse(other),
        );
        const openUrl = vi.fn();
        const prompt = vi.fn();
        const select = vi.fn();
        const test = testDependencies(root, fetchMock, { openUrl, prompt, select });

        expect(
            await runExitCode('link', { force: true, consoleProject: 'wholesale' }, test.dependencies),
        ).toBe(0);
        for (const fn of [openUrl, prompt, select]) expect(fn).not.toHaveBeenCalled();
        expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe(
            `Bearer ${STORED_ACCESS_TOKEN}`,
        );
        expect(fs.readJsonSync(getProjectLinkManifestPath(root)).project.id).toBe(OTHER_PROJECT_ID);
    });

    it('refuses a --console-project that is not a project of the account, and names --organization', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(
            jsonResponse(
                projectList([
                    { id: PROJECT_ID, name: 'Storefront' },
                    { id: OTHER_PROJECT_ID, name: 'Wholesale' },
                ]),
            ),
        );
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', { consoleProject: 'parts-counter' }, test.dependencies)).toBe(1);
        expect(fetchMock).toHaveBeenCalledOnce();
        const output = test.messages.join('\n');
        expect(output).toContain('--console-project parts-counter is not an active project of Acme');
        expect(output).toContain(`Storefront (storefront, ${PROJECT_ID})`);
        expect(output).toContain('--organization <Account identifier>');
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
    });

    it('does not let --console-project replace an existing link without the replaceLink consent', async () => {
        const root = vendureProject();
        fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
        const fetchMock = sequenceFetch(
            jsonResponse(
                projectList([
                    { id: PROJECT_ID, name: 'Storefront' },
                    { id: OTHER_PROJECT_ID, name: 'Wholesale' },
                ]),
            ),
        );
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', { consoleProject: 'wholesale' }, test.dependencies)).toBe(1);
        // Only the project list, to read the linked Project's slug. No link request.
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(test.messages.join('\n')).toContain(
            'Replacing the link needs the replaceLink consent, which the command asks for.',
        );
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('does not suggest the replaceLink consent when the slug of the linked project cannot be read', async () => {
        const root = vendureProject();
        fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
        const fetchMock = sequenceFetch(new Response('{}', { status: 503 }));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', { consoleProject: 'storefront' }, test.dependencies)).toBe(1);
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(test.messages.join('\n')).toContain('HTTP 503');
        expect(test.messages.join('\n')).not.toContain('--force');
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('names the linked project id and the replaceLink consent when the slug cannot be checked', async () => {
        const root = vendureProject();
        fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
        // Console sends no slug for the linked Project.
        const fetchMock = sequenceFetch(
            jsonResponse([{ id: PROJECT_ID, name: 'Storefront', state: 'active' }]),
        );
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', { consoleProject: 'storefront' }, test.dependencies)).toBe(1);
        const output = test.messages.join('\n');
        expect(output).toContain('could not check whether --console-project storefront names that Project');
        expect(output).toContain(
            `To keep the link, pass the linked Project's id, ${PROJECT_ID}, as consoleProject.`,
        );
        expect(output).not.toContain('--force');
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('names the projects, not the replaceLink consent, when --console-project names no project of a linked account', async () => {
        const root = vendureProject();
        fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
        const fetchMock = sequenceFetch(jsonResponse(projectList()));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', { consoleProject: 'storefrnt' }, test.dependencies)).toBe(1);
        const output = test.messages.join('\n');
        expect(output).toContain('--console-project storefrnt is not an active project of Acme');
        expect(output).toContain(`Storefront (storefront, ${PROJECT_ID})`);
        expect(output).not.toContain('--force');
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    // CLO-1166 — a coding agent using --json learns the valid slugs and the flags from the result
    describe('--console-project refusals without a person', () => {
        const twoProjects = () =>
            jsonResponse(
                projectList([
                    { id: PROJECT_ID, name: 'Storefront' },
                    { id: OTHER_PROJECT_ID, name: 'Wholesale' },
                ]),
            );

        async function runJson(root: string, fetchMock: typeof fetch, options: ConsoleCommandOptions) {
            const test = testDependencies(root, fetchMock, { outputMode: 'json' });
            const run = await runConsoleForTest('link', options, test.dependencies);
            return {
                exitCode: run.exitCode,
                result: run.result,
                stderr: test.messages.join('\n'),
            };
        }

        it('detaches nothing when the replaceLink consent without --console-project cannot choose a Project', async () => {
            const root = previouslyLinkedWithAttribution();
            const fetchMock = sequenceFetch(twoProjects());

            const run = await runJson(root, fetchMock, { force: true });

            expect(run.exitCode).toBe(1);
            expect(run.result.needs).toEqual([expect.objectContaining({ field: 'consoleProject' })]);
            expect(fetchMock).toHaveBeenCalledOnce();
            expect(fetchMock.mock.calls[0][1]?.method).not.toBe('DELETE');
            expect(fs.existsSync(path.join(root, '.vendure', 'telemetry-attribution.json'))).toBe(true);
        });

        it('lists the projects and names --organization when --console-project names none of them', async () => {
            const root = vendureProject();
            const run = await runJson(root, sequenceFetch(twoProjects()), {
                consoleProject: 'parts-counter',
            });

            expect(run.exitCode).toBe(1);
            expect(run.result.outcome).toBe('incomplete');
            expect(run.result.needs).toEqual([
                expect.objectContaining({
                    kind: 'input',
                    field: 'consoleProject',
                    choices: ['storefront', 'wholesale'],
                }),
            ]);
            const nextSteps = run.result.nextSteps.join('\n');
            expect(nextSteps).toContain(`Storefront (storefront, ${PROJECT_ID})`);
            expect(nextSteps).toContain(`Wholesale (wholesale, ${OTHER_PROJECT_ID})`);
            expect(nextSteps).toContain('--organization <Account identifier>');
            // The result holds no option values, so the mistyped value is only on stderr.
            expect(nextSteps).not.toContain('parts-counter');
            expect(run.stderr).toContain('--console-project parts-counter is not an active project of Acme');
            expect(run.stderr).not.toContain('The Console command failed.');
            expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
        });

        it('lists the projects and names --console-project when the account has several', async () => {
            const root = vendureProject();
            const fetchMock = sequenceFetch(twoProjects());
            const test = testDependencies(root, fetchMock, { outputMode: 'json' });

            // Without a person, a link does not prompt.
            const { exitCode, result } = await runConsoleForTest('link', {}, test.dependencies);
            expect(exitCode).toBe(1);
            expect(result.outcome).toBe('incomplete');
            expect(result.needs).toEqual([
                expect.objectContaining({
                    kind: 'input',
                    field: 'consoleProject',
                    choices: ['storefront', 'wholesale'],
                }),
            ]);
            const nextSteps = result.nextSteps.join('\n');
            expect(nextSteps).toContain('vendure console link --console-project <id|slug>');
            expect(nextSteps).toContain(`Storefront (storefront, ${PROJECT_ID})`);
            expect(nextSteps).toContain(`Wholesale (wholesale, ${OTHER_PROJECT_ID})`);
        });

        it('refuses, naming the replaceLink consent, when --console-project names another project than the linked one', async () => {
            const root = vendureProject();
            fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
            const run = await runJson(root, sequenceFetch(twoProjects()), { consoleProject: 'wholesale' });

            expect(run.exitCode).toBe(1);
            // The command asks for the consent before the run, so the engine only refuses, and says why
            // also when no person reads it.
            expect(run.result.outcome).toBe('failed');
            expect(run.result.needs).toEqual([]);
            expect(run.stderr).toContain(
                'Replacing the link needs the replaceLink consent, which the command asks for.',
            );
            expect(run.stderr).toContain(
                `To keep the link, pass the linked Project's id, ${PROJECT_ID}, as consoleProject.`,
            );
            expect(run.stderr).toContain(
                `This project is already linked to Storefront (${PROJECT_ID}) in Acme.`,
            );
            expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
        });

        it('refuses, naming the linked project id, when it cannot check the slug', async () => {
            const root = vendureProject();
            fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
            // Console sends no slug for the linked Project.
            const fetchMock = sequenceFetch(
                jsonResponse([{ id: PROJECT_ID, name: 'Storefront', state: 'active' }]),
            );
            const run = await runJson(root, fetchMock, { consoleProject: 'storefront' });

            expect(run.exitCode).toBe(1);
            // The command asks for the consent before the run, so the engine only refuses, and says why
            // also when no person reads it.
            expect(run.result.outcome).toBe('failed');
            expect(run.result.needs).toEqual([]);
            expect(run.stderr).toContain(
                'Replacing the link needs the replaceLink consent, which the command asks for.',
            );
            expect(run.stderr).toContain(
                `To keep the link, pass the linked Project's id, ${PROJECT_ID}, as consoleProject.`,
            );
            expect(run.stderr).toContain(
                'could not check whether --console-project storefront names that Project',
            );
        });

        it('reports the real reason of a failed Console request', async () => {
            const root = vendureProject();
            fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
            const run = await runJson(root, sequenceFetch(new Response('{}', { status: 503 })), {
                consoleProject: 'storefront',
            });

            expect(run.exitCode).toBe(1);
            expect(run.result.outcome).toBe('failed');
            expect(run.result.needs).toEqual([]);
            expect(run.stderr).toContain('HTTP 503');
            expect(run.stderr).not.toContain('The Console command failed.');
        });
    });

    it('does not repair the link when --organization names another account than the linked one', async () => {
        const root = vendureProject();
        fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
        const fetchMock = vi.fn();
        const test = testDependencies(root, fetchMock);

        expect(
            await runExitCode(
                'link',
                { organization: 'Other', consoleProject: 'storefront' },
                test.dependencies,
            ),
        ).toBe(1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(test.messages.join('\n')).toContain(
            'Replacing the link needs the replaceLink consent, which the command asks for.',
        );
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('repairs the link when --organization names the linked account and the slug its project', async () => {
        const root = vendureProject();
        fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
        const fetchMock = sequenceFetch(jsonResponse(projectList()));
        const test = testDependencies(root, fetchMock);

        expect(
            await runExitCode(
                'link',
                { organization: 'acme', consoleProject: 'storefront' },
                test.dependencies,
            ),
        ).toBe(0);
        expect(test.messages.join('\n')).toContain('Already linked to Storefront in Acme.');
    });

    it('repairs the link when --console-project names the linked project by slug', async () => {
        const root = vendureProject();
        fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
        const fetchMock = sequenceFetch(jsonResponse(projectList()));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', { consoleProject: 'Storefront' }, test.dependencies)).toBe(0);
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3001/v1/projects');
        expect(test.messages.join('\n')).toContain('Already linked to Storefront in Acme.');
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('repairs the link when --console-project names the linked project by id', async () => {
        const root = vendureProject();
        fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
        const fetchMock = vi.fn();
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', { consoleProject: PROJECT_ID }, test.dependencies)).toBe(0);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(test.messages.join('\n')).toContain('Already linked to Storefront in Acme.');
    });

    it('names the Console to create a project in when the organization has none', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(
            jsonResponse(projectList([{ id: PROJECT_ID, name: 'Storefront', state: 'archived' }])),
        );
        const test = testDependencies(root, fetchMock);

        const run = await runConsoleForTest('link', {}, test.dependencies);
        expect(run.exitCode).toBe(1);
        // A step for a person, in a browser, with a code a caller can match on.
        expect(run.result).toMatchObject({
            outcome: 'incomplete',
            needs: [
                {
                    kind: 'person',
                    code: 'console.no-active-project',
                    action: 'create-project',
                    summary: expect.stringContaining('which needs no plan or trial'),
                    url: `${LOCAL_CONSOLE.appOrigin}/projects?create=true`,
                },
            ],
        });
        expect(test.messages.join('\n')).toContain('Acme has no active Project');
        expect(test.messages.join('\n')).toContain(LOCAL_CONSOLE.appOrigin);
        // PDEV-478: creating a Project is free, and the link still needs a real one.
        expect(test.messages.join('\n')).toContain('without a plan or trial');
        expect(test.messages.join('\n')).toContain('run vendure console link again');
        expect(test.messages.join('\n')).not.toContain('https://docs.vendure.io/mcp');
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
    });

    it('does not write a manifest when Console refuses the link or returns a malformed manifest', async () => {
        const refusedRoot = vendureProject();
        const refused = testDependencies(
            refusedRoot,
            sequenceFetch(jsonResponse(projectList()), new Response('{}', { status: 403 })),
        );
        expect(await runExitCode('link', {}, refused.dependencies)).toBe(1);
        expect(refused.messages.join('\n')).toContain('does not allow you to link Storefront');
        expect(fs.existsSync(getProjectLinkManifestPath(refusedRoot))).toBe(false);
        expect(fs.existsSync(path.join(refusedRoot, '.gitignore'))).toBe(false);

        const malformedRoot = vendureProject();
        const malformed = testDependencies(
            malformedRoot,
            sequenceFetch(jsonResponse(projectList()), jsonResponse({ ...manifest, secret: 'value' })),
        );
        expect(await runExitCode('link', {}, malformed.dependencies)).toBe(1);
        expect(fs.existsSync(getProjectLinkManifestPath(malformedRoot))).toBe(false);
        expect(malformed.messages.join('\n')).not.toContain('value');
    });

    it('reports a project that is no longer active without writing a manifest', async () => {
        const root = vendureProject();
        const test = testDependencies(
            root,
            sequenceFetch(jsonResponse(projectList()), new Response('{}', { status: 404 })),
        );

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(test.messages.join('\n')).toContain('Storefront is no longer an active project in Acme');
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
    });

    it('aborts a stalled response body instead of hanging', async () => {
        const root = vendureProject();
        const externalAbort = new AbortController();
        const hanging = new Promise<never>(() => undefined);
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: () => hanging,
            text: () => hanging,
            body: {
                getReader: () => ({
                    read: () => hanging,
                    cancel: () => Promise.resolve(),
                    releaseLock: () => undefined,
                }),
            },
        }) as unknown as typeof fetch;
        const test = testDependencies(root, fetchMock, {
            signal: externalAbort.signal,
        });
        const pending = runExitCode('link', {}, test.dependencies);
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
        externalAbort.abort();

        expect(await pending).toBe(130);
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
    });

    it('rejects an oversized Console API response', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(
            jsonResponse([{ ...(projectList()[0] as object), padding: 'x'.repeat(1_100_000) }]),
        );
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(test.messages.join('\n')).toContain('maximum size');
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
    });

    it('renews the CLI login once when Console refuses its access token', async () => {
        const root = vendureProject();
        const api = fakeConsole({
            link: (projectId, authorization) =>
                authorization === `Bearer ${STORED_ACCESS_TOKEN}`
                    ? jsonResponse({}, 401)
                    : jsonResponse({ ...manifest, project: { ...manifest.project, id: projectId } }),
        });
        const test = testDependencies(root, api.fetch);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        const links = api.requests.filter(request => request.url.endsWith('/link'));
        expect(links.map(request => request.authorization)).toEqual([
            `Bearer ${STORED_ACCESS_TOKEN}`,
            `Bearer ${accessToken('issued-1')}`,
        ]);
        expect(api.requests.filter(request => request.url === WORKOS_AUTHENTICATE_URL)).toHaveLength(1);
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(true);
    });

    it('stops when Console refuses the renewed access token too', async () => {
        const root = vendureProject();
        const api = fakeConsole({ link: () => jsonResponse({}, 401) });
        const test = testDependencies(root, api.fetch);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(api.requests.filter(request => request.url.endsWith('/link'))).toHaveLength(2);
        expect(test.messages.join('\n')).toContain('did not accept the CLI login');
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
    });

    it('refuses a manifest for a project other than the one it linked', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(
            jsonResponse(projectList()),
            jsonResponse({ ...manifest, project: { id: OTHER_PROJECT_ID, name: 'Wholesale' } }),
        );
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(test.messages.join('\n')).toContain('for a different project');
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
    });

    it('does not repeat a link request that failed', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(
            jsonResponse(projectList()),
            new Response('', { status: 503 }),
            jsonResponse(manifest),
        );
        const test = testDependencies(root, fetchMock);

        // A repeated link records another Project Link, so a failure is reported, not retried.
        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(test.messages.join('\n')).toContain('HTTP 503');
    });

    it('never prints the access token when Console becomes unreachable', async () => {
        const root = vendureProject();
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(jsonResponse(projectList()))
            .mockRejectedValue(new Error(`network error ${STORED_ACCESS_TOKEN}`)) as unknown as typeof fetch;
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect([...test.messages, ...test.urls].join('\n')).not.toContain(STORED_ACCESS_TOKEN);
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
    });

    it('reports a role that cannot list projects', async () => {
        const root = vendureProject();
        const test = testDependencies(root, sequenceFetch(new Response('{}', { status: 403 })));

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(test.messages.join('\n')).toContain('does not allow you to see its projects');
    });

    it('does not let the replaceLink consent bypass a cross-root Project Link Manifest', async () => {
        const { workspace, project } = vendureMonorepo();
        const ancestorManifest = getProjectLinkManifestPath(workspace);
        fs.ensureDirSync(path.dirname(ancestorManifest));
        fs.writeJsonSync(ancestorManifest, manifest);
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const test = testDependencies(workspace, fetchMock);

        expect(await runExitCode('link', { project, force: true }, test.dependencies)).toBe(1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(test.messages.join('\n')).toContain('outside the selected Vendure project');
    });

    it('fails closed for replacement without the consent, and allows it with the replaceLink consent', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        // An invalid manifest is the case that still has to be replaced: there
        // is no link in it to repair, so the command needs a decision.
        fs.writeFileSync(getProjectLinkManifestPath(root), '{invalid');
        const blockedFetch = vi.fn() as unknown as typeof fetch;
        const blocked = testDependencies(root, blockedFetch);

        expect(await runExitCode('link', {}, blocked.dependencies)).toBe(1);
        expect(blockedFetch).not.toHaveBeenCalled();
        expect(fs.readFileSync(getProjectLinkManifestPath(root), 'utf-8')).toBe('{invalid');

        const replacement = { ...manifest, project: { ...manifest.project, name: 'Replacement' } };
        const allowed = testDependencies(
            root,
            sequenceFetch(jsonResponse(projectList()), jsonResponse(replacement)),
        );
        expect(await runExitCode('link', { force: true }, allowed.dependencies)).toBe(0);
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual({
            ...replacement,
            schemaVersion: 1,
            console: LOCAL_CONSOLE,
        });
    });

    it('uses the replaceLink consent to replace a valid manifest with a new Project Link', async () => {
        const root = vendureProject();
        const previous: ProjectLinkManifest = {
            ...localManifest,
            project: { ...manifest.project, name: 'Previous' },
            link: { ...manifest.link, id: OTHER_LINK_ID },
        };
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), previous);
        const contexts: Array<{ force: boolean; outcome: string }> = [];
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest));
        const test = testDependencies(root, fetchMock, {
            hooks: [
                {
                    pluginId: '@example/p',
                    hook: async context => {
                        contexts.push({ force: context.force, outcome: context.outcome });
                    },
                },
            ],
        });

        expect(await runExitCode('link', { force: true }, test.dependencies)).toBe(0);
        // The replaced link attributed no telemetry, so there is no detach request.
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
        expect(contexts).toEqual([{ force: true, outcome: 'linked' }]);
    });

    // OSS-884: a forced link ends the attribution of the link it replaces before it links.
    it('detaches the telemetry of the replaced link before a forced link', async () => {
        const root = previouslyLinkedWithAttribution();
        const fetchMock = sequenceFetch(
            jsonResponse(projectList()),
            new Response(null, { status: 204 }),
            jsonResponse(manifest),
        );

        expect(
            await runExitCode('link', { force: true }, testDependencies(root, fetchMock).dependencies),
        ).toBe(0);

        // The Project to link is chosen first, so a run that cannot choose one detaches nothing.
        expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`)).toEqual([
            'GET http://localhost:3001/v1/projects',
            `DELETE http://localhost:3001/v1/projects/${OTHER_PROJECT_ID}/link/telemetry-installations/${INSTALLATION_ID}`,
            `POST http://localhost:3001/v1/projects/${PROJECT_ID}/link`,
        ]);
        expect(JSON.parse(fetchMock.mock.calls[2][1]?.body as string)).toEqual({
            telemetryInstallationId: INSTALLATION_ID,
        });
        expect(fs.readJsonSync(path.join(root, '.vendure', 'telemetry-attribution.json'))).toEqual({
            linkId: manifest.link.id,
            installationId: INSTALLATION_ID,
        });
    });

    it('reports the kept link as not attributed when the forced link fails after the detach', async () => {
        const root = previouslyLinkedWithAttribution();
        const fetchMock = sequenceFetch(
            jsonResponse(projectList()),
            new Response(null, { status: 204 }),
            jsonResponse({ message: 'unavailable' }, 503),
        );

        expect(
            await runExitCode('link', { force: true }, testDependencies(root, fetchMock).dependencies),
        ).toBe(1);

        expect(fetchMock.mock.calls[1][1]?.method).toBe('DELETE');
        expect(fs.readJsonSync(getProjectLinkManifestPath(root)).link.id).toBe(OTHER_LINK_ID);
        expect(fs.existsSync(path.join(root, '.vendure', 'telemetry-attribution.json'))).toBe(false);
        const status = testDependencies(root, vi.fn() as unknown as typeof fetch);
        expect(await statusOf(status)).toBe(0);
        expect(status.messages.join('\n')).toContain('Telemetry: not attributed');
    });

    it('names the replaced attribution and still links when Console cannot detach it', async () => {
        const root = previouslyLinkedWithAttribution();
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(jsonResponse(projectList()))
            .mockRejectedValueOnce(new TypeError('fetch failed'))
            .mockResolvedValueOnce(jsonResponse(manifest));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('link', { force: true }, test.dependencies)).toBe(0);

        const warning = test.messages.find(message => message.startsWith('Could not tell Vendure Console'));
        expect(warning).toContain(`Previous (project ${OTHER_PROJECT_ID}, installation ${INSTALLATION_ID})`);
        expect(warning).toContain('may stay in Console until someone unlinks it there');
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('detaches the replaced attribution but sends no installation ID when telemetry is turned off', async () => {
        const root = previouslyLinkedWithAttribution();
        const fetchMock = sequenceFetch(
            jsonResponse(projectList()),
            new Response(null, { status: 204 }),
            jsonResponse(manifest),
        );
        const test = testDependencies(root, fetchMock, {
            env: { ...LOCAL_CONSOLE_ENV, VENDURE_DISABLE_TELEMETRY: 'true' },
        });

        expect(await runExitCode('link', { force: true }, test.dependencies)).toBe(0);

        expect(fetchMock.mock.calls[1][1]?.method).toBe('DELETE');
        expect(fetchMock.mock.calls[2][1]?.body).toBeUndefined();
        expect(fs.existsSync(path.join(root, '.vendure', 'telemetry-attribution.json'))).toBe(false);
    });

    it('replaces or removes a manifest only with the consent', async () => {
        const replacementRoot = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(replacementRoot)));
        fs.writeFileSync(getProjectLinkManifestPath(replacementRoot), '{invalid');
        const replacementPrompt = vi.fn(() => Promise.resolve(true));
        const refused = testDependencies(replacementRoot, vi.fn() as unknown as typeof fetch, {
            isNonInteractive: () => false,
            prompt: replacementPrompt,
        });
        expect(await runExitCode('link', {}, refused.dependencies)).toBe(1);
        expect(fs.readFileSync(getProjectLinkManifestPath(replacementRoot), 'utf-8')).toBe('{invalid');

        const replacement = testDependencies(
            replacementRoot,
            sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest)),
            { isNonInteractive: () => false, prompt: replacementPrompt },
        );
        expect(await runExitCode('link', { force: true }, replacement.dependencies)).toBe(0);
        expect(replacementPrompt).not.toHaveBeenCalled();
        expect(fs.readJsonSync(getProjectLinkManifestPath(replacementRoot))).toEqual(localManifest);

        const unlinkRoot = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(unlinkRoot)));
        fs.writeJsonSync(getProjectLinkManifestPath(unlinkRoot), manifest);
        const unlinkPrompt = vi.fn(() => Promise.resolve(true));
        const unlink = testDependencies(unlinkRoot, vi.fn() as unknown as typeof fetch, {
            isNonInteractive: () => false,
            prompt: unlinkPrompt,
        });

        expect(await runExitCode('unlink', {}, unlink.dependencies)).toBe(1);
        expect(fs.existsSync(getProjectLinkManifestPath(unlinkRoot))).toBe(true);
        expect(await runExitCode('unlink', { force: true }, unlink.dependencies)).toBe(0);
        expect(unlinkPrompt).not.toHaveBeenCalled();
        expect(fs.existsSync(getProjectLinkManifestPath(unlinkRoot))).toBe(false);
    });

    it('validates Console endpoints before prompting to replace a manifest', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), manifest);
        const prompt = vi.fn(() => Promise.resolve(true));
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            env: { VENDURE_CONSOLE_APP_URL: 'https://console.example.com' },
            isNonInteractive: () => false,
            prompt,
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(prompt).not.toHaveBeenCalled();
        expect(test.messages.join('\n')).toContain('VENDURE_CONSOLE_APP_URL is not trusted');
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(manifest);
    });

    it('leaves an invalid manifest unchanged without the replaceLink consent', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeFileSync(getProjectLinkManifestPath(root), '{invalid');
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const test = testDependencies(root, fetchMock, {
            isNonInteractive: () => false,
            prompt: () => Promise.resolve(true),
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(test.messages.join('\n')).toContain('without the replaceLink consent');
        expect(fs.readFileSync(getProjectLinkManifestPath(root), 'utf-8')).toBe('{invalid');
    });

    // Repeating a link is how a project that is already linked gets its setup
    // run again. Minting a second Project Link would abandon the first.
    it('repeats a link without asking Console for another one, and names --console-project', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), manifest);
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const test = testDependencies(root, fetchMock, { env: {} });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual({
            ...manifest,
            schemaVersion: 1,
            console: {
                appOrigin: 'https://console.vendure.io',
                apiOrigin: 'https://api.vendure.io',
            },
        });
        const output = test.messages.join('\n');
        expect(output).toContain('Already linked to');
        expect(output).toContain('vendure console link --console-project <id|slug>');
        expect(output).toContain('https://docs.vendure.io/mcp');
    });

    it('keeps the docs MCP guidance out of output that no person reads', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const test = testDependencies(root, vi.fn(), { outputMode: 'json' });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(test.messages.join('\n')).toContain('Already linked to');
        expect(test.messages.join('\n')).not.toContain('https://docs.vendure.io/mcp');
    });

    it('does not show the docs MCP guidance when plugin setup after the link fails', async () => {
        const root = vendureProject();
        const test = testDependencies(
            root,
            sequenceFetch(jsonResponse(projectList()), jsonResponse(manifest)),
            {
                hooks: [
                    {
                        pluginId: '@example/p',
                        hook: () => Promise.reject(new Error('setup failed')),
                    },
                ],
            },
        );

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(test.messages.join('\n')).not.toContain('https://docs.vendure.io/mcp');
    });

    // A manifest is meant to be committed, so an already-linked project may be
    // one the developer has just cloned.
    it('names the project before running plugin setup against a manifest it did not write', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const hook = vi.fn(async () => undefined);
        const prompt = vi.fn(() => Promise.resolve(false));
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            hooks: [{ pluginId: '@example/p', hook }],
            isNonInteractive: () => false,
            prompt,
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(prompt).toHaveBeenCalledWith(expect.stringContaining(manifest.project.name));
        expect(prompt).toHaveBeenCalledWith(expect.stringContaining(manifest.account.name));
        expect(hook).not.toHaveBeenCalled();
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('does not ask before a repair that would run no plugin setup', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const prompt = vi.fn(() => Promise.resolve(true));
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            isNonInteractive: () => false,
            prompt,
        });

        // With no hooks registered there is nothing to approve.
        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(prompt).not.toHaveBeenCalled();
    });

    it('uses the manifest staging Console for a repair without environment variables', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), stagingManifest);
        const prompt = vi.fn(() => Promise.resolve(true));
        const seen: Array<string | undefined> = [];
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            env: {},
            hooks: [
                {
                    pluginId: '@example/p',
                    hook: async context => {
                        seen.push(context.endpoints.official);
                    },
                },
            ],
            isNonInteractive: () => false,
            prompt,
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(prompt).toHaveBeenCalledOnce();
        expect(seen).toEqual(['staging']);
    });

    it('uses explicit staging origins to repair a manifest without Console metadata', async () => {
        const root = vendureProject();
        const manifestPath = getProjectLinkManifestPath(root);
        fs.ensureDirSync(path.dirname(manifestPath));
        fs.writeJsonSync(manifestPath, manifest);
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const test = testDependencies(root, fetchMock, {
            env: {
                VENDURE_CONSOLE_APP_URL: STAGING_CONSOLE.appOrigin,
                VENDURE_CONSOLE_API_URL: STAGING_CONSOLE.apiOrigin,
            },
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(fs.readJsonSync(manifestPath)).toEqual(stagingManifest);
    });

    it('does not claim an upgraded manifest is unchanged when plugin setup is declined', async () => {
        const root = vendureProject();
        const manifestPath = getProjectLinkManifestPath(root);
        fs.ensureDirSync(path.dirname(manifestPath));
        fs.writeJsonSync(manifestPath, manifest);
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            env: {},
            hooks: [{ pluginId: '@example/p', hook: vi.fn(async () => undefined) }],
            isNonInteractive: () => false,
            prompt: () => Promise.resolve(false),
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fs.readJsonSync(manifestPath)).toEqual({
            ...manifest,
            console: {
                appOrigin: 'https://console.vendure.io',
                apiOrigin: 'https://api.vendure.io',
            },
        });
        expect(test.messages.join('\n')).not.toContain('Project Link Manifest is unchanged');
    });

    it('runs plugin setup on a repair once the prompt is accepted', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const outcomes: string[] = [];
        const prompt = vi.fn(() => Promise.resolve(true));
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            hooks: [
                {
                    pluginId: '@example/p',
                    hook: async context => {
                        outcomes.push(context.outcome);
                    },
                },
            ],
            isNonInteractive: () => false,
            prompt,
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(prompt).toHaveBeenCalledTimes(1);
        expect(outcomes).toEqual(['repaired']);
    });

    it('asks a person before a repair runs plugin setup, without linking to a different Project', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const hook = vi.fn(async () => undefined);
        const prompt = vi.fn(() => Promise.resolve(true));
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const test = testDependencies(root, fetchMock, {
            hooks: [{ pluginId: '@example/p', hook }],
            isNonInteractive: () => false,
            prompt,
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(prompt).toHaveBeenCalledOnce();
        expect(hook).toHaveBeenCalledTimes(1);
        // The person's answer does not create a second Project Link.
        expect(fetchMock).not.toHaveBeenCalled();
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('applies the gitignore rules on a repair whose plugin setup is declined', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const hook = vi.fn(async () => undefined);
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            hooks: [{ pluginId: '@example/p', hook }],
            isNonInteractive: () => false,
            prompt: () => Promise.resolve(false),
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(hook).not.toHaveBeenCalled();
        // Declining plugin setup does not decline the rules this path writes.
        expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf-8')).toContain(PROJECT_LINK_KEEP_MANIFEST);
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
        expect(test.messages.join('\n')).toContain('No plugin setup was run');
    });

    it('repairs rather than failing closed when a linked project repeats a link non-interactively', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const test = testDependencies(root, fetchMock);

        // The backfill path a linked project needs has to work in CI, where
        // there is nobody to confirm anything and nothing to confirm.
        expect(await runExitCode('link', {}, test.dependencies)).toBe(0);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('refuses an untrusted endpoint when a link is repeated', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const test = testDependencies(root, fetchMock, {
            env: {
                VENDURE_CLI_NON_INTERACTIVE: 'true',
                VENDURE_CONSOLE_APP_URL: 'https://console.staging.example.com',
                VENDURE_CONSOLE_API_URL: 'https://api.staging.example.com',
            },
        });

        expect(await runExitCode('link', {}, test.dependencies)).toBe(1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(test.messages.join('\n')).toContain('not trusted');
    });

    it('keeps the manifest when unlink has no removeLink consent', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            isNonInteractive: () => false,
            prompt: () => Promise.resolve(true),
        });

        expect(await runExitCode('unlink', {}, test.dependencies)).toBe(1);
        expect(test.messages.join('\n')).toContain('without the removeLink consent');
        expect(fs.readJsonSync(getProjectLinkManifestPath(root))).toEqual(localManifest);
    });

    it('reports linked, unlinked, and malformed status without network access', async () => {
        const root = vendureProject();
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const unlinked = testDependencies(root, fetchMock);
        expect(await statusOf(unlinked)).toBe(0);
        expect(unlinked.messages.join('\n')).toContain('Project: Not linked');

        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), localManifest);
        const linked = testDependencies(root, fetchMock);
        expect(await statusOf(linked)).toBe(0);
        expect(linked.messages.join('\n')).toContain(`Account: Acme (${ACCOUNT_ID})`);
        expect(linked.messages.join('\n')).toContain(`Manifest: ${getProjectLinkManifestPath(root)}`);
        expect(linked.messages.join('\n')).toContain(`Console: ${LOCAL_CONSOLE.appOrigin}`);
        // The login is `vendure auth status`'s to report.
        expect(linked.messages.join('\n')).toContain('Login: run vendure auth status');
        expect(linked.messages.join('\n')).not.toContain('dev@example.com');

        fs.writeFileSync(getProjectLinkManifestPath(root), '{invalid');
        const malformed = testDependencies(root, fetchMock);
        expect(await statusOf(malformed)).toBe(1);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('shows whether this link attributes telemetry', async () => {
        const root = vendureProject();
        const fetchMock = sequenceFetch(jsonResponse(projectList()), jsonResponse(localManifest));
        expect(await runExitCode('link', {}, testDependencies(root, fetchMock).dependencies)).toBe(0);
        const installationId = fs.readFileSync(path.join(root, '.vendure', '.installation-id'), 'utf8');

        const attributed = testDependencies(root, fetchMock);
        expect(await statusOf(attributed)).toBe(0);
        expect(attributed.messages.join('\n')).toContain(
            `Telemetry: attributed to Storefront (installation ${installationId})`,
        );

        const off = testDependencies(root, fetchMock, {
            env: { ...LOCAL_CONSOLE_ENV, VENDURE_DISABLE_TELEMETRY: '1' },
        });
        expect(await statusOf(off)).toBe(0);
        expect(off.messages.join('\n')).toContain('Telemetry: off (VENDURE_DISABLE_TELEMETRY)');

        // A link made before attribution, or by another machine, sent no installation ID.
        fs.writeJsonSync(getProjectLinkManifestPath(root), {
            ...localManifest,
            link: { ...localManifest.link, id: OTHER_LINK_ID },
        });
        const other = testDependencies(root, fetchMock);
        expect(await statusOf(other)).toBe(0);
        expect(other.messages.join('\n')).toContain('Telemetry: not attributed');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('uses explicit staging origins for status when the manifest has no Console metadata', async () => {
        const root = vendureProject();
        fs.ensureDirSync(path.dirname(getProjectLinkManifestPath(root)));
        fs.writeJsonSync(getProjectLinkManifestPath(root), manifest);
        const test = testDependencies(root, vi.fn() as unknown as typeof fetch, {
            env: {
                VENDURE_CONSOLE_APP_URL: STAGING_CONSOLE.appOrigin,
                VENDURE_CONSOLE_API_URL: STAGING_CONSOLE.apiOrigin,
            },
        });

        expect(await statusOf(test)).toBe(0);
        expect(test.messages.join('\n')).toContain(`Console: ${STAGING_CONSOLE.appOrigin}`);
    });

    it('unlinks only the local manifest after explicit confirmation', async () => {
        const root = vendureProject();
        const manifestPath = getProjectLinkManifestPath(root);
        const siblingPath = path.join(path.dirname(manifestPath), 'credentials.json');
        fs.ensureDirSync(path.dirname(manifestPath));
        fs.writeJsonSync(manifestPath, manifest);
        fs.writeFileSync(siblingPath, 'machine-local');
        const fetchMock = vi.fn() as unknown as typeof fetch;
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('unlink', { force: true }, test.dependencies)).toBe(0);
        expect(fs.existsSync(manifestPath)).toBe(false);
        expect(fs.readFileSync(siblingPath, 'utf8')).toBe('machine-local');
        expect(fs.existsSync(path.dirname(manifestPath))).toBe(true);
        // This link attributed no telemetry, so Console is not asked.
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('tells Console to drop the telemetry attribution on unlink', async () => {
        const root = linkedWithAttribution();
        const fetchMock = sequenceFetch(new Response(null, { status: 204 }));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('unlink', { force: true }, test.dependencies)).toBe(0);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(
            `http://localhost:3001/v1/projects/${PROJECT_ID}/link/telemetry-installations/${INSTALLATION_ID}`,
        );
        expect(fetchMock.mock.calls[0][1]?.method).toBe('DELETE');
        expect(fetchMock.mock.calls[0][1]?.headers).toEqual({
            Authorization: `Bearer ${STORED_ACCESS_TOKEN}`,
        });
        expect(test.messages).toContain(
            'Telemetry from this installation is no longer attributed to Console Project Storefront.',
        );
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
        expect(fs.existsSync(path.join(root, '.vendure', 'telemetry-attribution.json'))).toBe(false);
    });

    it('still unlinks locally and warns when Console cannot drop the attribution', async () => {
        const root = linkedWithAttribution();
        const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
        const test = testDependencies(root, fetchMock);

        expect(await runExitCode('unlink', { force: true }, test.dependencies)).toBe(0);

        expect(test.messages.join('\n')).toContain(
            'Could not tell Vendure Console to stop attributing telemetry to Storefront',
        );
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
        expect(fs.existsSync(path.join(root, '.vendure', 'telemetry-attribution.json'))).toBe(false);
    });

    it('returns an interrupt exit code and leaves no partial manifest', async () => {
        const root = vendureProject();
        const externalAbort = new AbortController();
        const test = testDependencies(
            root,
            sequenceFetch(
                jsonResponse(
                    projectList([
                        { id: PROJECT_ID, name: 'Storefront' },
                        { id: OTHER_PROJECT_ID, name: 'Wholesale' },
                    ]),
                ),
            ),
            {
                signal: externalAbort.signal,
                isNonInteractive: () => false,
                select: () => {
                    externalAbort.abort();
                    return Promise.resolve(undefined);
                },
            },
        );

        expect(await runExitCode('link', {}, test.dependencies)).toBe(130);
        expect(fs.existsSync(getProjectLinkManifestPath(root))).toBe(false);
        expect(test.messages.join('\n')).toContain('No Project Link Manifest was changed');
    });
});

/**
 * Dependencies for one run. The CLI login lives in a temporary config
 * directory and holds a login for the run's Console API, scoped to the Acme
 * organization.
 */
/** Runs `vendure console status`, and records what it shows a person among the messages. */
async function statusOf(test: ReturnType<typeof testDependencies>): Promise<number> {
    const status = readConsoleStatus(
        resolveConsoleProjectRoot(test.dependencies.cwd ?? process.cwd()),
        test.dependencies.env ?? {},
    );
    if (status.kind === 'invalid') {
        return 1;
    }
    test.messages.push(renderStatus(statusOutput(status)));
    return 0;
}

function testDependencies(
    root: string,
    fetchImplementation: typeof fetch,
    overrides: Partial<ConsoleCommandDependencies> = {},
): {
    dependencies: Partial<ConsoleCommandDependencies>;
    messages: string[];
    urls: string[];
} {
    const messages: string[] = [];
    const urls: string[] = [];
    const env: NodeJS.ProcessEnv = {
        ...(overrides.env ?? {
            VENDURE_CLI_NON_INTERACTIVE: 'true',
            VENDURE_CONSOLE_APP_URL: 'http://localhost:3000',
            VENDURE_CONSOLE_API_URL: 'http://localhost:3001',
        }),
        VENDURE_CLI_CONFIG_DIR: createCliConfigDir(temporaryDirectories),
    };
    storeLogin(env, env.VENDURE_CONSOLE_API_URL?.trim() || 'https://api.vendure.io');
    const reporter: ConsoleReporter = {
        error: message => messages.push(message),
        info: message => messages.push(message),
        success: message => messages.push(message),
        warn: message => messages.push(message),
        url: value => urls.push(value),
    };
    return {
        dependencies: {
            cwd: root,
            fetch: withSingleAccount(fetchImplementation),
            isNonInteractive: () => true,
            now: () => NOW,
            openUrl: () => Promise.resolve(),
            prompt: () => Promise.resolve(true),
            select: () => Promise.resolve(undefined),
            reporter,
            ...overrides,
            env,
        },
        messages,
        urls,
    };
}

const LOCAL_CONSOLE_ENV = {
    VENDURE_CLI_NON_INTERACTIVE: 'true',
    VENDURE_CONSOLE_APP_URL: LOCAL_CONSOLE.appOrigin,
    VENDURE_CONSOLE_API_URL: LOCAL_CONSOLE.apiOrigin,
};

/** A project whose link attributed `INSTALLATION_ID`. */
function linkedWithAttribution(): string {
    const root = vendureProject();
    fs.outputJsonSync(getProjectLinkManifestPath(root), localManifest);
    fs.outputJsonSync(path.join(root, '.vendure', 'telemetry-attribution.json'), {
        linkId: localManifest.link.id,
        installationId: INSTALLATION_ID,
    });
    return root;
}

/** A project linked to the Previous Project, whose link attributed `INSTALLATION_ID`. */
function previouslyLinkedWithAttribution(): string {
    const root = vendureProject();
    fs.outputJsonSync(getProjectLinkManifestPath(root), {
        ...localManifest,
        project: { id: OTHER_PROJECT_ID, name: 'Previous' },
        link: { ...localManifest.link, id: OTHER_LINK_ID },
    });
    fs.outputJsonSync(path.join(root, '.vendure', 'telemetry-attribution.json'), {
        linkId: OTHER_LINK_ID,
        installationId: INSTALLATION_ID,
    });
    fs.outputFileSync(path.join(root, '.vendure', '.installation-id'), INSTALLATION_ID);
    return root;
}

function jsonResponse(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function sequenceFetch(...responses: Response[]): Mock<typeof fetch> {
    const fetchMock = vi.fn<typeof fetch>();
    for (const response of responses) {
        fetchMock.mockResolvedValueOnce(response);
    }
    return fetchMock;
}

function vendureProject(): string {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-console-command-')));
    temporaryDirectories.push(root);
    fs.writeJsonSync(path.join(root, 'package.json'), {
        dependencies: { '@vendure/core': '3.7.2' },
    });
    return root;
}

function vendureMonorepo(options: { gitignore?: string } = {}): { workspace: string; project: string } {
    const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-console-monorepo-')));
    temporaryDirectories.push(workspace);
    fs.ensureDirSync(path.join(workspace, '.git'));
    fs.writeJsonSync(path.join(workspace, 'package.json'), { private: true });
    if (options.gitignore !== undefined) {
        fs.writeFileSync(path.join(workspace, '.gitignore'), options.gitignore);
    }
    const project = path.join(workspace, 'apps', 'vendure');
    fs.ensureDirSync(project);
    fs.writeJsonSync(path.join(project, 'package.json'), {
        dependencies: { '@vendure/core': '3.7.2' },
    });
    return { workspace, project: fs.realpathSync(project) };
}
