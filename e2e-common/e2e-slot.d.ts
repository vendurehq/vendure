export const SLOT_COUNT: number;
export const FIRST_LOCAL_SLOT: number;
export function getE2eSlot(): number;
export function resolveSlot(env: NodeJS.ProcessEnv, slotDir: string, checkoutRoot: string): number;
export function claimSlot(slotDir: string, checkoutRoot: string): number;
export function withE2eSlot(name: string, slot?: number): string;
