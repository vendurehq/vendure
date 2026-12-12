import { randomUUID } from 'crypto';

// Raw Redis/SQL values beginning with this prefix cannot be confused with JSON payloads.
export const CACHE_RESERVATION_PREFIX = 'vendure-cache-reservation:';
export const CACHE_RESERVATION_TTL = 5_000;

export function createCacheReservation(): string {
    return `${CACHE_RESERVATION_PREFIX}${randomUUID()}`;
}
