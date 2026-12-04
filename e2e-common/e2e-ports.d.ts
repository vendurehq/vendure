export const CORE_BASE_PORT: number;
export const CORE_PORTS: number;
export const PACKAGE_BASE_PORT: number;
export const PORTS_PER_PACKAGE: number;
export const MAX_PACKAGES: number;
export const PACKAGES_DIR: string;
export function getPortRange(
    packagesDir: string,
    packageName: string,
    slot: number,
): { basePort: number; size: number };
export function getDashboardE2ePorts(
    packagesDir: string,
    slot: number,
): { vendurePort: number; vitePort: number };
