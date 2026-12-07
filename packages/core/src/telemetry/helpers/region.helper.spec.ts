import { describe, expect, it } from 'vitest';

import {
    detectMacroRegion,
    mapCloudRegionToMacroRegion,
    mapTimeZoneToMacroRegion,
} from './region.helper';

describe('mapCloudRegionToMacroRegion()', () => {
    it.each([
        ['eu-west-1', 'eu'],
        ['eu-central-1', 'eu'],
        ['europe-west4', 'eu'],
        ['fra1', 'eu'],
        ['ams', 'eu'],
        ['uk-south', 'eu'],
        ['us-east-1', 'na'],
        ['ca-central-1', 'na'],
        ['eastus2', 'na'],
        ['iad1', 'na'],
        ['oregon', 'na'],
        ['ap-southeast-1', 'apac'],
        ['australia-southeast1', 'apac'],
        ['syd', 'apac'],
        ['nrt', 'apac'],
        ['sa-east-1', 'latam'],
        ['gru', 'latam'],
        ['me-central-1', 'mea'],
        ['af-south-1', 'mea'],
        ['jnb', 'mea'],
    ])('maps %s to %s', (region, expected) => {
        expect(mapCloudRegionToMacroRegion(region)).toBe(expected);
    });

    it('returns undefined for empty or unrecognized values', () => {
        expect(mapCloudRegionToMacroRegion('')).toBeUndefined();
        expect(mapCloudRegionToMacroRegion(undefined)).toBeUndefined();
        expect(mapCloudRegionToMacroRegion('mars-west-1')).toBeUndefined();
    });
});

describe('mapTimeZoneToMacroRegion()', () => {
    it('maps IANA timezones to coarse macro-regions and skips UTC', () => {
        expect(mapTimeZoneToMacroRegion('Europe/Berlin')).toBe('eu');
        expect(mapTimeZoneToMacroRegion('America/New_York')).toBe('na');
        expect(mapTimeZoneToMacroRegion('America/Indiana/Indianapolis')).toBe('na');
        expect(mapTimeZoneToMacroRegion('America/Sao_Paulo')).toBe('latam');
        expect(mapTimeZoneToMacroRegion('Asia/Tokyo')).toBe('apac');
        expect(mapTimeZoneToMacroRegion('Australia/Sydney')).toBe('apac');
        expect(mapTimeZoneToMacroRegion('Africa/Johannesburg')).toBe('mea');
        expect(mapTimeZoneToMacroRegion('UTC')).toBeUndefined();
        expect(mapTimeZoneToMacroRegion('Etc/UTC')).toBeUndefined();
    });
});

describe('detectMacroRegion()', () => {
    it('prefers VC_REGION over AWS_REGION', () => {
        const region = detectMacroRegion({
            VC_REGION: 'eu-west-1',
            AWS_REGION: 'us-east-1',
        });
        expect(region).toBe('eu');
    });
});
