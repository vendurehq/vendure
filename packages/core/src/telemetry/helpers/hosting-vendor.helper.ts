import fs from 'node:fs';
import path from 'node:path';

import { HostingVendor } from '../telemetry.types';

const DMI_DIR = '/sys/class/dmi/id';

/**
 * The asset tag that every Azure VM reports. Other Hyper-V machines report
 * `Microsoft Corporation` as their vendor too, so the vendor alone is not enough.
 */
const AZURE_CHASSIS_ASSET_TAG = '7783-7084-3265-9085-8269-3286-77';

/**
 * The DMI fields that identify the machine. Only read locally, never sent.
 */
export interface DmiInfo {
    sysVendor?: string;
    productName?: string;
    biosVendor?: string;
    chassisAssetTag?: string;
}

/**
 * Patterns matched against the DMI vendor, product and asset tag fields, in order.
 * Only the vendor name from this list is ever sent, never the raw DMI values.
 */
const VENDOR_PATTERNS: Array<{ vendor: HostingVendor; pattern: RegExp }> = [
    { vendor: 'aws', pattern: /amazon/i },
    { vendor: 'gcp', pattern: /google/i },
    { vendor: 'hetzner', pattern: /hetzner/i },
    { vendor: 'digitalocean', pattern: /digitalocean/i },
    { vendor: 'ovh', pattern: /\bovh/i },
    { vendor: 'scaleway', pattern: /scaleway/i },
    { vendor: 'linode', pattern: /linode|akamai/i },
    { vendor: 'vultr', pattern: /vultr/i },
    { vendor: 'upcloud', pattern: /upcloud/i },
    { vendor: 'exoscale', pattern: /exoscale/i },
    { vendor: 'oracle', pattern: /oraclecloud/i },
    { vendor: 'alibaba', pattern: /alibaba/i },
    { vendor: 'tencent', pattern: /tencent/i },
];

/**
 * Maps the machine's DMI fields to a hosting vendor from a fixed list. Returns
 * `'other'` for any machine that is not on the list, such as bare metal or an
 * on-premises hypervisor, and `undefined` when no DMI field could be read.
 */
export function mapDmiToHostingVendor(dmi: DmiInfo): HostingVendor | undefined {
    const fields = [dmi.sysVendor, dmi.productName, dmi.biosVendor, dmi.chassisAssetTag].filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
    );
    if (fields.length === 0) {
        return undefined;
    }
    if (dmi.chassisAssetTag?.trim() === AZURE_CHASSIS_ASSET_TAG) {
        return 'azure';
    }
    const combined = fields.join(' ');
    return VENDOR_PATTERNS.find(({ pattern }) => pattern.test(combined))?.vendor ?? 'other';
}

/**
 * Reads the DMI fields of the machine. Only available on Linux, where most
 * container runtimes also expose them read-only. Never makes a network call.
 */
export function readDmiInfo(dmiDir: string = DMI_DIR): DmiInfo | undefined {
    if (process.platform !== 'linux') {
        return undefined;
    }
    const read = (file: string): string | undefined => {
        try {
            const value = fs.readFileSync(path.join(dmiDir, file), 'utf-8');
            return typeof value === 'string' ? value.trim() : undefined;
        } catch {
            return undefined;
        }
    };
    return {
        sysVendor: read('sys_vendor'),
        productName: read('product_name'),
        biosVendor: read('bios_vendor'),
        chassisAssetTag: read('chassis_asset_tag'),
    };
}

/**
 * Detects the vendor of the machine that runs this process, from local DMI data.
 */
export function detectHostingVendor(): HostingVendor | undefined {
    const dmi = readDmiInfo();
    return dmi ? mapDmiToHostingVendor(dmi) : undefined;
}
