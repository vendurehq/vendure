export const SLOT_COUNT: number;
export const FIRST_LOCAL_SLOT: number;
export const LOCK_BASE_PORT: number;
export const LEASE_CODE_MARKER: string;
export interface SlotLease {
    slot: number;
    release(): void;
}
export interface AcquireOptions {
    slotDir?: string;
    lockBasePort?: number;
    wait?: boolean;
    waitMs?: number;
    onWait?: (inUse: string) => void;
}
export function getE2eSlot(): number;
export function leaseE2eSlot(): Promise<number>;
export function acquireSlot(options?: AcquireOptions): Promise<SlotLease>;
export function clearRedisKeys(slot: number, options?: { host?: string; port?: number }): Promise<number>;
export function withE2eSlot(name: string, slot?: number): string;
export function getDashboardE2ePorts(slot: number): { vendurePort: number; vitePort: number };
