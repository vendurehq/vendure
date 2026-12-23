import { ConsoleCliError } from './console-cli-error.js';

/**
 * The official Vendure Console origins, and the check that recognises them.
 *
 * These are part of the Console contract, so they are written here as literals
 * rather than discovered. A check on whether an origin is Vendure's cannot ask
 * that origin, and it has to give the same answer before any request is made.
 * Adding a Console deployment means adding it here.
 *
 * The checks past the host list matter as much as the list. A URL carrying a
 * path, a query, a fragment or credentials is a URL built to be appended to,
 * and each of those points a request somewhere else while the hostname still
 * reads correctly.
 */

/** An official Console deployment. Anything else is not official. */
export type ConsoleOriginEnvironment = 'production' | 'staging';

export const DEFAULT_CONSOLE_URL = 'https://console.vendure.io';
export const DEFAULT_CONSOLE_API_URL = 'https://api.vendure.io';

export interface ConsoleOrigins {
    appOrigin: string;
    apiOrigin: string;
}

const STAGING_CONSOLE_URL = 'https://staging.console.vendure.io';
const STAGING_CONSOLE_API_URL = 'https://staging.api.vendure.io';

/**
 * Paired on purpose. A Console app origin from one environment with an API
 * origin from another is not an official pair, it is a request pointed at two
 * deployments at once.
 */
const OFFICIAL_CONSOLE_ORIGINS: ReadonlyArray<{
    environment: ConsoleOriginEnvironment;
    consoleUrl: string;
    apiUrl: string;
}> = [
    { environment: 'production', consoleUrl: DEFAULT_CONSOLE_URL, apiUrl: DEFAULT_CONSOLE_API_URL },
    { environment: 'staging', consoleUrl: STAGING_CONSOLE_URL, apiUrl: STAGING_CONSOLE_API_URL },
];

/**
 * Which official Console the given pair is, or `undefined` when it is not one.
 *
 * `undefined` covers a loopback pair as well as an unknown host. Loopback is a
 * development and test convenience, not an official origin, and nothing that
 * decides whether to release a credential may treat it as one.
 */
export function officialConsoleEnvironment(endpoints: {
    consoleUrl: string;
    apiUrl: string;
}): ConsoleOriginEnvironment | undefined {
    return OFFICIAL_CONSOLE_ORIGINS.find(
        pair =>
            isOfficialOrigin(endpoints.consoleUrl, pair.consoleUrl) &&
            isOfficialOrigin(endpoints.apiUrl, pair.apiUrl),
    )?.environment;
}

export function assertOfficialConsoleOriginPair(endpoints: { consoleUrl: string; apiUrl: string }): void {
    if (officialConsoleEnvironment(endpoints) !== undefined) {
        return;
    }
    const includesOfficialOrigin = OFFICIAL_CONSOLE_ORIGINS.some(
        pair =>
            isOfficialOrigin(endpoints.consoleUrl, pair.consoleUrl) ||
            isOfficialOrigin(endpoints.apiUrl, pair.apiUrl),
    );
    if (includesOfficialOrigin) {
        throw new ConsoleCliError('Official Console app and API origins must be used as a matching pair.');
    }
}

/**
 * Validate and normalize the Console origins accepted from environment variables
 * and Project Link Manifests.
 */
export function trustedConsoleOrigins(
    origins: ConsoleOrigins,
    labels: { app: string; api: string } = {
        app: 'Vendure Console app origin',
        api: 'Vendure Console API origin',
    },
): ConsoleOrigins {
    const appOrigin = trustedOrigin(
        origins.appOrigin,
        labels.app,
        OFFICIAL_CONSOLE_ORIGINS.map(pair => new URL(pair.consoleUrl).hostname),
    );
    const apiOrigin = trustedOrigin(
        origins.apiOrigin,
        labels.api,
        OFFICIAL_CONSOLE_ORIGINS.map(pair => new URL(pair.apiUrl).hostname),
    );
    const endpoints = { consoleUrl: appOrigin, apiUrl: apiOrigin };
    assertOfficialConsoleOriginPair(endpoints);
    if (
        officialConsoleEnvironment(endpoints) === undefined &&
        ![appOrigin, apiOrigin].every(value => isLoopbackHostname(new URL(value).hostname))
    ) {
        throw new ConsoleCliError('Vendure Console app and API origins must be a trusted pair.');
    }
    return { appOrigin, apiOrigin };
}

/**
 * The Console app that belongs to a Console API origin: the official pair, or for a loopback API
 * the loopback `VENDURE_CONSOLE_APP_URL` when it is set and pairs with it. `undefined` otherwise:
 * the CLI does not know where a loopback Console app runs.
 */
export function consoleUrlForApi(apiOrigin: string, env: NodeJS.ProcessEnv): string | undefined {
    const official = officialConsoleUrlForApi(apiOrigin);
    if (official) {
        return official;
    }
    const appOrigin = env.VENDURE_CONSOLE_APP_URL?.trim();
    if (appOrigin) {
        try {
            return trustedConsoleOrigins({ appOrigin, apiOrigin }).appOrigin;
        } catch {
            // Not a trusted pair with this API.
        }
    }
    return undefined;
}

/** The Console app of an official Console API URL, `undefined` for any other value. */
export function officialConsoleUrlForApi(apiUrl: string): string | undefined {
    return OFFICIAL_CONSOLE_ORIGINS.find(pair => isOfficialOrigin(apiUrl, pair.apiUrl))?.consoleUrl;
}

/**
 * Refuses a Console app or API URL that no trusted pair can contain, so a URL that is set on its own
 * gets the reason that applies to it.
 */
export function assertTrustedConsoleUrl(value: string, label: string, side: 'consoleUrl' | 'apiUrl'): void {
    const official = OFFICIAL_CONSOLE_ORIGINS.map(pair => pair[side]);
    const origin = trustedOrigin(
        value,
        label,
        official.map(url => new URL(url).hostname),
    );
    if (!isLoopbackHostname(new URL(origin).hostname) && !official.includes(origin)) {
        throw new ConsoleCliError(`${label} is not trusted.`);
    }
}

/**
 * Which Console a Console API origin belongs to: an official environment, or
 * `'loopback'` for local development. `undefined` for anything else, including a
 * URL with a path, query, fragment or credentials.
 */
export function classifyConsoleApiOrigin(
    value: string,
): { environment: ConsoleOriginEnvironment | 'loopback'; apiOrigin: string } | undefined {
    let apiOrigin: string;
    try {
        apiOrigin = trustedOrigin(
            value,
            'Vendure Console API origin',
            OFFICIAL_CONSOLE_ORIGINS.map(official => new URL(official.apiUrl).hostname),
        );
    } catch {
        return undefined;
    }
    if (isLoopbackHostname(new URL(apiOrigin).hostname)) {
        return { environment: 'loopback', apiOrigin };
    }
    const pair = OFFICIAL_CONSOLE_ORIGINS.find(official => official.apiUrl === apiOrigin);
    return pair ? { environment: pair.environment, apiOrigin } : undefined;
}

function trustedOrigin(value: string, label: string, trustedHosts: string[]): string {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new ConsoleCliError(`${label} must be an absolute HTTP or HTTPS URL.`);
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new ConsoleCliError(`${label} must be an absolute HTTP or HTTPS URL without credentials.`);
    }
    if (url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
        throw new ConsoleCliError(`${label} must contain only an origin without a path, query, or fragment.`);
    }
    const loopback = isLoopbackHostname(url.hostname);
    if (url.protocol === 'http:' && !loopback) {
        throw new ConsoleCliError(`${label} must use HTTPS unless it is a loopback URL.`);
    }
    if (!loopback && !trustedHosts.includes(url.hostname)) {
        throw new ConsoleCliError(`${label} is not trusted.`);
    }
    return url.origin;
}

function isLoopbackHostname(hostname: string): boolean {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function isOfficialOrigin(value: string, official: string): boolean {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    return (
        url.protocol === 'https:' &&
        url.username === '' &&
        url.password === '' &&
        url.pathname === '/' &&
        url.search === '' &&
        url.hash === '' &&
        url.origin === official
    );
}
