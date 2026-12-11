import { classifyConsoleApiOrigin } from '../commands/console/console-origins.js';
import { CliMadeError } from '../shared/cli-made-error.js';

import { AuthOptions } from './auth-options.js';
import { WorkosClient } from './workos-client.js';

/**
 * A Vendure Console Customer Account the signed-in user is an active member of.
 *
 * @since 3.8.0
 */
export interface AuthOrganization {
    /** The WorkOS organization (`org_…`) behind the Customer Account. */
    workosOrganizationId: string;
    /** The Customer Account id, shown in Vendure Console as the "Account identifier". */
    customerAccountId: string;
    name: string;
}

/** Console answered 401: the token was refused, so the caller may renew it and retry once. */
export class ConsoleTokenRefusedError extends CliMadeError {
    constructor() {
        super('Vendure Console did not accept the CLI login.');
        this.name = 'ConsoleTokenRefusedError';
    }
}

/**
 * Console answered 429. `retryAfterSeconds` is when its limit resets, when
 * Console said so.
 */
export class ConsoleRateLimitedError extends CliMadeError {
    constructor(readonly retryAfterSeconds?: number) {
        super(
            `Vendure Console is receiving too many requests (HTTP 429).${describeReset(retryAfterSeconds)}`,
        );
        this.name = 'ConsoleRateLimitedError';
    }
}

function describeReset(seconds: number | undefined): string {
    if (seconds === undefined) {
        return '';
    }
    return ` The limit resets in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
}

/**
 * The signed-in user is not an active member of the Customer Account that was
 * asked for. `organizations` are the accounts the user is a member of.
 */
export class OrganizationNotFoundError extends CliMadeError {
    constructor(
        readonly requested: string,
        readonly organizations: AuthOrganization[],
    ) {
        super(
            organizations.length
                ? `You are not an active member of a Customer Account "${requested}". Your Customer Accounts:\n${describeOrganizations(organizations)}`
                : 'You are not an active member of any Vendure Console Customer Account.',
        );
        this.name = 'OrganizationNotFoundError';
    }
}

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * Reads the WorkOS application from Console's public `GET /v1`. Console
 * verifies tokens against the same client id, so a login made with it is one
 * that Console accepts.
 */
export async function fetchWorkosClient(
    consoleApiUrl: string,
    options: AuthOptions = {},
): Promise<WorkosClient> {
    const response = await consoleRequest(consoleApiUrl, '/v1', { method: 'GET' }, options);
    if (!response.ok) {
        throw new CliMadeError(
            `Could not read the sign-in settings from Vendure Console at ${consoleApiUrl} (HTTP ${response.status}).`,
        );
    }
    const body = await readJson(response);
    const authentication = isRecord(body) ? body.authentication : undefined;
    if (
        !isRecord(authentication) ||
        authentication.provider !== 'workos' ||
        typeof authentication.clientId !== 'string' ||
        !authentication.clientId.startsWith('client_') ||
        typeof authentication.apiHostname !== 'string' ||
        !HOSTNAME.test(authentication.apiHostname)
    ) {
        throw new CliMadeError(`Vendure Console at ${consoleApiUrl} returned malformed sign-in settings.`);
    }
    return { clientId: authentication.clientId, apiHostname: authentication.apiHostname };
}

/**
 * Lists the Customer Accounts of the token's user from Console's `GET /v1/me`.
 *
 * Console answers with the memberships of the user the token belongs to and of
 * nobody else, and accepts a token that is not yet scoped to any organization.
 * Pending and inactive memberships, and WorkOS organizations Console does not
 * know as a Customer Account, are left out.
 */
export async function fetchOrganizations(
    consoleApiUrl: string,
    accessToken: string,
    options: AuthOptions = {},
): Promise<AuthOrganization[]> {
    const response = await consoleRequest(
        consoleApiUrl,
        '/v1/me',
        { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
        options,
    );
    if (response.status === 401) {
        throw new ConsoleTokenRefusedError();
    }
    if (response.status === 429) {
        throw new ConsoleRateLimitedError(
            readRetryAfterSeconds(response.headers, (options.now ?? Date.now)()),
        );
    }
    if (!response.ok) {
        throw new CliMadeError(
            `Vendure Console answered the organization lookup with HTTP ${response.status}.`,
        );
    }
    return parseMemberships(await readJson(response));
}

/**
 * Ends the WorkOS session behind the token through Console's
 * `POST /v1/me/sign-out`. Console records the session as signed out and asks
 * WorkOS to revoke it, so a copy of the refresh token stops working too.
 * Returns whether Console confirmed it.
 */
export async function signOut(
    consoleApiUrl: string,
    accessToken: string,
    options: AuthOptions = {},
): Promise<boolean> {
    const response = await consoleRequest(
        consoleApiUrl,
        '/v1/me/sign-out',
        { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } },
        options,
    );
    return response.ok;
}

async function consoleRequest(
    consoleApiUrl: string,
    pathname: string,
    init: RequestInit,
    options: AuthOptions,
): Promise<Response> {
    // The URL can come from `auth.json`, so it is checked again here rather than trusted.
    const consoleApi = classifyConsoleApiOrigin(consoleApiUrl);
    if (!consoleApi) {
        throw new CliMadeError(`${consoleApiUrl} is not a Vendure Console API.`);
    }
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
        return await (options.fetch ?? globalThis.fetch)(`${consoleApi.apiOrigin}${pathname}`, {
            ...init,
            headers: { Accept: 'application/json', ...(init.headers as Record<string, string>) },
            // A bearer token must not follow a redirect to another host.
            redirect: 'error',
            signal,
        });
    } catch (error) {
        if (options.signal?.aborted) throw error;
        throw new CliMadeError(`Could not reach Vendure Console at ${consoleApi.apiOrigin}.`);
    }
}

/**
 * Seconds until Console's rate limit resets. Console's throttlers send
 * `Retry-After` and a named `Retry-After-<throttler>` header per throttler,
 * each as seconds or an HTTP date. The longest wait is the one that matters.
 */
function readRetryAfterSeconds(headers: Headers, now: number): number | undefined {
    let longest: number | undefined;
    headers.forEach((value, name) => {
        if (name !== 'retry-after' && !name.startsWith('retry-after-')) {
            return;
        }
        const seconds = parseRetryAfter(value.trim(), now);
        if (seconds !== undefined && (longest === undefined || seconds > longest)) {
            longest = seconds;
        }
    });
    return longest;
}

function parseRetryAfter(value: string, now: number): number | undefined {
    if (/^\d+$/.test(value)) {
        return Number(value);
    }
    // An HTTP date names its weekday and month. This keeps `Date.parse` from reading other values as dates.
    const date = /[a-z]/i.test(value) ? Date.parse(value) : Number.NaN;
    return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - now) / 1000));
}

async function readJson(response: Response): Promise<unknown> {
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
        throw new CliMadeError('Vendure Console returned an oversized response.');
    }
    try {
        return JSON.parse(text);
    } catch {
        throw new CliMadeError('Vendure Console returned a response that is not JSON.');
    }
}

function parseMemberships(body: unknown): AuthOrganization[] {
    if (!isRecord(body) || !Array.isArray(body.memberships)) {
        throw new CliMadeError('Vendure Console returned a malformed organization list.');
    }
    const organizations: AuthOrganization[] = [];
    for (const membership of body.memberships) {
        if (
            isRecord(membership) &&
            membership.status === 'active' &&
            typeof membership.organizationId === 'string' &&
            membership.organizationId.startsWith('org_') &&
            typeof membership.customerAccountId === 'string' &&
            UUID.test(membership.customerAccountId) &&
            typeof membership.name === 'string'
        ) {
            organizations.push({
                workosOrganizationId: membership.organizationId,
                customerAccountId: membership.customerAccountId,
                name: membership.name,
            });
        }
    }
    return organizations;
}

/**
 * Finds the organization a user named on the command line.
 *
 * An Account identifier matches exactly. Anything else matches a name, ignoring
 * case and surrounding spaces. Names are not unique in Console, so two matches
 * are refused rather than guessed between.
 */
export function resolveOrganization(organizations: AuthOrganization[], input: string): AuthOrganization {
    const wanted = input.trim();
    const matches = UUID.test(wanted)
        ? organizations.filter(org => org.customerAccountId.toLowerCase() === wanted.toLowerCase())
        : organizations.filter(org => org.name.trim().toLowerCase() === wanted.toLowerCase());
    if (matches.length === 1) {
        return matches[0];
    }
    if (matches.length > 1) {
        throw new CliMadeError(
            `More than one of your Customer Accounts is named "${wanted}". ` +
                `Pass its Account identifier instead:\n${describeOrganizations(matches)}`,
        );
    }
    throw new OrganizationNotFoundError(wanted, organizations);
}

export function describeOrganizations(organizations: AuthOrganization[]): string {
    return organizations.map(org => `  ${org.name} (${org.customerAccountId})`).join('\n');
}

function isRecord(value: unknown): value is Record<string, any> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
