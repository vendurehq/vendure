import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { mapDmiToHostingVendor, readDmiInfo } from './hosting-vendor.helper';

describe('mapDmiToHostingVendor', () => {
    it.each([
        [{ sysVendor: 'Amazon EC2', productName: 'm5.large' }, 'aws'],
        [{ sysVendor: 'Xen', biosVendor: 'Amazon EC2' }, 'aws'],
        [{ sysVendor: 'Google', productName: 'Google Compute Engine' }, 'gcp'],
        [{ sysVendor: 'Hetzner', productName: 'vServer' }, 'hetzner'],
        [{ sysVendor: 'DigitalOcean', productName: 'Droplet' }, 'digitalocean'],
        [{ sysVendor: 'OVHcloud', productName: 'OpenStack Nova' }, 'ovh'],
        [{ sysVendor: 'Scaleway', productName: 'SCW-DEV1-S' }, 'scaleway'],
        [{ sysVendor: 'Linode', productName: 'Compute Instance' }, 'linode'],
        [{ sysVendor: 'Vultr', productName: 'VC2' }, 'vultr'],
        [{ sysVendor: 'UpCloud', productName: 'Cloud Server' }, 'upcloud'],
        [{ sysVendor: 'Exoscale', productName: 'Compute' }, 'exoscale'],
        [{ sysVendor: 'QEMU', chassisAssetTag: 'OracleCloud.com' }, 'oracle'],
        [{ sysVendor: 'Alibaba Cloud', productName: 'Alibaba Cloud ECS' }, 'alibaba'],
        [{ sysVendor: 'Tencent Cloud', productName: 'CVM' }, 'tencent'],
    ])('maps %j to %s', (dmi, vendor) => {
        expect(mapDmiToHostingVendor(dmi)).toBe(vendor);
    });

    it('needs the Azure asset tag to report azure', () => {
        expect(
            mapDmiToHostingVendor({
                sysVendor: 'Microsoft Corporation',
                productName: 'Virtual Machine',
                chassisAssetTag: '7783-7084-3265-9085-8269-3286-77',
            }),
        ).toBe('azure');
        // An on-premises Hyper-V machine reports the same vendor without the tag
        expect(
            mapDmiToHostingVendor({ sysVendor: 'Microsoft Corporation', productName: 'Virtual Machine' }),
        ).toBe('other');
    });

    it('reports other for bare metal and unknown hypervisors, never the raw value', () => {
        expect(mapDmiToHostingVendor({ sysVendor: 'Dell Inc.', productName: 'PowerEdge R640' })).toBe(
            'other',
        );
        expect(mapDmiToHostingVendor({ sysVendor: 'QEMU', productName: 'Standard PC' })).toBe('other');
    });

    it('returns undefined when no DMI field could be read', () => {
        expect(mapDmiToHostingVendor({})).toBeUndefined();
        expect(mapDmiToHostingVendor({ sysVendor: '  ' })).toBeUndefined();
    });
});

describe('readDmiInfo', () => {
    it.runIf(process.platform === 'linux')('reads and trims the DMI files that exist', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-dmi-'));
        try {
            fs.writeFileSync(path.join(dir, 'sys_vendor'), 'Hetzner\n');
            expect(readDmiInfo(dir)).toEqual({
                sysVendor: 'Hetzner',
                productName: undefined,
                biosVendor: undefined,
                chassisAssetTag: undefined,
            });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform === 'linux')('returns undefined outside Linux', () => {
        expect(readDmiInfo()).toBeUndefined();
    });
});
