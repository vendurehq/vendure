import { CommandNeed, InputNeed, PersonNeed } from '@vendure/common/lib/command';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

import {
    NotLoggedInError,
    SessionRefreshUnavailableError,
    SessionRejectedError,
} from '../../auth/auth-errors.js';
import { AuthOptions } from '../../auth/auth-options.js';
import {
    getAccessToken,
    listOrganizations,
    loginWithDevice,
    readAuthStatus,
    refreshAccessToken,
    scopeStoredLogin,
} from '../../auth/auth-session.js';
import { StoredOrganization } from '../../auth/auth-store.js';
import {
    AuthOrganization,
    ConsoleTokenRefusedError,
    OrganizationNotFoundError,
    describeOrganizations,
    fetchOrganizations,
} from '../../auth/console-api.js';
import {
    CredentialSource,
    credentialNeed,
    findCredential,
    matchesOrganization,
} from '../../auth/credential.js';
import { CliCommandExit } from '../../shared/cli-command-exit.js';
import { isCliMadeError } from '../../shared/cli-made-error.js';

import { ConsoleCliError } from './console-cli-error.js';
import {
    ConsoleLinkContext,
    ConsoleLinkOutcome,
    ConsoleSession,
    ConsoleSessionUnavailableReason,
    RegisteredConsoleLinkHook,
} from './console-link-hook.js';
import {
    assertTrustedConsoleUrl,
    ConsoleOrigins,
    DEFAULT_CONSOLE_API_URL,
    DEFAULT_CONSOLE_URL,
    officialConsoleEnvironment,
    officialConsoleUrlForApi,
    trustedConsoleOrigins,
} from './console-origins.js';
import { ConsoleReporter } from './console-reporter.js';
import { ConsoleCommandResult, ConsoleLinkResultContribution, missingInputToNeed } from './console-result.js';
import { consolePersonSteps } from './console.errors.js';
import { ensureProjectLinkGitignore } from './project-link-gitignore.js';
import {
    ManifestReadResult,
    PROJECT_LINK_MANIFEST_RELATIVE_PATH,
    ProjectLinkManifest,
    parseProjectLinkManifest,
    readProjectLinkManifest,
    removeProjectLinkManifest,
    resolveConsoleProjectRoot,
    withConsoleOrigins,
    writeProjectLinkManifestAtomic,
} from './project-link-manifest.js';
import { nonEmptyString, objectValue, uuid } from './project-link-validation.js';
import {
    TelemetryAttribution,
    ensureTelemetryInstallationId,
    isTelemetryDisabled,
    readTelemetryAttribution,
    removeTelemetryAttribution,
    writeTelemetryAttribution,
} from './telemetry-attribution.js';

const PROJECTS_PATH = '/v1/projects';
const REQUEST_TIMEOUT_MS = 10_000;
/** The project list grows with the account, so the cap is wider than one manifest needs. */
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DOCS_MCP_URL = 'https://docs.vendure.io/mcp';

export interface ConsoleCommandOptions {
    /** The Vendure project directory. Without it, the project is found from the working directory. */
    project?: string;
    /**
     * The caller gave the consent for this change: `replaceLink` for a link that replaces another,
     * `removeLink` for an unlink. The host asks for it before the command runs.
     */
    force?: boolean;
    /**
     * Whether `consoleProject` names the Project of a valid link, as the command found it before the run.
     * Given, the link does not look the Project up again.
     */
    linked?: LinkedProject;
    /**
     * The manifest the caller consented to a change of, by {@link manifestIdentity}. A link or unlink
     * that finds another one refuses with `console.link-changed`.
     */
    expected?: string;
    /** The organization to link a project of: its Account identifier or its name. */
    organization?: string;
    /** The Console Project to link: its id or its slug. Replaces the project prompt. */
    consoleProject?: string;
}

export interface ConsoleCommandDependencies {
    cwd: string;
    env: NodeJS.ProcessEnv;
    fetch: typeof globalThis.fetch;
    /**
     * Plugin hooks to run once a link has been written. Defaults to the ones
     * the host collected from the loaded plugins.
     */
    hooks: readonly RegisteredConsoleLinkHook[];
    isNonInteractive: () => boolean;
    now: () => number;
    openUrl: (url: string) => Promise<void>;
    prompt: (message: string) => Promise<boolean | undefined>;
    /** Asks the user to choose one value. Resolves `undefined` when the prompt was cancelled. */
    select: (
        message: string,
        choices: Array<{ value: string; label: string }>,
    ) => Promise<string | undefined>;
    reporter: ConsoleReporter;
    /** `json` when no person reads the output, so hooks and messages give no raw errors. */
    outputMode: 'human' | 'json';
    signal?: AbortSignal;
}

interface ConsoleEndpoints {
    apiUrl: string;
    consoleUrl: string;
}

/** An active Console Project of the signed-in organization. */
interface ConsoleProject {
    id: string;
    name: string;
    /** The Project's URL name in Console, when Console sends one. */
    slug?: string;
}

/** The CLI login a command uses, matched to the Console it calls. */
interface ConsoleLogin {
    auth: AuthOptions;
    accessToken: string;
    /** `environment` for `VENDURE_CLOUD_TOKEN`, which cannot be renewed or given to plugin hooks. */
    source: CredentialSource;
    /**
     * Do not renew on a 401: the stored login has moved on to another account since this token was
     * read, so a renewal would return that account's token.
     */
    noRenewal?: boolean;
}

/**
 * The credential a command can use without signing in: the stored CLI login,
 * or else `VENDURE_CLOUD_TOKEN`. `login` is absent when neither is there, and
 * `refusal` then says why the stored login could not be used, if there is one.
 */
interface StoredLogin {
    login?: ConsoleLogin;
    refusal?: Error;
}

class ConsoleRequestError extends ConsoleCliError {
    constructor(
        message: string,
        readonly httpStatus?: number,
    ) {
        super(message);
        this.name = 'ConsoleRequestError';
    }
}

class CommandInterruptedError extends Error {
    constructor() {
        super('The Console command was interrupted.');
        this.name = 'CommandInterruptedError';
    }
}

/**
 * A refusal the CLI words itself because an input it was given names nothing
 * it can link. Unlike other errors, `--json` reports it: an `incomplete` result
 * with the input to change and the next steps. The next steps hold no option
 * values, only what Console returned and the flags to use.
 */
class ConsoleInputError extends ConsoleCliError {
    constructor(
        message: string,
        readonly need: CommandNeed,
        readonly nextSteps: string[],
    ) {
        super(message);
        this.name = 'ConsoleInputError';
    }
}

/**
 * A step only a person can take in Vendure Console, in a browser, as the error that stops the link.
 * The link finishes when it runs again.
 */
function personStepError(need: PersonNeed, message: string): ConsoleInputError {
    return new ConsoleInputError(message, need, []);
}

/** The `input` need for `--console-project`, the Console Project to link. */
function consoleProjectNeed(projects?: Array<{ id: string; slug?: string }>): InputNeed {
    const choices = projects?.map(project => project.slug ?? project.id);
    return {
        kind: 'input',
        field: 'consoleProject',
        description: 'The Console Project to link, by its id or slug',
        ...(choices?.length ? { choices } : {}),
    };
}

/** Vendure Console refused `VENDURE_CLOUD_TOKEN`, which the CLI cannot renew. */
function environmentTokenRefused(): ConsoleInputError {
    return new ConsoleInputError(
        'Vendure Console did not accept VENDURE_CLOUD_TOKEN. Check that the key is valid and has not ' +
            'expired, or unset it to use the stored CLI login.',
        credentialNeed(),
        [`Set VENDURE_CLOUD_TOKEN to a valid key, or unset it. ${loginNextStep()}`],
    );
}

/**
 * How to get a credential without a terminal, then `rerun`: sign a person in with the two-step
 * login, or set `VENDURE_CLOUD_TOKEN`.
 */
function loginNextStep(organization?: string, rerun = 'this command'): string {
    const login = organization
        ? `vendure auth login --json --organization ${JSON.stringify(organization)}`
        : 'vendure auth login --json';
    return (
        `Run ${login}, give the person the URL and code, and run vendure auth wait. ` +
        `Or set VENDURE_CLOUD_TOKEN. Then run ${rerun} again.`
    );
}

/** Whether `--console-project` names the Project of a valid link, or the CLI cannot tell. */
export type LinkedProject = 'same' | 'different' | 'unknown';

/** What a `vendure console` action did: its exit code, and the result the command reports. */
export interface ConsoleRun {
    exitCode: number;
    result: ConsoleCommandResult;
    /** The manifest the link wrote or reused, when there is one. */
    manifest?: ProjectLinkManifest;
    /** What stopped the run, worded for the caller. Never a credential. */
    failure?: string;
    /** The message of the need that stopped the run, which the need itself says again. */
    needMessage?: string;
    /** For an unlink: whether it removed a manifest. */
    removed?: boolean;
    /** The manifest was no longer the one the caller consented to a change of. Nothing changed. */
    changed?: boolean;
    /** The run was cancelled. */
    interrupted?: boolean;
}

/**
 * Runs `vendure console link` or `unlink`. The host owns cancellation and the output:
 * `dependencies.signal` stops the run, and the result is returned rather than printed.
 */
export async function runConsole(
    action: 'link' | 'unlink',
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
): Promise<ConsoleRun> {
    const abortController = new AbortController();
    const externalSignal = dependencies.signal;
    const onExternalAbort = () => abortController.abort();
    if (externalSignal?.aborted) {
        abortController.abort();
    } else {
        externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    }

    const state: ConsoleCommandState = {
        result: {
            schemaVersion: 1,
            operation: `console.${action}`,
            outcome: 'failed',
            data: { plugins: Object.create(null) },
            needs: [],
            nextSteps: [],
        },
    };
    const done = (exitCode: number, interrupted = false): ConsoleRun => ({
        exitCode,
        result: state.result,
        ...(state.manifest ? { manifest: state.manifest } : {}),
        ...(state.failure ? { failure: state.failure } : {}),
        ...(state.needMessage ? { needMessage: state.needMessage } : {}),
        ...(state.removed !== undefined ? { removed: state.removed } : {}),
        ...(state.changed ? { changed: true } : {}),
        ...(interrupted ? { interrupted } : {}),
    });
    try {
        const code = await runConsoleCommand(action, options, dependencies, abortController.signal, state);
        if (state.setupIncomplete) {
            return done(1);
        }
        if (code === 0) {
            state.result.outcome = state.outcome ?? 'unlinked';
        }
        return done(code);
    } catch (error) {
        const interrupted = abortController.signal.aborted || error instanceof CommandInterruptedError;
        return done(reportConsoleCommandError(error, interrupted, dependencies, state), interrupted);
    } finally {
        externalSignal?.removeEventListener('abort', onExternalAbort);
    }
}

/** What `plan()` shows the caller before a change, and the consents the change needs. */
export interface ConsoleChangePreview {
    preview: Record<string, unknown>;
    requiredConsents: Array<'replaceLink' | 'removeLink'>;
    /** For a link over a valid link: whether `--console-project` names the linked Project. */
    linked?: LinkedProject;
    /**
     * The manifest the preview is of, by {@link manifestIdentity}. A run refuses to change a
     * manifest that is no longer this one.
     */
    identity?: string;
}

/**
 * Which manifest is on disk: `missing`, the link id of a valid one, or a hash of the contents of one
 * that cannot be read. A consent is given for the manifest a preview named, so a run compares this
 * with the one it reads before it replaces or removes anything.
 */
export function manifestIdentity(existing: ManifestReadResult): string {
    if (existing.kind === 'missing') {
        return 'missing';
    }
    if (existing.kind === 'valid') {
        return `link:${existing.manifest.link.id}`;
    }
    let contents = '';
    try {
        contents = fs.readFileSync(existing.path, 'utf8');
    } catch {
        // Gone or unreadable since: the hash of nothing differs from what a preview saw.
    }
    return `invalid:${createHash('sha256').update(contents).digest('hex')}`;
}

/** The manifest changed between the preview the caller consented to and the run. */
class ConsoleLinkChangedError extends ConsoleCliError {
    constructor() {
        super('The Project Link changed since it was confirmed. Run the command again.');
        this.name = 'ConsoleLinkChangedError';
    }
}

/** Refuses a run whose manifest is no longer the one its preview named. */
function assertUnchanged(existing: ManifestReadResult, options: ConsoleCommandOptions): void {
    if (options.expected !== undefined && manifestIdentity(existing) !== options.expected) {
        throw new ConsoleLinkChangedError();
    }
}

/**
 * The change `vendure console link` or `unlink` would make to the Project Link, and whether it
 * needs a consent. A link needs `replaceLink` when it would replace a valid link with another
 * Project, when the CLI cannot tell whether `--console-project` names the linked one, or when the manifest
 * cannot be read. An unlink needs `removeLink` whenever there is a manifest. A lookup of the
 * Project that fails counts as one the CLI cannot tell.
 *
 * For `plan()`, anything that stops the preview, such as a project that cannot be found, needs no
 * consent: the run reports it. With `strict`, it throws instead, so a run never takes a failed
 * preview for one that needs no consent.
 */
export async function previewConsoleChange(
    action: 'link' | 'unlink',
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
    { strict = false }: { strict?: boolean } = {},
): Promise<ConsoleChangePreview> {
    const resolved = dependencies;
    const signal = resolved.signal ?? new AbortController().signal;
    const none = (preview: Record<string, unknown> = {}): ConsoleChangePreview => ({
        preview,
        requiredConsents: [],
    });
    try {
        const projectRoot = resolveConsoleProjectRoot(resolved.cwd, options.project);
        const existing = readProjectLinkManifest(projectRoot);
        const identity = manifestIdentity(existing);
        const previewed = await (async (): Promise<ConsoleChangePreview> => {
            if (existing.kind === 'missing') {
                return none({ manifestPath: existing.path, linked: false });
            }
            const consent = action === 'link' ? 'replaceLink' : 'removeLink';
            if (existing.kind === 'invalid') {
                return {
                    preview: {
                        action:
                            action === 'link'
                                ? 'Replace the Project Link Manifest, which cannot be read'
                                : 'Remove the Project Link Manifest, which cannot be read',
                        manifestPath: existing.path,
                        reason: existing.reason,
                    },
                    requiredConsents: [consent],
                };
            }
            const current = {
                project: { id: existing.manifest.project.id, name: existing.manifest.project.name },
                account: { id: existing.manifest.account.id, name: existing.manifest.account.name },
            };
            if (action === 'unlink') {
                return {
                    preview: { action: 'Remove the Project Link', manifestPath: existing.path, current },
                    requiredConsents: [consent],
                };
            }
            const requested = options.consoleProject?.trim() || undefined;
            if (!requested) {
                return {
                    ...none({ action: 'Repair the Project Link', manifestPath: existing.path, current }),
                    linked: 'same',
                };
            }
            const organization = options.organization?.trim() || undefined;
            const endpoints = resolveConsoleEndpoints(resolved.env, existing.manifest.console);
            let linked: LinkedProject;
            try {
                linked = await namesLinkedProject(
                    requested,
                    organization,
                    existing.manifest,
                    endpoints,
                    resolved,
                    signal,
                );
            } catch (error) {
                // A Project the account does not have is the caller's input to fix, not a link to
                // consent to: the run reports it, with the Projects to choose from.
                if (
                    signal.aborted ||
                    error instanceof CommandInterruptedError ||
                    error instanceof ConsoleInputError
                ) {
                    throw error;
                }
                // A lookup that failed cannot show that the link stays, so the link needs the consent,
                // as when the CLI cannot tell. The run reports what the lookup found, if it fails again.
                linked = 'unknown';
            }
            if (linked === 'same') {
                return {
                    ...none({ action: 'Repair the Project Link', manifestPath: existing.path, current }),
                    linked,
                };
            }
            return {
                preview: {
                    action:
                        linked === 'different'
                            ? 'Replace the Project Link with another Console Project'
                            : 'Replace the Project Link. The CLI could not check whether --console-project names the linked Project',
                    manifestPath: existing.path,
                    current,
                    requested: { consoleProject: requested, ...(organization ? { organization } : {}) },
                },
                requiredConsents: [consent],
                linked,
            };
        })();
        return { ...previewed, identity };
    } catch (error) {
        if (strict) {
            throw error;
        }
        return none();
    }
}

/**
 * How a run reports an error it caught outside the engine, such as a failed preview: an input it
 * can name as a need, a cancellation, or a message: the error's own when the CLI wrote it or a
 * person reads it, and otherwise a general one.
 */
export function describeConsoleError(
    error: unknown,
    outputMode: ConsoleCommandDependencies['outputMode'],
    signal?: AbortSignal,
):
    | { kind: 'need'; need: CommandNeed; message: string; nextSteps: string[] }
    | { kind: 'interrupted' }
    | { kind: 'failed'; message: string } {
    if (signal?.aborted || error instanceof CommandInterruptedError) {
        return { kind: 'interrupted' };
    }
    if (error instanceof ConsoleInputError) {
        return { kind: 'need', need: error.need, message: error.message, nextSteps: error.nextSteps };
    }
    return { kind: 'failed', message: reportableMessage(error, outputMode) };
}

/**
 * The message to report for `error`: its own when the CLI wrote it, or when a person reads the
 * output. Otherwise, such as for a library error without a person, a general one, as 3.x reported
 * under `--json`.
 */
function reportableMessage(error: unknown, outputMode: ConsoleCommandDependencies['outputMode']): string {
    if (outputMode === 'json' && !isCliMadeError(error)) {
        return 'The Console command failed.';
    }
    return error instanceof Error ? error.message : String(error);
}

/** Reports a failure, with a message from {@link reportableMessage}: the command returns it as a coded error. */
function reportConsoleCommandError(
    error: unknown,
    interrupted: boolean,
    dependencies: ConsoleCommandDependencies,
    state: ConsoleCommandState,
): number {
    const { reporter } = dependencies;
    if (error instanceof ConsoleInputError && !interrupted) {
        state.result.outcome = 'incomplete';
        state.result.needs.push(error.need);
        state.result.nextSteps.push(...error.nextSteps);
        state.needMessage = error.message;
        reporter.error(error.message);
        error.nextSteps.forEach(step => reporter.info(step));
        return 1;
    }
    state.result.outcome = 'failed';
    state.result.nextSteps.push('Check the Console configuration and rerun vendure console link.');
    if (interrupted) {
        reporter.warn(
            // An interrupt after the manifest was written stopped setup, not the link.
            state.manifestPath && state.outcome
                ? `Console command interrupted. ${linkUnfinished(state.outcome, state.manifestPath)}`
                : 'Console command interrupted. No Project Link Manifest was changed.',
        );
        return 130;
    }
    if (error instanceof CliCommandExit) {
        return error.exitCode || 1;
    }
    if (error instanceof ConsoleLinkChangedError) {
        state.changed = true;
    }
    state.failure = reportableMessage(error, dependencies.outputMode);
    reporter.error(state.failure);
    return 1;
}

/**
 * What the run has already done, for messages that would otherwise overstate
 * how much an interrupt took back.
 */
interface ConsoleCommandState {
    result: ConsoleCommandResult;
    /** The manifest the link wrote or reused. */
    manifest?: ProjectLinkManifest;
    /** What stopped the run, for the coded error the command returns. Never a credential. */
    failure?: string;
    /** The message of the need that stopped the run, which the need itself says again. */
    needMessage?: string;
    /** For an unlink: whether it removed a manifest. */
    removed?: boolean;
    changed?: boolean;
    setupIncomplete?: boolean;
    /** Set once the Project Link Manifest is on disk, written or reused. */
    manifestPath?: string;
    outcome?: ConsoleLinkOutcome;
}

async function runConsoleCommand(
    action: 'link' | 'unlink',
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
    state: ConsoleCommandState,
): Promise<number> {
    assertNoRemovedConsoleEnvironment(dependencies.env);

    const projectRoot = resolveConsoleProjectRoot(dependencies.cwd, options.project);
    if (action === 'unlink') {
        return unlink(projectRoot, options, dependencies, signal, state);
    }
    return link(projectRoot, options, dependencies, signal, state);
}

/** Refuses the variables that earlier prereleases read, so a script that sets them hears about it. */
export function assertNoRemovedConsoleEnvironment(env: NodeJS.ProcessEnv): void {
    const replacements = [
        ['VENDURE_CONSOLE_LINK_URL', 'VENDURE_CONSOLE_APP_URL'],
        ['VENDURE_CONSOLE_LINK_API_URL', 'VENDURE_CONSOLE_API_URL'],
    ] as const;
    const messages = replacements
        .filter(([removed]) => env[removed] !== undefined)
        .map(([removed, replacement]) => `${removed} is no longer supported. Use ${replacement} instead.`);
    if (messages.length > 0) {
        throw new ConsoleCliError(messages.join('\n'));
    }
}

export function resolveConsoleEndpoints(
    env: NodeJS.ProcessEnv,
    manifestConsole?: ConsoleOrigins,
): ConsoleEndpoints {
    const apiOverride = env.VENDURE_CONSOLE_API_URL?.trim() || undefined;
    const appOverride = env.VENDURE_CONSOLE_APP_URL?.trim() || undefined;
    const consoleOverride = appOverride || (apiOverride && officialConsoleUrlForApi(apiOverride));
    if (Boolean(consoleOverride) !== Boolean(apiOverride)) {
        const [present, missing] = apiOverride
            ? ['VENDURE_CONSOLE_API_URL', 'VENDURE_CONSOLE_APP_URL']
            : ['VENDURE_CONSOLE_APP_URL', 'VENDURE_CONSOLE_API_URL'];
        if (apiOverride) {
            assertTrustedConsoleUrl(apiOverride, present, 'apiUrl');
        } else if (appOverride) {
            assertTrustedConsoleUrl(appOverride, present, 'consoleUrl');
        }
        throw new ConsoleCliError(
            `${present} is set, but ${missing} is not set. Set ${missing} too, or unset ${present} to use the linked Console or production default.`,
        );
    }
    const configured =
        consoleOverride && apiOverride
            ? trustedConsoleOrigins(
                  { appOrigin: consoleOverride, apiOrigin: apiOverride },
                  { app: 'VENDURE_CONSOLE_APP_URL', api: 'VENDURE_CONSOLE_API_URL' },
              )
            : undefined;
    if (
        configured &&
        manifestConsole &&
        (configured.appOrigin !== manifestConsole.appOrigin ||
            configured.apiOrigin !== manifestConsole.apiOrigin)
    ) {
        const setVariables = [
            appOverride && 'VENDURE_CONSOLE_APP_URL',
            apiOverride && 'VENDURE_CONSOLE_API_URL',
        ].filter(Boolean);
        throw new ConsoleCliError(
            [
                'The configured Console conflicts with the Project Link Manifest.',
                `Manifest Console: ${manifestConsole.appOrigin} (API: ${manifestConsole.apiOrigin})`,
                `Environment Console: ${configured.appOrigin} (API: ${configured.apiOrigin})`,
                `Unset ${setVariables.join(' and ')} to use the linked Console.`,
            ].join('\n'),
        );
    }
    const resolved = configured ??
        manifestConsole ?? {
            appOrigin: DEFAULT_CONSOLE_URL,
            apiOrigin: DEFAULT_CONSOLE_API_URL,
        };
    return { consoleUrl: resolved.appOrigin, apiUrl: resolved.apiOrigin };
}

async function link(
    projectRoot: string,
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
    state: ConsoleCommandState,
): Promise<number> {
    const existing = readProjectLinkManifest(projectRoot);
    assertUnchanged(existing, options);
    const endpoints = resolveConsoleEndpoints(
        dependencies.env,
        existing.kind === 'valid' ? existing.manifest.console : undefined,
    );
    const requestedProject = options.consoleProject?.trim() || undefined;
    // A valid link is repaired, unless --console-project names another Project. Replacing it needs the
    // replaceLink consent, which the command asks for before the run.
    const linked =
        existing.kind !== 'valid'
            ? undefined
            : (options.linked ??
              (options.force
                  ? undefined
                  : requestedProject
                    ? await namesLinkedProject(
                          requestedProject,
                          options.organization?.trim() || undefined,
                          existing.manifest,
                          endpoints,
                          dependencies,
                          signal,
                      )
                    : 'same'));
    if (existing.kind === 'valid' && (linked === 'same' || !options.force)) {
        if (linked !== 'same') {
            const current = `${existing.manifest.project.name} (${existing.manifest.project.id}) in ${existing.manifest.account.name}`;
            throw new ConsoleCliError(
                (linked === 'different'
                    ? `This project is already linked to ${current}.`
                    : `This project is already linked to ${current}, and the CLI could not check whether ` +
                      `--console-project ${String(requestedProject)} names that Project.`) +
                    ' Replacing the link needs the replaceLink consent, which the command asks for. ' +
                    `To keep the link, pass the linked Project's id, ${existing.manifest.project.id}, as consoleProject.`,
            );
        }
        // A repeated link reuses the manifest and reruns plugin setup.
        return repair(
            projectRoot,
            existing.manifest,
            existing.path,
            endpoints,
            options,
            dependencies,
            signal,
            state,
        );
    }
    // Without a person nobody can sign in, so a missing credential is reported before anything
    // changes.
    const available = await storedLoginOrInterrupt(endpoints, options, dependencies, signal);
    if (!available.login && dependencies.isNonInteractive()) {
        state.result.outcome = 'incomplete';
        state.result.needs.push(credentialNeed());
        const requestedOrganization = options.organization?.trim();
        const subject = `${requestedOrganization ? `${requestedOrganization} for ` : ''}${endpoints.apiUrl}`;
        dependencies.reporter.error(
            !available.refusal
                ? `No CLI login${requestedOrganization ? ` for ${requestedOrganization}` : ''} for ` +
                      `${endpoints.apiUrl} is stored on this machine, and nobody is at a terminal to sign in.`
                : `${describeRefusal(available.refusal, subject)}${
                      available.refusal instanceof SessionRejectedError ? '.' : ''
                  } Nobody is at a terminal to sign in.`,
        );
        const nextStep = loginNextStep(
            requestedOrganization,
            `vendure console link --project ${JSON.stringify(projectRoot)}`,
        );
        state.result.nextSteps.push(nextStep);
        dependencies.reporter.info(nextStep);
        return 1;
    }
    if (existing.kind !== 'missing') {
        if (confirmManifestChange('replace', existing, options, dependencies) !== 'confirmed') {
            return 1;
        }
    }
    // The old account's credential, found before signing in or choosing an account can change
    // the stored login's account, so the replaced link's attribution can still be detached.
    const previousAttribution =
        existing.kind === 'valid' ? readTelemetryAttribution(projectRoot, existing.manifest) : undefined;
    const previousLogin =
        existing.kind === 'valid' && previousAttribution
            ? // A failed lookup does not stop the link; the detach then looks again and reports it.
              await storedLogin(
                  consoleAuthOptions(endpoints, dependencies, signal),
                  existing.manifest.account.id,
              ).catch(() => undefined)
            : undefined;
    const login =
        available.login ?? (await signIn(endpoints, options.organization, dependencies, signal, true));
    const stored = readAuthStatus(login.auth).organization;
    const organization = await resolveAccount(
        login,
        stored,
        options.organization,
        endpoints,
        dependencies,
        signal,
    );
    const accountName = describeOrganization(organization);
    const project = await chooseProject(
        await listProjects(endpoints, login, accountName, dependencies, signal),
        accountName,
        requestedProject,
        endpoints,
        dependencies,
    );
    // Only the replaceLink consent gets here with a valid manifest. It is detached once the Project to link is
    // known, so a run that cannot choose one changes nothing. The user leaves its
    // Project, so its attribution ends also when telemetry is off.
    if (
        existing.kind === 'valid' &&
        previousAttribution &&
        (await detachTelemetry(
            existing.manifest,
            previousAttribution,
            'replace',
            dependencies,
            signal,
            previousLogin,
        ))
    ) {
        // Console no longer attributes the old link, also when the new link does not complete.
        removeTelemetryAttribution(projectRoot);
    }

    const telemetryDisabled = isTelemetryDisabled(dependencies.env);
    const installationId = telemetryDisabled ? undefined : ensureTelemetryInstallationId(projectRoot);
    const linkedManifest = await linkProject(
        endpoints,
        login,
        project,
        accountName,
        installationId,
        dependencies,
        signal,
    );
    throwIfAborted(signal);
    const manifest = withConsoleOrigins(linkedManifest, {
        appOrigin: endpoints.consoleUrl,
        apiOrigin: endpoints.apiUrl,
    });
    const manifestPath = await writeProjectLinkManifestAtomic(projectRoot, manifest);
    state.outcome = 'linked';
    state.manifest = manifest;
    state.manifestPath = manifestPath;
    state.result.data.link = { outcome: 'linked', manifestPath };
    dependencies.reporter.success(`Linked ${manifest.project.name} to ${manifest.account.name}.`);
    dependencies.reporter.info(`Wrote ${manifestPath}`);
    reportProjectLinkGitignore(projectRoot, dependencies.reporter);
    if (installationId) {
        if (!writeTelemetryAttribution(projectRoot, { linkId: manifest.link.id, installationId })) {
            dependencies.reporter.warn(
                'Could not record the telemetry attribution in .vendure, so vendure console status and unlink do not know about it.',
            );
        }
        dependencies.reporter.info(
            `Telemetry from this installation is attributed to Console Project ${manifest.project.name}. ` +
                'Set VENDURE_DISABLE_TELEMETRY=true to turn telemetry off.',
        );
    } else {
        // A record of the replaced link is no longer of use. A failed detach printed its details.
        removeTelemetryAttribution(projectRoot);
        if (telemetryDisabled) {
            dependencies.reporter.info(
                'VENDURE_DISABLE_TELEMETRY is set, so this link does not attribute telemetry to the Console Project.',
            );
        } else {
            dependencies.reporter.warn(
                'Could not read or create a telemetry installation ID that Console accepts, so this link does not attribute telemetry to the Console Project.',
            );
        }
    }

    const code = await runConsoleLinkHooks(
        {
            projectRoot,
            manifest,
            manifestPath,
            endpoints,
            outcome: 'linked',
            ...(dependencies.hooks.some(hook => hook.requiresSession)
                ? login.source === 'environment'
                    ? { sessionUnavailable: 'environment-credential' as const }
                    : { session: hookSession(login) }
                : {}),
        },
        options,
        dependencies,
        signal,
        state,
    );
    reportCodingAssistantSetup(code, manifest, endpoints, dependencies);
    return code;
}

/**
 * The options that make the auth functions use the Console this command
 * calls. `VENDURE_CONSOLE_API_URL` is set to that Console, because a link can
 * take its Console from the manifest while the variable is unset.
 */
function consoleAuthOptions(
    endpoints: ConsoleEndpoints,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
): AuthOptions {
    return {
        env: { ...dependencies.env, VENDURE_CONSOLE_API_URL: endpoints.apiUrl },
        fetch: dependencies.fetch,
        now: dependencies.now,
        signal,
    };
}

/**
 * Returns the CLI login for this Console, the same one `vendure auth login`
 * stores. Signs in with the device flow first when this machine has no usable
 * login, or when `organization` names a different organization than the
 * stored login.
 */
async function signIn(
    endpoints: ConsoleEndpoints,
    organization: string | undefined,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
    /** The caller already found that the stored login cannot be used, so do not renew it again. */
    skipStoredLogin = false,
): Promise<ConsoleLogin> {
    const auth = consoleAuthOptions(endpoints, dependencies, signal);
    const wanted = organization?.trim() || undefined;
    try {
        // Inside the try: renewing a stored login can be interrupted too.
        const { login } = skipStoredLogin ? ({} as StoredLogin) : await storedLogin(auth, wanted);
        if (login) {
            return login;
        }
        if (dependencies.isNonInteractive()) {
            // No device flow without a person at a terminal, as for requireCredential.
            throw new ConsoleInputError(
                'No usable CLI login is stored on this machine, and nobody is at a terminal to sign in.',
                credentialNeed(),
                [loginNextStep(wanted)],
            );
        }
        await loginWithDevice({
            ...auth,
            organization: wanted,
            onDeviceAuthorization: async device => {
                dependencies.reporter.info(
                    `Sign in to Vendure Console. Confirm this code in your browser: ${device.userCode}\n` +
                        `If the browser does not open, visit ${device.verificationUriComplete}`,
                );
                try {
                    await dependencies.openUrl(device.verificationUriComplete);
                } catch {
                    // The URL is already on screen.
                }
                dependencies.reporter.info('Waiting for approval...');
            },
        });
        const accessToken = await getAccessToken(auth);
        if (!accessToken) {
            throw new NotLoggedInError();
        }
        return { auth, accessToken, source: 'stored-login' };
    } catch (error) {
        if (signal.aborted) {
            throw new CommandInterruptedError();
        }
        throw error;
    }
}

/**
 * Whether `--console-project` names the Project the manifest links. The
 * manifest holds only the Project's id, so a slug is looked up with the stored
 * login for the manifest's account. `'unknown'` when there is no such login
 * or Console sends no slug for the linked Project. A failed lookup throws, and
 * so does a value that names no active Project of the account.
 * Only `'different'`, another active Project or another account named by
 * `--organization`, or an `'unknown'`, may lead to the replaceLink consent, which replaces the link.
 */
async function namesLinkedProject(
    requested: string,
    organization: string | undefined,
    manifest: ProjectLinkManifest,
    endpoints: ConsoleEndpoints,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
): Promise<'same' | 'different' | 'unknown'> {
    if (organization && !matchesManifestAccount(organization, manifest)) {
        return 'different';
    }
    const linkedId = manifest.project.id.toLowerCase();
    const wanted = requested.toLowerCase();
    if (wanted === linkedId) {
        return 'same';
    }
    try {
        const { login } = await storedLogin(
            consoleAuthOptions(endpoints, dependencies, signal),
            manifest.account.id,
        );
        if (!login) {
            return 'unknown';
        }
        const projects = await listProjects(endpoints, login, manifest.account.name, dependencies, signal);
        const match = findProject(projects, requested);
        if (match) {
            return match.id.toLowerCase() === linkedId ? 'same' : 'different';
        }
        if (projects.find(project => project.id.toLowerCase() === linkedId)?.slug === undefined) {
            // The value may still be the linked Project's slug.
            return 'unknown';
        }
        throw projectNotFound(requested, manifest.account.name, projects);
    } catch (error) {
        if (signal.aborted || error instanceof CommandInterruptedError) {
            throw new CommandInterruptedError();
        }
        // A failed lookup is not a different Project, so it must not lead to a replacement.
        throw error;
    }
}

/** Whether `--organization` names the manifest's account, by Account identifier or name. */
function matchesManifestAccount(organization: string, manifest: ProjectLinkManifest): boolean {
    const value = organization.toLowerCase();
    return (
        manifest.account.id.toLowerCase() === value || manifest.account.name.trim().toLowerCase() === value
    );
}

/** {@link storedLogin} for the `--organization` of a link, reporting an interrupt as one. */
async function storedLoginOrInterrupt(
    endpoints: ConsoleEndpoints,
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
): Promise<StoredLogin> {
    try {
        return await storedLogin(
            consoleAuthOptions(endpoints, dependencies, signal),
            options.organization?.trim() || undefined,
        );
    } catch (error) {
        if (signal.aborted) {
            throw new CommandInterruptedError();
        }
        throw error;
    }
}

/**
 * The credential for `organization` that needs no sign-in, in the order
 * `requireCredential` uses: the stored login, renewed first when it is about to expire, or else
 * `VENDURE_CLOUD_TOKEN`. With `personOnly`, only the stored login. A renewal
 * that cannot finish, for example without a network, throws
 * {@link SessionRefreshUnavailableError} and keeps the login.
 */
async function storedLogin(
    auth: AuthOptions,
    organization: string | undefined,
    personOnly = false,
): Promise<StoredLogin> {
    const { credential, refusal } = await findCredential({ ...auth, organization, personOnly });
    return credential
        ? { login: { auth, accessToken: credential.token, source: credential.source } }
        : refusal
          ? { refusal }
          : {};
}

/**
 * Why the stored login for `subject` cannot be used, as the start of a
 * sentence. A refused refresh token means the session expired or was revoked.
 * Any other refusal carries its own reason and next step.
 */
function describeRefusal(refusal: Error, subject: string): string {
    return refusal instanceof SessionRejectedError
        ? `Your Vendure CLI session for ${subject} has expired or was revoked`
        : `Your Vendure CLI session for ${subject} can no longer be renewed: ${refusal.message}`;
}

/**
 * Settles which Customer Account the link uses when `--organization` is not
 * given. AuthKit can return a login that is already scoped to one account, so
 * a user with several accounts is asked even then, and the scoped account is
 * the first choice. Console lists only the user's own active Customer
 * Accounts, and WorkOS refuses an organization the user is not a member of.
 * With one account the login uses it. A non-interactive run keeps the scoped
 * account and says which one it used.
 */
async function resolveAccount(
    login: ConsoleLogin,
    current: StoredOrganization | null | undefined,
    requested: string | undefined,
    endpoints: ConsoleEndpoints,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
): Promise<StoredOrganization> {
    if (login.source === 'environment') {
        // VENDURE_CLOUD_TOKEN cannot be scoped to another account, so Console's project list is
        // always the token's own account. Only a token that sees one account can say which.
        const organizations = await fetchOrganizations(endpoints.apiUrl, login.accessToken, login.auth).catch(
            error => {
                throw error instanceof ConsoleTokenRefusedError ? environmentTokenRefused() : error;
            },
        );
        if (organizations.length !== 1) {
            throw new ConsoleCliError(
                organizations.length === 0
                    ? 'VENDURE_CLOUD_TOKEN has no Customer Account in Vendure Console.'
                    : `VENDURE_CLOUD_TOKEN belongs to ${organizations.length} Customer Accounts, and the CLI ` +
                          'cannot choose between them for it. Use a delegated key, which belongs to one, or ' +
                          'unset VENDURE_CLOUD_TOKEN and sign in.',
            );
        }
        const [organization] = organizations;
        const wanted = requested?.trim();
        if (wanted && !matchesOrganization(organization, wanted)) {
            throw new ConsoleCliError(
                `VENDURE_CLOUD_TOKEN belongs to ${organization.name} (${organization.customerAccountId}), ` +
                    `not ${wanted}. Leave out --organization, or unset VENDURE_CLOUD_TOKEN and sign in.`,
            );
        }
        return organization;
    }
    if (current && requested?.trim()) {
        return current;
    }
    try {
        const organizations = await listOrganizations(login.auth);
        if (current && organizations.length > 1 && dependencies.isNonInteractive()) {
            dependencies.reporter.info(
                `Your Vendure Console login belongs to several Customer Accounts. Using ${describeOrganization(current)}. ` +
                    'Run vendure console link --organization <Account identifier> to use another one.',
            );
            return current;
        }
        const organization = await chooseOrganization(organizations, current, endpoints, dependencies);
        if (current && organization.workosOrganizationId === current.workosOrganizationId) {
            return current;
        }
        await scopeStoredLogin(organization, login.auth);
        const accessToken = await getAccessToken(login.auth);
        if (!accessToken) {
            throw new NotLoggedInError();
        }
        login.accessToken = accessToken;
        return organization;
    } catch (error) {
        if (signal.aborted) {
            throw new CommandInterruptedError();
        }
        throw error;
    }
}

async function chooseOrganization(
    organizations: AuthOrganization[],
    current: StoredOrganization | null | undefined,
    endpoints: ConsoleEndpoints,
    dependencies: ConsoleCommandDependencies,
): Promise<AuthOrganization> {
    if (organizations.length === 0) {
        throw personStepError(
            {
                kind: 'person',
                code: consolePersonSteps.noAccount,
                action: 'create-account',
                summary: 'Create a Customer Account in Vendure Console, then run the link again',
                url: `${endpoints.consoleUrl}/onboarding`,
            },
            `Your Vendure Console login has no Customer Account yet. Create one at ${endpoints.consoleUrl}/onboarding, then run vendure console link again.`,
        );
    }
    if (organizations.length === 1) {
        return organizations[0];
    }
    // The scoped account comes first, so Enter keeps it.
    const isCurrent = (organization: AuthOrganization) =>
        organization.workosOrganizationId === current?.workosOrganizationId;
    const ordered = [...organizations.filter(isCurrent), ...organizations.filter(o => !isCurrent(o))];
    const choices = ordered.map(organization => ({
        value: organization.customerAccountId,
        label: `${organization.name} (${organization.customerAccountId})`,
    }));
    if (dependencies.isNonInteractive()) {
        throw new ConsoleCliError(
            'Your Vendure Console login belongs to several Customer Accounts:\n' +
                choices.map(choice => `  ${choice.label}`).join('\n') +
                '\nRun vendure console link --organization <Account identifier> to choose one.',
        );
    }
    const customerAccountId = await dependencies.select(
        'Which Vendure Console account do you want to use?',
        choices,
    );
    const chosen = ordered.find(organization => organization.customerAccountId === customerAccountId);
    if (!chosen) {
        throw new CommandInterruptedError();
    }
    return chosen;
}

function describeOrganization(organization: StoredOrganization): string {
    return organization.name ?? organization.customerAccountId ?? organization.workosOrganizationId;
}

/**
 * What a hook that requested a session receives: the CLI login's access token.
 * The refresh token stays in the login, because it is single-use and a copy
 * that a plugin spends ends the login for every other command. A hook may store
 * or reuse its session, so it is only ever a person's login, never
 * `VENDURE_CLOUD_TOKEN`.
 */
function hookSession(login: ConsoleLogin): ConsoleSession {
    if (login.source !== 'stored-login') {
        throw new ConsoleCliError('A plugin hook is never given VENDURE_CLOUD_TOKEN.');
    }
    const expiresAt = readAuthStatus(login.auth).accessTokenExpiresAt;
    return { accessToken: login.accessToken, expiresAt: expiresAt ?? (login.auth.now ?? Date.now)() };
}

async function listProjects(
    endpoints: ConsoleEndpoints,
    login: ConsoleLogin,
    accountName: string,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
): Promise<ConsoleProject[]> {
    let value: unknown;
    try {
        value = await requestWithLogin(
            `${endpoints.apiUrl}${PROJECTS_PATH}`,
            { method: 'GET' },
            login,
            dependencies,
            signal,
        );
    } catch (error) {
        if (error instanceof ConsoleRequestError && error.httpStatus === 403) {
            throw new ConsoleCliError(`Your role in ${accountName} does not allow you to see its projects.`);
        }
        throw error;
    }
    if (!Array.isArray(value)) {
        throw new ConsoleCliError('Console returned a malformed project list.');
    }
    return value
        .map(entry => objectValue(entry, 'Console returned a malformed project list.'))
        .filter(project => project.state === 'active')
        .map(project => ({
            id: uuid(project.id, 'Console returned an invalid project id.'),
            name: nonEmptyString(project.name, 'Console returned an invalid project name.'),
            ...(typeof project.slug === 'string' && project.slug ? { slug: project.slug } : {}),
        }));
}

/**
 * The project to link: the one `--console-project` names by id or slug. Without
 * it, an organization with one active project links that project. With more,
 * the user chooses, which needs a terminal.
 */
async function chooseProject(
    projects: ConsoleProject[],
    accountName: string,
    requested: string | undefined,
    endpoints: ConsoleEndpoints,
    dependencies: ConsoleCommandDependencies,
): Promise<ConsoleProject> {
    if (projects.length === 0) {
        throw personStepError(
            {
                kind: 'person',
                code: consolePersonSteps.noActiveProject,
                action: 'create-project',
                summary: `Create a Project of ${accountName} in Vendure Console, which needs no plan or trial, then run the link again`,
                url: `${endpoints.consoleUrl}/projects?create=true`,
            },
            `${accountName} has no active Project. Create one in Vendure Console at ${endpoints.consoleUrl}/projects?create=true. ` +
                'You can create it without a plan or trial. Then run vendure console link again.',
        );
    }
    if (requested) {
        const match = findProject(projects, requested);
        if (!match) {
            throw projectNotFound(requested, accountName, projects);
        }
        return match;
    }
    if (projects.length === 1) {
        return projects[0];
    }
    if (dependencies.isNonInteractive()) {
        throw new ConsoleInputError(
            `${accountName} has ${projects.length} projects.`,
            consoleProjectNeed(projects),
            [
                'Choose one with vendure console link --console-project <id|slug>, or run vendure console link ' +
                    `in a terminal:\n${describeProjects(projects)}`,
            ],
        );
    }
    const projectId = await dependencies.select(
        `Which project in ${accountName} do you want to link?`,
        projects.map(project => ({ value: project.id, label: project.name })),
    );
    const chosen = projects.find(project => project.id === projectId);
    if (!chosen) {
        throw new CommandInterruptedError();
    }
    return chosen;
}

/** The project that `--console-project` names by id or slug, ignoring case. */
function findProject(projects: ConsoleProject[], requested: string): ConsoleProject | undefined {
    const wanted = requested.toLowerCase();
    return projects.find(
        project => project.id.toLowerCase() === wanted || project.slug?.toLowerCase() === wanted,
    );
}

function projectNotFound(
    requested: string,
    accountName: string,
    projects: ConsoleProject[],
): ConsoleInputError {
    return new ConsoleInputError(
        `--console-project ${requested} is not an active project of ${accountName}, the Customer Account ` +
            'this login uses.',
        consoleProjectNeed(projects),
        [
            `Pass the id or slug of one of the projects of ${accountName} to --console-project:\n${describeProjects(projects)}`,
            'To link a project of another Customer Account, add --organization <Account identifier>.',
        ],
    );
}

function describeProjects(projects: ConsoleProject[]): string {
    return projects
        .map(project => `  ${project.name} (${project.slug ? `${project.slug}, ` : ''}${project.id})`)
        .join('\n');
}

/**
 * Links the project through Console's `POST /v1/projects/:projectId/link` and returns the manifest.
 * With `installationId`, Console attributes the telemetry of that installation to the project.
 */
async function linkProject(
    endpoints: ConsoleEndpoints,
    login: ConsoleLogin,
    project: ConsoleProject,
    accountName: string,
    installationId: string | undefined,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
): Promise<ProjectLinkManifest> {
    let value: unknown;
    try {
        value = await requestWithLogin(
            `${endpoints.apiUrl}${PROJECTS_PATH}/${encodeURIComponent(project.id)}/link`,
            installationId
                ? {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ telemetryInstallationId: installationId }),
                  }
                : { method: 'POST' },
            login,
            dependencies,
            signal,
        );
    } catch (error) {
        if (error instanceof ConsoleRequestError && error.httpStatus === 403) {
            throw new ConsoleCliError(
                `Your role in ${accountName} does not allow you to link ${project.name}.`,
            );
        }
        if (error instanceof ConsoleRequestError && error.httpStatus === 404) {
            throw new ConsoleCliError(`${project.name} is no longer an active project in ${accountName}.`);
        }
        throw error;
    }
    const manifest = parseProjectLinkManifest(value);
    if (manifest.project.id !== project.id) {
        throw new ConsoleCliError('Console returned a Project Link Manifest for a different project.');
    }
    return manifest;
}

/**
 * Sends a request with the CLI login's access token. When Console refuses the
 * token, the login is renewed once and the request is sent again.
 */
async function requestWithLogin(
    url: string,
    init: RequestInit,
    login: ConsoleLogin,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
): Promise<unknown> {
    const send = () =>
        requestJson(
            url,
            {
                ...init,
                headers: {
                    ...(init.headers as Record<string, string>),
                    Authorization: `Bearer ${login.accessToken}`,
                },
            },
            dependencies,
            signal,
        );
    try {
        return await send();
    } catch (error) {
        if (!(error instanceof ConsoleRequestError) || error.httpStatus !== 401) {
            throw error;
        }
    }
    if (login.source === 'environment') {
        throw environmentTokenRefused();
    }
    if (login.noRenewal) {
        throw new ConsoleCliError('Vendure Console did not accept the login for the replaced link.');
    }
    login.accessToken = await refreshAccessToken(login.accessToken, login.auth);
    try {
        return await send();
    } catch (error) {
        if (error instanceof ConsoleRequestError && error.httpStatus === 401) {
            throw new ConsoleCliError(
                'Vendure Console did not accept the CLI login. Run vendure auth login, then try again.',
            );
        }
        throw error;
    }
}

/** Reuses the manifest, reapplies its `.gitignore` rules, and reruns plugin setup. */
async function repair(
    projectRoot: string,
    manifest: ProjectLinkManifest,
    manifestPath: string,
    endpoints: ConsoleEndpoints,
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
    state: ConsoleCommandState,
): Promise<number> {
    const currentManifest = withConsoleOrigins(manifest, {
        appOrigin: endpoints.consoleUrl,
        apiOrigin: endpoints.apiUrl,
    });
    const upgraded = manifest.console == null;
    if (upgraded) {
        await writeProjectLinkManifestAtomic(projectRoot, currentManifest);
    }
    state.outcome = 'repaired';
    state.manifest = currentManifest;
    state.manifestPath = manifestPath;
    state.result.data.link = { outcome: 'repaired', manifestPath };
    dependencies.reporter.success(
        `Already linked to ${currentManifest.project.name} in ${currentManifest.account.name}.`,
    );
    dependencies.reporter.info(
        `${upgraded ? 'Updated' : 'Kept'} ${manifestPath}. To link this project to a different Console Project, run vendure console link --console-project <id|slug>.`,
    );
    reportProjectLinkGitignore(projectRoot, dependencies.reporter);
    if (!(await confirmRepair(currentManifest, options, dependencies))) {
        return 0;
    }
    const { session, sessionUnavailable } = dependencies.hooks.some(hook => hook.requiresSession)
        ? await repairSession(currentManifest, endpoints, options, dependencies, signal)
        : {};

    const code = await runConsoleLinkHooks(
        {
            projectRoot,
            manifest: currentManifest,
            manifestPath,
            endpoints,
            outcome: 'repaired',
            session,
            sessionUnavailable,
        },
        options,
        dependencies,
        signal,
        state,
    );
    reportCodingAssistantSetup(code, currentManifest, endpoints, dependencies);
    return code;
}

/**
 * The next step after a link: the docs MCP. Console decides at access time who
 * gets the development workflows, so the CLI only points to the setup. Only for a person at a
 * terminal.
 */
function reportCodingAssistantSetup(
    code: number,
    manifest: ProjectLinkManifest,
    endpoints: ConsoleEndpoints,
    dependencies: ConsoleCommandDependencies,
): void {
    if (code !== 0 || dependencies.outputMode === 'json') {
        return;
    }
    dependencies.reporter.info(
        [
            'Next: use Vendure development workflows and patterns through your coding assistant.',
            `  1. Add ${DOCS_MCP_URL} as an MCP server in your coding assistant.`,
            '  2. The first time you use a development tool, the assistant asks you to sign in with Vendure ' +
                `Console. Sign in and select the ${manifest.account.name} Account.`,
            'Linking did not configure or sign in to any coding assistant.',
            `Setup guide: ${codingAssistantGuideUrl(endpoints)}`,
        ].join('\n'),
    );
}

/**
 * The guide the Console's "Development workflows" card links. Like the card,
 * the production Console links the production docs and every other Console
 * links the staging docs.
 */
function codingAssistantGuideUrl(endpoints: ConsoleEndpoints): string {
    const host = officialConsoleEnvironment(endpoints) === 'production' ? 'docs' : 'staging.docs';
    return `https://${host}.vendure.io/how-to-use`;
}

/** The session for a repair's hooks, or why there is none. */
interface RepairSession {
    session?: ConsoleSession;
    sessionUnavailable?: ConsoleSessionUnavailableReason;
}

/**
 * The session for a repair, which asks Console nothing itself. It is the CLI
 * login for the manifest's account, or the one `--organization` names. When no
 * such login is stored, or the authentication service no longer renews it, an
 * interactive run signs in with the device flow. A failed sign-in, or a renewal
 * that cannot finish, does not stop the repair: the hooks run without a session
 * and report what they could not do.
 *
 * A login for another account is enough to tell whether the user is a member
 * of the manifest's account at all. A manifest from a cloned repository often
 * names a Project of somebody else's account, and signing in again as the same
 * user does not help with that.
 */
async function repairSession(
    manifest: ProjectLinkManifest,
    endpoints: ConsoleEndpoints,
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
): Promise<RepairSession> {
    const requested = options.organization?.trim() || undefined;
    const organization = requested ?? manifest.account.id;
    const auth = consoleAuthOptions(endpoints, dependencies, signal);
    try {
        // A hook's session is a person's login, never VENDURE_CLOUD_TOKEN.
        const { login, refusal } = await storedLogin(auth, organization, true);
        if (login) {
            return { session: hookSession(login) };
        }
        if (refusal) {
            const reason = describeRefusal(refusal, manifest.account.name);
            if (!dependencies.isNonInteractive()) {
                dependencies.reporter.info(
                    `${reason}${refusal instanceof SessionRejectedError ? '.' : ''} Signing in again.`,
                );
                return {
                    session: hookSession(await signIn(endpoints, organization, dependencies, signal, true)),
                };
            }
            dependencies.reporter.warn(
                refusal instanceof SessionRejectedError
                    ? `${reason}, so plugin setup runs without a Console session. ` +
                          'Run `vendure auth login` to sign in again.'
                    : `${reason}\nPlugin setup runs without a Console session.`,
            );
            return { sessionUnavailable: 'not-signed-in' };
        }
        const memberships = requested ? undefined : await storedLoginOrganizations(auth, signal);
        if (memberships && !memberships.some(org => isManifestAccount(org, manifest))) {
            reportInaccessibleAccount(manifest, memberships, dependencies.reporter);
            return { sessionUnavailable: 'account-inaccessible' };
        }
        if (dependencies.isNonInteractive()) {
            dependencies.reporter.warn(
                `No CLI login for ${manifest.account.name} is stored on this machine, so plugin setup runs ` +
                    'without a Console session. Run vendure console link interactively to sign in.',
            );
            return { sessionUnavailable: 'not-signed-in' };
        }
        // The person-only lookup above found nothing, so the stored lookup in `signIn` is skipped:
        // it would return VENDURE_CLOUD_TOKEN.
        return { session: hookSession(await signIn(endpoints, organization, dependencies, signal, true)) };
    } catch (error) {
        if (signal.aborted || error instanceof CommandInterruptedError) {
            throw new CommandInterruptedError();
        }
        if (error instanceof OrganizationNotFoundError && !requested) {
            reportInaccessibleAccount(manifest, error.organizations, dependencies.reporter);
            return { sessionUnavailable: 'account-inaccessible' };
        }
        if (error instanceof SessionRefreshUnavailableError) {
            dependencies.reporter.warn(
                `Could not renew your Vendure CLI session for ${manifest.account.name}: ${error.message}\n` +
                    'The stored login is kept. Try again later. Plugin setup runs without a Console session.',
            );
            return { sessionUnavailable: 'sign-in-failed' };
        }
        dependencies.reporter.warn(
            `Could not sign in to Vendure Console: ${
                error instanceof Error ? error.message : String(error)
            }\nPlugin setup runs without a Console session.`,
        );
        return { sessionUnavailable: 'sign-in-failed' };
    }
}

/**
 * The Customer Accounts of the stored login's user, or `undefined` when no
 * login is stored or Console cannot list them.
 */
async function storedLoginOrganizations(
    auth: AuthOptions,
    signal: AbortSignal,
): Promise<AuthOrganization[] | undefined> {
    if (!readAuthStatus(auth).loggedIn) {
        return undefined;
    }
    try {
        return await listOrganizations(auth);
    } catch {
        if (signal.aborted) {
            throw new CommandInterruptedError();
        }
        return undefined;
    }
}

function isManifestAccount(organization: AuthOrganization, manifest: ProjectLinkManifest): boolean {
    return organization.customerAccountId.toLowerCase() === manifest.account.id.toLowerCase();
}

/** The signed-in user is not a member of the account the manifest links to. */
function reportInaccessibleAccount(
    manifest: ProjectLinkManifest,
    organizations: AuthOrganization[],
    reporter: ConsoleReporter,
): void {
    reporter.warn(
        [
            `This project is linked to ${manifest.project.name} in the Customer Account "${manifest.account.name}", ` +
                'which your Vendure Console login cannot access.',
            organizations.length
                ? `Your Customer Accounts:\n${describeOrganizations(organizations)}`
                : 'Your login is not a member of any Customer Account.',
            'To link this project to one of your own Projects, run vendure console link --console-project <id|slug>. ' +
                `To keep this link, ask an administrator of "${manifest.account.name}" to add you to that account.`,
            'If you use another Vendure Console login for that account, run vendure auth login with it.',
            'Plugin setup runs without a Console session.',
        ].join('\n'),
    );
}

/**
 * Whether to run plugin setup against a manifest this run did not write.
 *
 * Only asked when a plugin would actually do something, because with no hooks
 * registered a repair reports the link and changes nothing. Non-interactive
 * runs proceed: the backfill this command exists to provide has to work in CI,
 * where the manifest is part of the checked-out source the operator chose to
 * run and there is nobody to ask.
 *
 * The replaceLink consent is not that answer. It links to a different Project, so it never
 * reaches here.
 */
async function confirmRepair(
    manifest: ProjectLinkManifest,
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
): Promise<boolean> {
    if (dependencies.hooks.length === 0 || dependencies.isNonInteractive()) {
        return true;
    }
    const result = await dependencies.prompt(
        `Run plugin setup for ${manifest.project.name} in ${manifest.account.name}?`,
    );
    if (result === undefined) {
        throw new CommandInterruptedError();
    }
    if (result !== true) {
        dependencies.reporter.info('No plugin setup was run.');
        return false;
    }
    return true;
}

/** What the command resolved, before it is shaped into a per-hook context. */
interface ConsoleLinkHookInputs {
    projectRoot: string;
    manifest: ProjectLinkManifest;
    manifestPath: string;
    endpoints: ConsoleEndpoints;
    outcome: ConsoleLinkOutcome;
    session?: ConsoleSession;
    sessionUnavailable?: ConsoleSessionUnavailableReason;
}

/** Runs plugin hooks in registration order and stops after the first failure. */
async function runConsoleLinkHooks(
    inputs: ConsoleLinkHookInputs,
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
    state: ConsoleCommandState,
): Promise<number> {
    for (const { pluginId, hook, requiresSession } of dependencies.hooks) {
        try {
            await hook(
                createConsoleLinkContext(
                    {
                        ...inputs,
                        session: requiresSession ? inputs.session : undefined,
                        sessionUnavailable: requiresSession ? inputs.sessionUnavailable : undefined,
                    },
                    options,
                    dependencies,
                    signal,
                    contribution => {
                        const snapshot = structuredClone(contribution);
                        state.result.data.plugins[pluginId] = snapshot.data;
                        state.result.needs.push(
                            ...(snapshot.needs ?? []),
                            ...(snapshot.missingInputs ?? []).map(missingInputToNeed),
                        );
                        state.result.nextSteps.push(...(snapshot.nextSteps ?? []));
                        if (snapshot.outcome !== 'configured') {
                            if (!state.setupIncomplete || state.result.outcome !== 'failed') {
                                state.result.outcome = snapshot.outcome;
                            }
                            state.setupIncomplete = true;
                            dependencies.reporter.error(
                                `The ${pluginId} plugin setup is ${snapshot.outcome}.`,
                            );
                            for (const step of snapshot.nextSteps ?? []) dependencies.reporter.info(step);
                        }
                    },
                ),
            );
            if (state.setupIncomplete) {
                return 1;
            }
        } catch (error) {
            // Ctrl-C during a hook is an interrupt whatever the hook threw, so
            // it is reported by the one handler that knows the exit code.
            if (signal.aborted || error instanceof CommandInterruptedError) {
                throw new CommandInterruptedError();
            }
            // The host owns this one, and it carries the exit code with it.
            // Reported whatever the code, because a hook that stops the run at
            // zero still stops every hook after it, and the exit code alone
            // does not tell the reader that some setup never ran.
            if (error instanceof CliCommandExit) {
                const stopped = `The ${pluginId} plugin stopped the run after linking.`;
                // The level follows the code the process will actually exit
                // with, so a log that reads as a failure matches one.
                if (error.exitCode === 0) {
                    dependencies.reporter.warn(stopped);
                } else {
                    dependencies.reporter.error(stopped);
                }
                dependencies.reporter.warn(linkUnfinished(inputs.outcome, inputs.manifestPath));
                throw error;
            }
            const rawDetail = error instanceof Error ? error.message : String(error);
            // A hook's error is not the CLI's to repeat when no person reads it: it can hold
            // whatever the plugin put in it.
            const detail = dependencies.outputMode === 'json' ? 'Setup did not finish.' : rawDetail;
            state.result.outcome = 'failed';
            state.result.nextSteps.push(`Rerun vendure console link to finish setup for ${pluginId}.`);
            dependencies.reporter.error(`The ${pluginId} plugin failed after linking: ${detail}`);
            dependencies.reporter.warn(linkUnfinished(inputs.outcome, inputs.manifestPath));
            return 1;
        }
    }
    return 0;
}

/** Builds an isolated context for one hook. */
function createConsoleLinkContext(
    inputs: ConsoleLinkHookInputs,
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
    contributeResult: (contribution: ConsoleLinkResultContribution) => void,
): ConsoleLinkContext {
    const isNonInteractive = dependencies.isNonInteractive();
    return {
        projectRoot: inputs.projectRoot,
        manifest: structuredClone(inputs.manifest),
        manifestPath: inputs.manifestPath,
        endpoints: {
            consoleUrl: inputs.endpoints.consoleUrl,
            apiUrl: inputs.endpoints.apiUrl,
            official: officialConsoleEnvironment(inputs.endpoints),
        },
        outcome: inputs.outcome,
        session: inputs.session ? structuredClone(inputs.session) : undefined,
        ...(inputs.sessionUnavailable ? { sessionUnavailable: inputs.sessionUnavailable } : {}),
        signal,
        reporter: dependencies.reporter,
        outputMode: dependencies.outputMode,
        // The command's input. The CLI's own decisions are `force` and the other fields above.
        options: freezeOptions(
            structuredClone(
                Object.fromEntries(
                    Object.entries({
                        project: options.project,
                        // The name a hook has read the Console Project by since 3.8.
                        consoleProject: options.consoleProject,
                        organization: options.organization,
                    }).filter(([, value]) => value !== undefined),
                ),
            ),
        ),
        contributeResult,
        confirm: message => confirmForHook(message, isNonInteractive, dependencies.prompt),
        isNonInteractive,
        force: options.force === true,
    };
}

function freezeOptions<T>(value: T): T {
    if (value && typeof value === 'object') {
        for (const child of Object.values(value)) freezeOptions(child);
        Object.freeze(value);
    }
    return value;
}

/**
 * Asks the hook's yes/no question, or refuses when there is nobody to answer.
 *
 * Without this the question goes into a pipe and the command waits for a reply
 * that cannot come. `isNonInteractive` is on the context so that a hook takes
 * the other path before it reaches here; this is what happens when one does not.
 */
function confirmForHook(
    message: string,
    isNonInteractive: boolean,
    prompt: ConsoleCommandDependencies['prompt'],
): Promise<boolean | undefined> {
    if (isNonInteractive) {
        return Promise.reject(
            new ConsoleCliError(
                'Cannot ask for confirmation in a non-interactive environment. ' +
                    'Check context.isNonInteractive before calling context.confirm.',
            ),
        );
    }
    return prompt(message);
}

function linkUnfinished(outcome: ConsoleLinkOutcome, manifestPath: string): string {
    const survived =
        outcome === 'linked'
            ? `The link succeeded and ${manifestPath} is in place.`
            : `The existing link at ${manifestPath} was not changed.`;
    return `${survived} The setup that runs after linking did not finish.`;
}

/** What `vendure console status` reads: the Project Link and where telemetry goes. */
export type ConsoleStatus =
    | { kind: 'missing'; manifestPath: string }
    | { kind: 'invalid'; manifestPath: string; reason: string }
    | {
          kind: 'valid';
          manifestPath: string;
          manifest: ProjectLinkManifest;
          consoleUrl: string;
          apiUrl: string;
          telemetry:
              | { state: 'off' }
              | { state: 'attributed'; installationId: string }
              | { state: 'not-attributed' };
      };

/** Reads the Project Link of `projectRoot`, without calling Console. */
export function readConsoleStatus(projectRoot: string, env: NodeJS.ProcessEnv): ConsoleStatus {
    const result = readProjectLinkManifest(projectRoot);
    if (result.kind === 'missing') {
        return { kind: 'missing', manifestPath: result.path };
    }
    if (result.kind === 'invalid') {
        return { kind: 'invalid', manifestPath: result.path, reason: result.reason };
    }
    const { manifest } = result;
    const endpoints = resolveConsoleEndpoints(env, manifest.console);
    const attribution = readTelemetryAttribution(projectRoot, manifest);
    return {
        kind: 'valid',
        manifestPath: result.path,
        manifest,
        consoleUrl: endpoints.consoleUrl,
        apiUrl: endpoints.apiUrl,
        telemetry: isTelemetryDisabled(env)
            ? { state: 'off' }
            : attribution
              ? { state: 'attributed', installationId: attribution.installationId }
              : { state: 'not-attributed' },
    };
}

function reportProjectLinkGitignore(projectRoot: string, reporter: ConsoleReporter): void {
    const gitignore = ensureProjectLinkGitignore(projectRoot);
    if (gitignore.kind === 'created' || gitignore.kind === 'updated') {
        reporter.info(
            `Updated ${gitignore.path} so ${PROJECT_LINK_MANIFEST_RELATIVE_PATH} can be committed and other .vendure files stay ignored.`,
        );
        return;
    }
    if (gitignore.kind === 'failed') {
        reporter.warn(
            `Could not update ${gitignore.path}: ${gitignore.reason}. Commit ${PROJECT_LINK_MANIFEST_RELATIVE_PATH} and ignore other .vendure files.`,
        );
        return;
    }
    reporter.info(
        'This file contains identity metadata only and is safe to commit. Other .vendure files stay ignored because they may contain machine-local secrets.',
    );
}

async function unlink(
    projectRoot: string,
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
    state: ConsoleCommandState,
): Promise<number> {
    const existing = readProjectLinkManifest(projectRoot);
    assertUnchanged(existing, options);
    state.removed = false;
    state.manifestPath = existing.path;
    if (existing.kind === 'missing') {
        dependencies.reporter.info(`Project is not linked. No manifest exists at ${existing.path}.`);
        return 0;
    }

    if (confirmManifestChange('remove', existing, options, dependencies) !== 'confirmed') {
        return 1;
    }
    const attribution =
        existing.kind === 'valid' ? readTelemetryAttribution(projectRoot, existing.manifest) : undefined;
    if (existing.kind === 'valid' && attribution) {
        await detachTelemetry(existing.manifest, attribution, 'unlink', dependencies, signal);
    }
    removeProjectLinkManifest(projectRoot);
    state.removed = true;
    removeTelemetryAttribution(projectRoot);
    dependencies.reporter.success(`Removed local Project Link Manifest at ${existing.path}.`);
    dependencies.reporter.info(
        'The Console Project, its Project Link and your CLI login were not changed. Run vendure auth logout to sign out.',
    );
    return 0;
}

/**
 * Asks Console to stop attributing the telemetry of this installation to the
 * linked project, and returns whether it did. A failure does not stop the
 * unlink, or the link that replaces this one. A replacement uses only a stored login for the old
 * account, so the user does not sign in to an account they are leaving.
 */
async function detachTelemetry(
    manifest: ProjectLinkManifest,
    attribution: TelemetryAttribution,
    reason: 'unlink' | 'replace',
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
    /** For a replacement, the credential for the old account, found before the link changed the login's account. */
    replacing?: StoredLogin,
): Promise<boolean> {
    try {
        const endpoints = resolveConsoleEndpoints(dependencies.env, manifest.console);
        const { login, refusal }: StoredLogin = replacing
            ? { ...replacing, login: replacing.login && { ...replacing.login, noRenewal: true } }
            : reason === 'replace' || dependencies.isNonInteractive()
              ? await storedLogin(consoleAuthOptions(endpoints, dependencies, signal), manifest.account.id)
              : { login: await signIn(endpoints, manifest.account.id, dependencies, signal) };
        if (!login) {
            throw new ConsoleCliError(
                refusal
                    ? `${describeRefusal(refusal, manifest.account.name)}${refusal instanceof SessionRejectedError ? '.' : ''}`
                    : `No CLI login for ${manifest.account.name} is stored on this machine.`,
            );
        }
        const linkUrl = `${endpoints.apiUrl}${PROJECTS_PATH}/${encodeURIComponent(manifest.project.id)}/link`;
        await requestWithLogin(
            `${linkUrl}/telemetry-installations/${encodeURIComponent(attribution.installationId)}`,
            { method: 'DELETE' },
            login,
            dependencies,
            signal,
        );
        dependencies.reporter.info(
            `Telemetry from this installation is no longer attributed to Console Project ${manifest.project.name}.`,
        );
        return true;
    } catch (error) {
        if (signal.aborted || error instanceof CommandInterruptedError) {
            throw new CommandInterruptedError();
        }
        const detail = error instanceof Error ? error.message : String(error);
        dependencies.reporter.warn(
            reason === 'replace'
                ? `Could not tell Vendure Console to stop attributing telemetry to ${manifest.project.name} ` +
                      `(project ${manifest.project.id}, installation ${attribution.installationId}): ${detail} ` +
                      'Its attribution may stay in Console until someone unlinks it there.'
                : `Could not tell Vendure Console to stop attributing telemetry to ${manifest.project.name}: ${detail} ` +
                      'Set VENDURE_DISABLE_TELEMETRY=true to turn telemetry off.',
        );
        return false;
    }
}

/**
 * Whether the caller gave the consent for this change. The host asks a person for it, or returns a
 * consent need, before the run starts, so a run without it refuses.
 */
function confirmManifestChange(
    action: 'replace' | 'remove',
    existing: Exclude<ManifestReadResult, { kind: 'missing' }>,
    options: ConsoleCommandOptions,
    dependencies: ConsoleCommandDependencies,
): 'confirmed' | 'required' {
    if (options.force) {
        return 'confirmed';
    }
    dependencies.reporter.error(
        `Refusing to ${action} ${existing.path} without the ${action === 'replace' ? 'replaceLink' : 'removeLink'} consent.`,
    );
    return 'required';
}

async function requestJson(
    url: string,
    init: RequestInit,
    dependencies: ConsoleCommandDependencies,
    signal: AbortSignal,
): Promise<unknown> {
    throwIfAborted(signal);
    const requestController = new AbortController();
    let timedOut = false;
    const onAbort = () => requestController.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(() => {
        timedOut = true;
        requestController.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
        const response = await dependencies.fetch(url, {
            ...init,
            redirect: 'error',
            signal: requestController.signal,
        });
        if (!response.ok) {
            throw new ConsoleRequestError(
                `Vendure Console API request failed with HTTP ${response.status}.`,
                response.status,
            );
        }
        if (response.status === 204) {
            return undefined;
        }
        return await readJsonBody(response, requestController.signal);
    } catch (error) {
        if (error instanceof ConsoleRequestError) {
            throw error;
        }
        if (signal.aborted) {
            throw new CommandInterruptedError();
        }
        throw new ConsoleRequestError(
            timedOut
                ? 'The Vendure Console API request timed out. Check the configured endpoint and try again.'
                : 'Could not reach the Vendure Console API. Check your connection and configured endpoint.',
        );
    } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', onAbort);
    }
}

async function readJsonBody(response: Response, signal: AbortSignal): Promise<unknown> {
    const text = await readCappedText(response, signal);
    try {
        return JSON.parse(text);
    } catch {
        throw new ConsoleRequestError('Vendure Console API returned malformed JSON.');
    }
}

async function readCappedText(response: Response, signal: AbortSignal): Promise<string> {
    if (!response.body) {
        const text = await abortable(response.text(), signal);
        if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
            throw new ConsoleRequestError('Vendure Console API response exceeded the maximum size.');
        }
        return text;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let received = 0;
    try {
        while (true) {
            if (signal.aborted) {
                throw abortError();
            }
            const { done, value } = await abortable(reader.read(), signal);
            if (done) {
                break;
            }
            received += value.byteLength;
            if (received > MAX_RESPONSE_BYTES) {
                await reader.cancel().catch(() => undefined);
                throw new ConsoleRequestError('Vendure Console API response exceeded the maximum size.');
            }
            chunks.push(decoder.decode(value, { stream: true }));
        }
        chunks.push(decoder.decode());
        return chunks.join('');
    } finally {
        reader.releaseLock();
    }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
        return Promise.reject(abortError());
    }
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            value => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            error => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

function abortError(): DOMException {
    return new DOMException('The operation was aborted.', 'AbortError');
}

function throwIfAborted(signal: AbortSignal): void {
    if (signal.aborted) {
        throw new CommandInterruptedError();
    }
}
