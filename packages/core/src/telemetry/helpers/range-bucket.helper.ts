import { MemoryBucket, RangeBucket, SizeBucket } from '../telemetry.types';

const MB = 1024 * 1024;
const GB = 1024 * MB;

/**
 * Converts an exact count to a range bucket for privacy.
 * This prevents exposing exact entity counts while still
 * providing useful aggregate data, including distinguishing
 * mid-market (`100k-1M`) from enterprise (`1M+`) scale.
 */
export function toRangeBucket(count: number): RangeBucket {
    if (count === 0) return '0';
    if (count <= 100) return '1-100';
    if (count <= 1000) return '101-1k';
    if (count <= 10_000) return '1k-10k';
    if (count <= 100_000) return '10k-100k';
    if (count <= 1_000_000) return '100k-1M';
    return '1M+';
}

/**
 * Returns true if the bucket represents more than 100,000 records.
 */
export function isLargeTableBucket(bucket: RangeBucket | undefined): boolean {
    return bucket === '100k-1M' || bucket === '1M+';
}

/**
 * Converts a storage byte total (database size or asset storage) into a
 * coarse size bucket.
 */
export function toSizeBucket(bytes: number): SizeBucket {
    if (bytes < 100 * MB) return '<100MB';
    if (bytes < 1 * GB) return '100MB-1GB';
    if (bytes < 10 * GB) return '1-10GB';
    if (bytes < 50 * GB) return '10-50GB';
    if (bytes < 250 * GB) return '50-250GB';
    return '250GB+';
}

/**
 * Converts a process memory measurement in bytes (e.g. RSS) into a bucket
 * aligned with standard container memory classes (256MB..4GB+).
 */
export function toMemoryBucket(bytes: number): MemoryBucket {
    if (bytes < 256 * MB) return '<256MB';
    if (bytes < 512 * MB) return '256-512MB';
    if (bytes < 1 * GB) return '512MB-1GB';
    if (bytes < 2 * GB) return '1-2GB';
    if (bytes < 4 * GB) return '2-4GB';
    return '4GB+';
}

/**
 * Caps a small configuration count (such as Stores, Markets, or PaymentMethods)
 * to prevent unbounded values while avoiding the coarseness of `'1-100'`.
 */
export function capSmallCount(count: number, max = 50): number {
    if (!Number.isFinite(count) || count <= 0) {
        return 0;
    }
    return Math.min(Math.floor(count), max);
}
