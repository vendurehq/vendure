import { MacroRegion } from '../telemetry.types';

/**
 * Environment variables checked (in priority order) for a cloud region string.
 * Only the derived coarse macro-region (`eu`, `na`, `apac`, `latam`, `mea`) is
 * ever emitted — exact region strings are never sent.
 */
export const CLOUD_REGION_ENV_VARS = [
    'VC_REGION',
    'AWS_REGION',
    'AWS_DEFAULT_REGION',
    'FLY_REGION',
    'VERCEL_REGION',
    'GOOGLE_CLOUD_REGION',
    'CLOUD_RUN_REGION',
    'AZURE_REGION',
    'RAILWAY_REGION',
    'RENDER_REGION',
] as const;

/**
 * Known 3-letter Fly.io / Vercel IATA edge region codes mapped to macro-regions.
 */
const SHORT_REGION_MAP: Record<string, MacroRegion> = {
    // Europe
    ams: 'eu',
    arn: 'eu',
    cdg: 'eu',
    dub: 'eu',
    fra: 'eu',
    lhr: 'eu',
    mad: 'eu',
    otp: 'eu',
    waw: 'eu',
    // North America
    atl: 'na',
    bos: 'na',
    cle: 'na',
    den: 'na',
    dfw: 'na',
    ewr: 'na',
    iad: 'na',
    lax: 'na',
    mia: 'na',
    ord: 'na',
    pdx: 'na',
    phx: 'na',
    sea: 'na',
    sfo: 'na',
    sjc: 'na',
    yul: 'na',
    yyz: 'na',
    // Asia-Pacific
    bom: 'apac',
    hkg: 'apac',
    hnd: 'apac',
    icn: 'apac',
    kix: 'apac',
    nrt: 'apac',
    sin: 'apac',
    syd: 'apac',
    // Latin America
    bog: 'latam',
    eze: 'latam',
    gdl: 'latam',
    gig: 'latam',
    gru: 'latam',
    qro: 'latam',
    scl: 'latam',
    // Middle East & Africa
    cpt: 'mea',
    dxb: 'mea',
    jnb: 'mea',
};

/**
 * IANA America/* cities that belong to North America (US/Canada).
 * All other America/* timezones are mapped to Latin America.
 */
const NORTH_AMERICA_TZ_PREFIXES = new Set([
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'America/Phoenix',
    'America/Anchorage',
    'America/Detroit',
    'America/Toronto',
    'America/Vancouver',
    'America/Montreal',
    'America/Edmonton',
    'America/Winnipeg',
    'America/Halifax',
    'America/St_Johns',
    'America/Indiana',
    'America/Kentucky',
    'America/North_Dakota',
    'America/Boise',
    'America/Juneau',
    'America/Sitka',
    'America/Yakutat',
    'America/Nome',
    'America/Adak',
    'America/Regina',
    'America/Whitehorse',
    'America/Yellowknife',
    'America/Iqaluit',
]);

/**
 * Maps a raw cloud region identifier (AWS, GCP, Azure, Fly, Vercel, Render, Railway)
 * to a coarse macro-region. Returns `undefined` if unrecognized.
 */
export function mapCloudRegionToMacroRegion(rawRegion: string | undefined): MacroRegion | undefined {
    if (!rawRegion) {
        return undefined;
    }
    const region = rawRegion.trim().toLowerCase();
    if (!region) {
        return undefined;
    }

    // Vercel codes look like `iad1`, `fra1`, `syd1`
    const vercelPrefix = region.match(/^([a-z]{3})\d+$/)?.[1];
    if (vercelPrefix && SHORT_REGION_MAP[vercelPrefix]) {
        return SHORT_REGION_MAP[vercelPrefix];
    }
    if (SHORT_REGION_MAP[region]) {
        return SHORT_REGION_MAP[region];
    }

    // AWS / GCP / DigitalOcean / Render / Railway style prefixes
    if (
        region.startsWith('eu-') ||
        region.startsWith('europe-') ||
        region.includes('europe') ||
        region.startsWith('uk') ||
        region.startsWith('france') ||
        region.startsWith('germany') ||
        region.startsWith('sweden') ||
        region.startsWith('switzerland') ||
        region.startsWith('norway') ||
        region.startsWith('poland') ||
        region.startsWith('italy') ||
        region.startsWith('spain') ||
        region === 'frankfurt' ||
        region === 'london' ||
        region === 'ireland' ||
        region === 'amsterdam'
    ) {
        return 'eu';
    }
    if (
        region.startsWith('us-') ||
        region.startsWith('us_') ||
        region.startsWith('ca-') ||
        region.startsWith('northamerica-') ||
        region.startsWith('canada') ||
        /^(east|west|central|north|south|northcentral|southcentral|westcentral)us\d*$/.test(region) ||
        region === 'oregon' ||
        region === 'ohio' ||
        region === 'virginia'
    ) {
        return 'na';
    }
    if (
        region.startsWith('ap-') ||
        region.startsWith('asia-') ||
        region.startsWith('australia-') ||
        region.startsWith('cn-') ||
        region.includes('asia') ||
        region.includes('australia') ||
        region.includes('japan') ||
        region.includes('korea') ||
        region.includes('india') ||
        region === 'singapore' ||
        region === 'sydney' ||
        region === 'tokyo'
    ) {
        return 'apac';
    }
    if (
        region.startsWith('sa-') ||
        region.startsWith('southamerica-') ||
        region.includes('brazil') ||
        region.includes('chile') ||
        region.includes('mexico')
    ) {
        return 'latam';
    }
    if (
        region.startsWith('me-') ||
        region.startsWith('af-') ||
        region.startsWith('il-') ||
        region.startsWith('africa-') ||
        region.includes('middleeast') ||
        region.includes('uae') ||
        region.includes('qatar') ||
        region.includes('israel') ||
        region.includes('southafrica')
    ) {
        return 'mea';
    }

    return undefined;
}

/**
 * Maps an IANA timezone string (e.g. `Europe/Berlin`) to a coarse macro-region.
 * Returns `undefined` for `UTC` / `Etc/*` or unknown values.
 */
export function mapTimeZoneToMacroRegion(timeZone: string | undefined): MacroRegion | undefined {
    if (!timeZone) {
        return undefined;
    }
    const tz = timeZone.trim();
    if (!tz || tz === 'UTC' || tz === 'GMT' || tz.startsWith('Etc/')) {
        return undefined;
    }
    if (tz.startsWith('Europe/')) {
        return 'eu';
    }
    if (tz.startsWith('Asia/') || tz.startsWith('Australia/') || tz.startsWith('Pacific/')) {
        return 'apac';
    }
    if (tz.startsWith('Africa/')) {
        return 'mea';
    }
    if (tz.startsWith('America/')) {
        // Check exact city or 2-segment prefix (e.g. America/Indiana/Indianapolis)
        const parts = tz.split('/');
        const twoPart = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : tz;
        if (NORTH_AMERICA_TZ_PREFIXES.has(tz) || NORTH_AMERICA_TZ_PREFIXES.has(twoPart)) {
            return 'na';
        }
        return 'latam';
    }
    if (tz.startsWith('US/') || tz.startsWith('Canada/')) {
        return 'na';
    }
    return undefined;
}

/**
 * Detects a coarse macro-region from cloud region environment variables first,
 * falling back to the runtime's IANA timezone continent prefix.
 */
export function detectMacroRegion(env: NodeJS.ProcessEnv = process.env): MacroRegion | undefined {
    for (const envVar of CLOUD_REGION_ENV_VARS) {
        const mapped = mapCloudRegionToMacroRegion(env[envVar]);
        if (mapped) {
            return mapped;
        }
    }
    try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        return mapTimeZoneToMacroRegion(tz);
    } catch {
        return undefined;
    }
}
