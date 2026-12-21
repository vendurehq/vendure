import {
    COMMAND_ENVELOPE_SCHEMA_VERSION,
    COMMAND_EXIT_CODES,
    CommandAccount,
    CommandChoice,
    CommandContext,
    CommandCredential,
    CommandDefinition,
    CommandEnvelope,
    CommandErrorBody,
    CommandErrorDefinition,
    CommandEvent,
    CommandNeed,
    CommandNotice,
    CommandOutputEvent,
    CommandSelectOptions,
    CommandTextOptions,
    ConsentNeed,
    ErrorResult,
    InputNeed,
    internalFieldsOf,
    isErrorResult,
    isFailedResult,
    isIncompleteResult,
    JSON_SCHEMA_TARGET,
    SpawnOptions,
    SpawnResult,
    StandardSchema,
} from '@vendure/common/lib/command';
import fs from 'node:fs';
import path from 'node:path';

import { INVOCATION_PATH_FIELDS } from '../shared/project-field.js';
import { ProjectRootResult, projectRootOrThrow, resolveProjectRoot } from '../shared/project-root.js';

import { consentDigest } from './digest.js';
import { hostErrors } from './host-errors.js';

/**
 * @description
 * How the host asks for one input field: the check of an answer, and what kind of field it is.
 *
 * @since 4.0.0
 */
export interface AskInputOptions {
    /**
     * The problem with an answer, or `undefined` when it is valid, so a person can correct a bad
     * answer before the command runs.
     */
    validate: (answer: string) => string | undefined;
    /** An empty answer keeps the field's default, so a choice of values offers "none". */
    optional: boolean;
    /** The field is a boolean, so the answer is "true" or "false". */
    boolean: boolean;
}

/**
 * @description
 * Asks a person. The host is given one only when a person is present at a terminal. A test passes
 * its own to `testCommand` to answer as a person would: each method resolves to the answer, or to
 * `undefined` for a cancel.
 *
 * @since 4.0.0
 */
export interface Prompter {
    /** Asks for an input field. Resolves to `undefined` when the person cancels. */
    askInput(need: InputNeed, options: AskInputOptions): Promise<string | undefined>;
    /** Shows the preview and asks whether to go ahead. */
    askConsent(need: ConsentNeed): Promise<boolean>;
    /** Asks a yes or no question for `ctx.ask`. Resolves to `undefined` when the person cancels. */
    confirm(message: string): Promise<boolean | undefined>;
    /**
     * Asks for one of `choices` for `ctx.ask`, or with `other` for a typed value. Resolves to
     * `undefined` when the person cancels.
     */
    select(
        message: string,
        choices: CommandChoice[],
        options?: CommandSelectOptions,
    ): Promise<string | undefined>;
    /** Asks for a line of text for `ctx.ask`. Resolves to `undefined` when the person cancels. */
    text(message: string, options?: CommandTextOptions): Promise<string | undefined>;
}

/**
 * @description
 * Starts a process for `ctx.spawn`.
 *
 * @since 4.0.0
 */
export type SpawnFn = (command: string, args: string[], options?: SpawnOptions) => Promise<SpawnResult>;

/**
 * @description
 * Writes a secret output value to a file that only the user can read, and returns its path.
 *
 * @since 4.0.0
 */
export type WriteSecretFn = (command: string[], field: string, value: string) => string;

export interface HostEnvironment {
    cwd: string;
    signal: AbortSignal;
    /** True when the host runs a tool call for `vendure mcp`. */
    mcp: boolean;
    /** Set only when stdin and stdout are TTYs, CI is not set, and `--json` is not used. */
    prompter?: Prompter;
    emit(event: CommandEvent): void;
    spawn: SpawnFn;
    findProjectRoot(): string | undefined;
    /**
     * Notices the host found before the run, such as an extension that failed to load. They start
     * the run's notices, and are emitted as notice events, as those of `ctx.notice` are.
     */
    notices?: CommandNotice[];
    /**
     * Finds the credential a command with `requires.auth` needs, signing a person in only when
     * `ctx.ask` is set. Resolves to the credential, which `run()` receives as `ctx.credential`, or
     * to the needs that stop the run.
     */
    requireCredential?(
        kind: 'cloud',
        ctx: CommandContext,
    ): Promise<{ credential: CommandCredential } | { needs: CommandNeed[] }>;
    /**
     * Renews a credential that `requireCredential` found, for `ctx.refreshCredential`. Resolves
     * to `undefined` when it cannot be renewed. Without it, `ctx.refreshCredential` never renews.
     */
    refreshCredential?(
        kind: 'cloud',
        credential: CommandCredential,
        ctx: CommandContext,
    ): Promise<CommandCredential | undefined>;
    /** The Console account a credential belongs to, for `ctx.account`. */
    describeAccount?(kind: 'cloud', credential: CommandCredential): CommandAccount | undefined;
    /**
     * Writes a secret output value to a file that only the user can read, and returns its
     * absolute path. Needed for a command with `secretOutputs` when no person sees the output.
     */
    writeSecret?: WriteSecretFn;
}

export interface HostResult {
    envelope: CommandEnvelope;
    exitCode: number;
    /** The validated input `run()` received, for `render()`. Present when `run()` ran. */
    input?: Record<string, unknown>;
}

function envelope(
    status: CommandEnvelope['status'],
    notices: CommandNotice[],
    rest: Partial<CommandEnvelope> = {},
): CommandEnvelope {
    return { schemaVersion: COMMAND_ENVELOPE_SCHEMA_VERSION, status, ...rest, notices };
}

/** The error part of an envelope, for a coded error and its details. */
export function errorBody(error: CommandErrorDefinition, details: unknown): CommandErrorBody {
    const fixes = error.fix?.(details);
    return {
        code: error.code,
        exit: error.exit,
        message: error.message(details),
        ...(fixes && fixes.length ? { fixes } : {}),
    };
}

/** The result of a run that ended with a coded error. */
export function errorResult(
    error: CommandErrorDefinition,
    details: unknown,
    notices: CommandNotice[] = [],
): HostResult {
    const body = errorBody(error, details);
    return { envelope: envelope('error', notices, { error: body }), exitCode: body.exit };
}

function incompleteResult(needs: CommandNeed[], notices: CommandNotice[], output?: unknown): HostResult {
    return {
        envelope: envelope('incomplete', notices, { needs, ...(output === undefined ? {} : { output }) }),
        exitCode: COMMAND_EXIT_CODES.incomplete,
    };
}

/**
 * Splits validation issues into inputs the caller left out and every other problem. An issue at
 * the top level of a field the input does not have is a missing input.
 */
function classifyIssues(
    issues: ReadonlyArray<{ message: string; path?: ReadonlyArray<PropertyKey | { key: PropertyKey }> }>,
    input: Record<string, unknown>,
): { missing: string[]; invalid: string[] } {
    const missing: string[] = [];
    const invalid: string[] = [];
    for (const issue of issues) {
        const first = issue.path?.[0];
        const field = typeof first === 'object' ? first.key : first;
        if (issue.path?.length === 1 && typeof field === 'string' && input[field] === undefined) {
            if (!missing.includes(field)) {
                missing.push(field);
            }
        } else {
            const where = issue.path?.length
                ? `${issue.path.map(p => String(typeof p === 'object' ? p.key : p)).join('.')}: `
                : '';
            invalid.push(`${where}${issue.message}`);
        }
    }
    return { missing, invalid };
}

function propertySchema(schema: StandardSchema, field: string): Record<string, any> {
    const json = schema['~standard'].jsonSchema.input({ target: JSON_SCHEMA_TARGET });
    return ((json.properties as Record<string, Record<string, any>> | undefined) ?? {})[field] ?? {};
}

function isRequired(schema: StandardSchema, field: string): boolean {
    const json = schema['~standard'].jsonSchema.input({ target: JSON_SCHEMA_TARGET });
    return Array.isArray(json.required) && (json.required as unknown[]).includes(field);
}

function coercePrompted(value: string, property: Record<string, any>): unknown {
    if (property.type === 'number' || property.type === 'integer') {
        return Number(value);
    }
    if (property.type === 'boolean') {
        return value === 'true';
    }
    if (property.type === 'array') {
        return value
            .split(',')
            .map(v => v.trim())
            .filter(Boolean);
    }
    return value;
}

/**
 * The problem the input schema finds with one answer to a prompt, or `undefined`. An empty answer
 * to an optional field keeps its default, so it is always valid. A schema that only validates
 * asynchronously is not checked here; the host validates the whole input after the prompts.
 */
function answerProblem(
    schema: StandardSchema,
    input: Record<string, unknown>,
    field: string,
    answer: string,
    optional: boolean,
): string | undefined {
    if (optional && answer === '') {
        return undefined;
    }
    const candidate = { ...input, [field]: coercePrompted(answer, propertySchema(schema, field)) };
    const result = schema['~standard'].validate(candidate);
    if (result instanceof Promise || !result.issues) {
        return undefined;
    }
    const issue = result.issues.find(({ path: issuePath }) => {
        const first = issuePath?.[0];
        return (typeof first === 'object' ? first.key : first) === field;
    });
    return issue?.message;
}

/**
 * What the host knows about the consents of one run: the values the caller gave, with the digests a
 * person agreed to added, whether `run()` is running, and whether a person declined a consent that
 * `ctx.consent` asked for.
 */
interface ConsentState {
    values: Record<string, unknown>;
    running: boolean;
    declined: boolean;
    /** The consent a person is being asked for, so that two `ctx.consent` calls never prompt at once. */
    asking: Promise<unknown>;
    /**
     * The digest each consent was first asked for in this run, by `plan()` or `ctx.consent`. A caller
     * passes one value per consent, so one consent covers one preview per run.
     */
    asked: Record<string, string>;
}

/**
 * A credential renewal in `ctx.refreshCredential` that failed for a reason that may pass, such as no
 * network. The host reports it as `auth.credential-failed`, as when finding the credential failed,
 * not as an internal error.
 */
class CredentialRenewalError extends Error {
    constructor(readonly cause: unknown) {
        super(cause instanceof Error ? cause.message : String(cause));
        this.name = 'CredentialRenewalError';
    }
}

/**
 * The need for a named consent to `preview`, or `undefined` when the command does not declare
 * `name`. Only the command's own `consents` count, not names it inherits, such as `toString`.
 */
function consentNeedFor(def: CommandDefinition, name: string, preview: unknown): ConsentNeed | undefined {
    if (!def.consents || !Object.prototype.hasOwnProperty.call(def.consents, name)) {
        return undefined;
    }
    return {
        kind: 'consent',
        consent: name,
        description: def.consents[name],
        digest: consentDigest(name, preview),
        preview,
    };
}

/** The output a `run()` result reports, if any. */
function reportedOutput(result: unknown): unknown {
    if (isErrorResult(result)) {
        return undefined;
    }
    if (isIncompleteResult(result) || isFailedResult(result)) {
        return result.output;
    }
    return result;
}

function createContext(
    def: CommandDefinition,
    env: HostEnvironment,
    notices: CommandNotice[],
    consents: ConsentState,
): CommandContext {
    const { prompter } = env;
    return {
        cwd: env.cwd,
        signal: env.signal,
        mcp: env.mcp,
        ...(prompter
            ? {
                  ask: {
                      confirm: message => prompter.confirm(message),
                      select: (message, choices, options) => prompter.select(message, choices, options),
                      text: (message, options) => prompter.text(message, options),
                  },
              }
            : {}),
        notice: (level, message) => {
            notices.push({ level, message });
            env.emit({ vendure: 'event', type: 'notice', level, message });
        },
        progress: (message, current, total) => {
            env.emit({
                vendure: 'event',
                type: 'progress',
                message,
                ...(current === undefined ? {} : { current }),
                ...(total === undefined ? {} : { total }),
            });
        },
        output: (text, stream = 'stdout') => {
            const event: CommandOutputEvent = { vendure: 'event', type: 'output', stream, text };
            env.emit(event);
        },
        event: (type, data = {}) => {
            env.emit({ ...data, vendure: 'event', type });
        },
        spawn: (command, args, options) => env.spawn(command, args, options),
        consent: async (name, preview) => {
            if (!consents.running) {
                throw new Error('ctx.consent is for run(); plan() returns requiredConsents');
            }
            const need = consentNeedFor(def, name, preview);
            if (!need) {
                throw new Error(`run() asked for the undeclared consent "${name}"`);
            }
            // A caller can give one digest per consent, so a second preview under the same name
            // could never be answered. Each such risk needs a consent of its own.
            const first = consents.asked[name];
            if (first !== undefined && first !== need.digest) {
                throw new Error(
                    `The consent "${name}" was asked for two different previews in one run. Declare a consent for each.`,
                );
            }
            consents.asked[name] = need.digest;
            if (consents.values[name] === need.digest) {
                return true;
            }
            if (!prompter) {
                return need;
            }
            // One question at a time: a call waits for the person to answer the one before. The
            // same consent for the same preview is then given already, and not asked again.
            const asked = consents.asking.then(async () => {
                if (consents.values[name] === need.digest) {
                    return true;
                }
                if (consents.declined) {
                    return false;
                }
                const agreed = await prompter.askConsent(need);
                if (agreed) {
                    // Kept, so a run the host repeats for more input is not asked again.
                    consents.values[name] = need.digest;
                } else {
                    consents.declined = true;
                }
                return agreed;
            });
            consents.asking = asked.catch(() => undefined);
            return (await asked) ? true : need;
        },
    };
}

/** The needs for missing input fields, with the computed choices of fields that declare them. */
async function inputNeeds(
    def: CommandDefinition,
    inputSchema: StandardSchema,
    fields: string[],
    ctx: CommandContext,
    input: Record<string, unknown>,
): Promise<InputNeed[]> {
    const needs: InputNeed[] = [];
    for (const field of fields) {
        const meta = def.cli?.fields?.[field];
        const property = propertySchema(inputSchema, field);
        // No choices can mean that a field they depend on is missing, such as a plugin's services
        // before the plugin is known, so an empty list is left out rather than read as "none".
        const choices = meta?.choices ? await meta.choices(ctx, input) : undefined;
        needs.push({
            kind: 'input',
            field,
            description: (property.description as string | undefined) ?? field,
            ...(meta?.secret ? { secret: true } : {}),
            ...(choices?.length ? { choices } : {}),
        });
    }
    return needs;
}

/**
 * Moves the command's secret output fields out of the output when no person sees it: each value
 * goes to a file only the user can read, and the output holds `{ secretFile }` instead. A person
 * at the terminal sees the value once, through `render()`.
 */
function protectSecrets(
    def: CommandDefinition,
    output: unknown,
    env: HostEnvironment,
    notices: CommandNotice[],
): { output: unknown } | { error: HostResult } {
    const fields = def.secretOutputs ?? [];
    if (fields.length === 0 || personSeesOutput(env) || output === null || typeof output !== 'object') {
        return { output };
    }
    const copy: Record<string, unknown> = { ...(output as Record<string, unknown>) };
    const written: string[] = [];
    for (const field of fields) {
        const value = copy[field];
        if (value === undefined || value === null) {
            continue;
        }
        let secretFile: string;
        try {
            // executeCommand refuses before run() without a writer; this keeps the function safe alone.
            if (!env.writeSecret) {
                throw new Error('this host cannot write secret files');
            }
            secretFile = env.writeSecret(
                def.path,
                field,
                typeof value === 'string' ? value : JSON.stringify(value),
            );
        } catch (e) {
            // The files already written hold secrets too, so the error names them.
            const already = written.length
                ? ` The secrets already written are in ${written.join(', ')}.`
                : '';
            return {
                error: errorResult(
                    hostErrors.internal,
                    {
                        message: `Could not keep the secret "${field}" out of the output: ${
                            e instanceof Error ? e.message : String(e)
                        }.${already}`,
                    },
                    notices,
                ),
            };
        }
        written.push(secretFile);
        copy[field] = { secretFile };
        notices.push({
            level: 'info',
            message:
                `${field} is in ${secretFile}, which only you can read. It is not in this output. ` +
                'Delete the file once you have stored the value.',
        });
    }
    return { output: copy };
}

/** Whether a person sees the output, through `render()`: only at a terminal, never over MCP. */
function personSeesOutput(env: HostEnvironment): boolean {
    return env.prompter !== undefined && !env.mcp;
}

/**
 * How many times the host runs a command whose `run()` returns input needs, asking a person for
 * them between runs, before it returns the needs instead.
 */
const MAX_RUNS = 3;

/** A coded error from `plan()` or `run()`, which the command must have declared. */
function declaredError(def: CommandDefinition, result: ErrorResult, notices: CommandNotice[]): HostResult {
    const error = def.errors?.find(e => e.code === result.code);
    if (!error) {
        return errorResult(
            hostErrors.internal,
            { message: `The command returned the undeclared error "${result.code}"` },
            notices,
        );
    }
    return errorResult(error, result.details, notices);
}

/** The message of the error that says why a project result is no project. */
function whyNoProject(result: ProjectRootResult, cwd: string): string {
    try {
        projectRootOrThrow(result, cwd);
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    return '';
}

function realpathOrSelf(dir: string): string {
    try {
        return fs.realpathSync(dir);
    } catch {
        return path.resolve(dir);
    }
}

/**
 * Runs a command to its envelope, in a fixed order that stops at the first stage with needs:
 * the inputs, then the consents that `plan()` asks for, then `run()`.
 *
 * It never prints. A person is only asked when the environment hands over a prompter. When
 * `run()` returns `incomplete` with only input needs, a person is asked for them and the command
 * runs again; `attempt` counts those runs.
 */
export async function executeCommand(
    def: CommandDefinition,
    inputGiven: Record<string, unknown>,
    hostEnv: HostEnvironment,
    attempt = 1,
): Promise<HostResult> {
    let env = hostEnv;
    let rawInput = inputGiven;
    // Set when the run moved the process into a project, so the move is undone when it ends.
    let restoreCwd: string | undefined;
    // A repeated run adds its notices to those of the first, which hold the host's.
    const notices: CommandNotice[] = attempt === 1 ? [...(env.notices ?? [])] : [];
    if (attempt === 1) {
        for (const { level, message } of env.notices ?? []) {
            env.emit({ vendure: 'event', type: 'notice', level, message });
        }
    }
    try {
        const commandName = def.path.join(' ');
        // The one place that selects the project of a command. A command with `requires.projectInput`
        // runs in the project its `project` input names, or else the project its `config` file
        // belongs to, or else the project found from the working directory: `ctx.cwd` is that
        // project's directory, and so is the process working directory while it runs, because the
        // config and the code it loads may resolve paths from it. The paths the caller gave, such as
        // `out`, stay relative to the directory the CLI was started in. A command finds no project
        // here when none is found, and `requires.project` reports that.
        //
        // Two commands select a project themselves. `vendure console` also checks the Project Link
        // Manifests above the project and offers a fix for each project found nearby, and the
        // Developer MCP server takes the exact directory of the project it serves.
        if (def.requires?.projectInput) {
            const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);
            const selected = text(rawInput.project) ?? text(rawInput.config);
            const found = resolveProjectRoot(env.cwd, {
                project: text(rawInput.project),
                config: text(rawInput.config),
            });
            if (found.kind === 'invalid' || found.kind === 'ambiguous') {
                return errorResult(
                    hostErrors.projectInvalid,
                    { message: whyNoProject(found, env.cwd) },
                    notices,
                );
            }
            if (found.kind === 'found' && found.dir !== realpathOrSelf(env.cwd)) {
                rawInput = { ...rawInput };
                for (const field of INVOCATION_PATH_FIELDS) {
                    const value = rawInput[field];
                    if (typeof value === 'string' && value.trim()) {
                        const fromStart = path.resolve(env.cwd, value);
                        // A config file that only exists relative to the project is found there.
                        const inProject = field === 'config' && !fs.existsSync(fromStart);
                        rawInput[field] =
                            inProject && fs.existsSync(path.resolve(found.dir, value)) ? value : fromStart;
                    }
                }
                if (selected !== undefined) {
                    const message = `Using the Vendure project in ${found.dir}`;
                    notices.push({ level: 'info', message });
                    env.emit({ vendure: 'event', type: 'notice', level: 'info', message });
                }
                const dir = found.dir;
                env = { ...env, cwd: dir, findProjectRoot: () => dir };
                restoreCwd = process.cwd();
                process.chdir(dir);
            }
        }
        if (def.requires?.project && !env.findProjectRoot()) {
            return errorResult(hostErrors.projectRequired, { command: commandName }, notices);
        }
        // The consents the caller gave are not input fields: they are kept for `plan()` and
        // `ctx.consent`, and taken out of the input before it is validated.
        const consentNames = Object.keys(def.consents ?? {});
        const input: Record<string, unknown> = { ...rawInput };
        const consents: ConsentState = {
            values: Object.fromEntries(consentNames.map(name => [name, input[name]])),
            running: false,
            declined: false,
            asking: Promise.resolve(),
            asked: {},
        };
        for (const name of consentNames) {
            delete input[name];
        }
        // An internal field is set only by an extension, through `next()`, never by a caller.
        for (const field of internalFieldsOf(def.cli)) {
            delete input[field];
        }
        const ctx = createContext(def, env, notices, consents);
        if (def.requires?.auth) {
            if (!env.requireCredential) {
                return errorResult(
                    hostErrors.internal,
                    { message: `"${commandName}" needs a credential, which this host cannot provide` },
                    notices,
                );
            }
            let found: { credential: CommandCredential } | { needs: CommandNeed[] };
            try {
                found = await env.requireCredential(def.requires.auth, ctx);
            } catch (e) {
                // A renewal without a network, or a denied or expired sign-in, is an ordinary
                // outcome with a fix, not an internal error.
                if (env.signal.aborted) {
                    return errorResult(hostErrors.cancelled, {}, notices);
                }
                return errorResult(
                    hostErrors.credentialFailed,
                    { message: e instanceof Error ? e.message : String(e) },
                    notices,
                );
            }
            if ('needs' in found) {
                return incompleteResult(found.needs, notices);
            }
            ctx.credential = found.credential;
            const kind = def.requires.auth;
            const account = env.describeAccount?.(kind, found.credential);
            if (account) {
                ctx.account = account;
            }
            ctx.refreshCredential = async (failedToken, refreshOptions) => {
                // The run's signal, and a sooner one, such as that of an extension's `next()`.
                const signal = refreshOptions?.signal
                    ? AbortSignal.any([env.signal, refreshOptions.signal])
                    : env.signal;
                const current = ctx.credential;
                if (!current || !env.refreshCredential) {
                    return undefined;
                }
                // The token the server refused. When another request renewed it meanwhile, the
                // renewal returns that newer token without spending the refresh token again.
                const refused = { ...current, token: failedToken ?? current.token };
                let renewed: CommandCredential | undefined;
                try {
                    renewed = await env.refreshCredential(
                        kind,
                        refused,
                        signal === env.signal ? ctx : { ...ctx, signal },
                    );
                } catch (e) {
                    throw signal.aborted ? e : new CredentialRenewalError(e);
                }
                if (renewed) {
                    ctx.credential = renewed;
                    // A renewal can change which organization the login is scoped to.
                    const renewedAccount = env.describeAccount?.(kind, renewed);
                    if (renewedAccount) {
                        ctx.account = renewedAccount;
                    } else {
                        delete ctx.account;
                    }
                }
                return renewed;
            };
        }
        const schemas = await def.schemas();

        // Stage 1: inputs. A missing required field is a need. A person is also asked for the
        // optional fields that declare `prompt: true`; without a person they keep their default.
        let parsed: Record<string, unknown>;
        const asked = new Set<string>();
        for (;;) {
            const validation = await schemas.input['~standard'].validate(input);
            let missing: string[];
            if (validation.issues) {
                const classified = classifyIssues(validation.issues, input);
                if (classified.invalid.length > 0) {
                    return errorResult(hostErrors.inputInvalid, { messages: classified.invalid }, notices);
                }
                missing = classified.missing;
            } else {
                missing = env.prompter
                    ? Object.entries(def.cli?.fields ?? {})
                          .filter(([field, meta]) => meta.prompt && input[field] === undefined)
                          .map(([field]) => field)
                          .filter(field => !asked.has(field))
                    : [];
                if (missing.length === 0) {
                    parsed = validation.value as Record<string, unknown>;
                    break;
                }
            }
            if (!env.prompter) {
                return incompleteResult(await inputNeeds(def, schemas.input, missing, ctx, input), notices);
            }
            // One field at a time, so the choices of a field see the answers before it, such as
            // the services of the plugin the person just picked.
            for (const field of missing) {
                const [need] = await inputNeeds(def, schemas.input, [field], ctx, input);
                asked.add(need.field);
                const optional = !validation.issues;
                const answer = await env.prompter.askInput(need, {
                    validate: value => answerProblem(schemas.input, input, need.field, value, optional),
                    optional,
                    boolean: propertySchema(schemas.input, need.field).type === 'boolean',
                });
                if (answer === undefined) {
                    return errorResult(hostErrors.cancelled, {}, notices);
                }
                // An empty answer to an optional field keeps its default.
                if (answer !== '' || validation.issues) {
                    input[need.field] = coercePrompted(answer, propertySchema(schemas.input, need.field));
                }
            }
        }

        // Stage 2: the preview and its consents.
        if (def.plan) {
            const { plan } = await def.plan();
            const planned = await plan(parsed, ctx);
            if (isErrorResult(planned)) {
                return declaredError(def, planned, notices);
            }
            const needs: ConsentNeed[] = [];
            for (const consent of planned.requiredConsents) {
                const need = consentNeedFor(def, consent, planned.preview);
                if (!need) {
                    return errorResult(
                        hostErrors.internal,
                        { message: `plan() asked for the undeclared consent "${consent}"` },
                        notices,
                    );
                }
                consents.asked[consent] = need.digest;
                if (consents.values[consent] !== need.digest) {
                    needs.push(need);
                }
            }
            if (needs.length > 0) {
                if (!env.prompter) {
                    return incompleteResult(needs, notices);
                }
                for (const need of needs) {
                    if (!(await env.prompter.askConsent(need))) {
                        return errorResult(hostErrors.cancelled, {}, notices);
                    }
                    consents.values[need.consent] = need.digest;
                }
            }
        }

        // Stage 3: run. Once `run()` has returned, its result is reported even when the caller
        // cancelled meanwhile: the work it reports has happened.
        if (env.signal.aborted) {
            return errorResult(hostErrors.cancelled, {}, notices);
        }
        // A command with secret outputs may create the secret, such as a minted key, so a host
        // that could not keep it out of the output refuses before anything is created.
        if (def.secretOutputs?.length && !personSeesOutput(env) && !env.writeSecret) {
            return errorResult(
                hostErrors.internal,
                { message: 'This host cannot keep the secret outputs of this command out of its output' },
                notices,
            );
        }
        const { run } = await def.run();
        consents.running = true;
        let result: Awaited<ReturnType<typeof run>>;
        try {
            result = await run(parsed, ctx);
        } catch (e) {
            // A run that stops with an error after a person declined was cancelled by them.
            if (consents.declined) {
                return errorResult(hostErrors.cancelled, {}, notices);
            }
            throw e;
        } finally {
            consents.running = false;
        }
        // A person declined a consent that `ctx.consent` asked for, so the run ends as cancelled.
        // What `run()` reported before it stopped is kept, behind the same secret-output check.
        if (consents.declined) {
            const cancelled = errorResult(hostErrors.cancelled, {}, notices);
            const reported = reportedOutput(result);
            if (reported !== undefined) {
                const protectedReported = protectSecrets(def, reported, env, notices);
                if (!('error' in protectedReported)) {
                    cancelled.envelope.output = protectedReported.output;
                }
            }
            return cancelled;
        }
        if (isIncompleteResult(result)) {
            const inputNeedsOnly = result.needs.every((need): need is InputNeed => need.kind === 'input');
            // `run()` found that it needs more input, which only it could tell. A person is asked
            // for it, and the command runs again: running again after `incomplete` is safe.
            if (env.prompter && inputNeedsOnly && attempt < MAX_RUNS) {
                const answers: Record<string, unknown> = {};
                for (const need of result.needs as InputNeed[]) {
                    // A need for an optional field may be left empty, for example when `run()`
                    // needs one of two names and the person gives the other.
                    const optional = !isRequired(schemas.input, need.field);
                    const answer = await env.prompter.askInput(need, {
                        validate: value =>
                            answerProblem(
                                schemas.input,
                                { ...input, ...answers },
                                need.field,
                                value,
                                optional,
                            ),
                        optional,
                        boolean: propertySchema(schemas.input, need.field).type === 'boolean',
                    });
                    if (answer === undefined) {
                        return errorResult(hostErrors.cancelled, {}, notices);
                    }
                    if (answer !== '' || !optional) {
                        answers[need.field] = coercePrompted(
                            answer,
                            propertySchema(schemas.input, need.field),
                        );
                    }
                }
                const given = Object.fromEntries(
                    Object.entries(consents.values).filter(([, value]) => value !== undefined),
                );
                const retried = await executeCommand(
                    def,
                    { ...rawInput, ...input, ...answers, ...given },
                    hostEnv,
                    attempt + 1,
                );
                retried.envelope.notices = [...notices, ...retried.envelope.notices];
                return retried;
            }
            if (result.output === undefined) {
                return incompleteResult(result.needs, notices);
            }
            const protectedPartial = protectSecrets(def, result.output, env, notices);
            if ('error' in protectedPartial) {
                return protectedPartial.error;
            }
            return incompleteResult(result.needs, notices, protectedPartial.output);
        }
        if (isErrorResult(result)) {
            return declaredError(def, result, notices);
        }
        const output = isFailedResult(result) ? result.output : result;
        const protectedOutput = protectSecrets(def, output, env, notices);
        if ('error' in protectedOutput) {
            return protectedOutput.error;
        }
        if (isFailedResult(result)) {
            return {
                envelope: envelope('failed', notices, { output: protectedOutput.output }),
                exitCode: COMMAND_EXIT_CODES.failed,
                input: parsed,
            };
        }
        return {
            envelope: envelope('ok', notices, { output: protectedOutput.output }),
            exitCode: COMMAND_EXIT_CODES.ok,
            input: parsed,
        };
    } catch (e) {
        if (env.signal.aborted) {
            return errorResult(hostErrors.cancelled, {}, notices);
        }
        if (e instanceof CredentialRenewalError) {
            return errorResult(hostErrors.credentialFailed, { message: e.message }, notices);
        }
        return errorResult(
            hostErrors.internal,
            { message: e instanceof Error ? e.message : String(e) },
            notices,
        );
    } finally {
        if (restoreCwd !== undefined) {
            process.chdir(restoreCwd);
        }
    }
}
