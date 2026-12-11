import { describe, expect, it } from 'vitest';

import {
    capSmallCount,
    isLargeTableBucket,
    toMemoryBucket,
    toRangeBucket,
    toSizeBucket,
} from './range-bucket.helper';

const MB = 1024 * 1024;
const GB = 1024 * MB;

describe('toRangeBucket()', () => {
    describe('boundary values', () => {
        it('returns "0" for count of 0', () => {
            expect(toRangeBucket(0)).toBe('0');
        });

        it('returns "1-100" for count of 1', () => {
            expect(toRangeBucket(1)).toBe('1-100');
        });

        it('returns "1-100" for count of 100', () => {
            expect(toRangeBucket(100)).toBe('1-100');
        });

        it('returns "101-1k" for count of 101', () => {
            expect(toRangeBucket(101)).toBe('101-1k');
        });

        it('returns "101-1k" for count of 1000', () => {
            expect(toRangeBucket(1000)).toBe('101-1k');
        });

        it('returns "1k-10k" for count of 1001', () => {
            expect(toRangeBucket(1001)).toBe('1k-10k');
        });

        it('returns "1k-10k" for count of 10000', () => {
            expect(toRangeBucket(10000)).toBe('1k-10k');
        });

        it('returns "10k-100k" for count of 10001', () => {
            expect(toRangeBucket(10001)).toBe('10k-100k');
        });

        it('returns "10k-100k" for count of 100000', () => {
            expect(toRangeBucket(100000)).toBe('10k-100k');
        });

        it('returns "100k-1M" for count of 100001', () => {
            expect(toRangeBucket(100001)).toBe('100k-1M');
        });

        it('returns "100k-1M" for count of 1000000', () => {
            expect(toRangeBucket(1_000_000)).toBe('100k-1M');
        });

        it('returns "1M+" for count of 1000001', () => {
            expect(toRangeBucket(1_000_001)).toBe('1M+');
        });
    });

    describe('values within each bucket', () => {
        it('handles counts within each range', () => {
            expect(toRangeBucket(50)).toBe('1-100');
            expect(toRangeBucket(500)).toBe('101-1k');
            expect(toRangeBucket(5000)).toBe('1k-10k');
            expect(toRangeBucket(50000)).toBe('10k-100k');
            expect(toRangeBucket(500000)).toBe('100k-1M');
            expect(toRangeBucket(5_000_000)).toBe('1M+');
        });
    });

    describe('edge cases', () => {
        it('treats negative numbers as falling into "1-100" bucket', () => {
            expect(toRangeBucket(-1)).toBe('1-100');
            expect(toRangeBucket(-100)).toBe('1-100');
        });
    });
});

describe('isLargeTableBucket()', () => {
    it('returns true only for 100k-1M and 1M+', () => {
        expect(isLargeTableBucket('100k-1M')).toBe(true);
        expect(isLargeTableBucket('1M+')).toBe(true);
        expect(isLargeTableBucket('10k-100k')).toBe(false);
        expect(isLargeTableBucket('0')).toBe(false);
        expect(isLargeTableBucket(undefined)).toBe(false);
    });
});

describe('toSizeBucket()', () => {
    it('classifies storage byte counts into size buckets', () => {
        expect(toSizeBucket(0)).toBe('<100MB');
        expect(toSizeBucket(50 * MB)).toBe('<100MB');
        expect(toSizeBucket(100 * MB)).toBe('100MB-1GB');
        expect(toSizeBucket(1 * GB)).toBe('1-10GB');
        expect(toSizeBucket(10 * GB)).toBe('10-50GB');
        expect(toSizeBucket(50 * GB)).toBe('50-250GB');
        expect(toSizeBucket(250 * GB)).toBe('250GB+');
    });
});

describe('toMemoryBucket()', () => {
    it('classifies RSS byte counts into memory buckets', () => {
        expect(toMemoryBucket(128 * MB)).toBe('<256MB');
        expect(toMemoryBucket(256 * MB)).toBe('256-512MB');
        expect(toMemoryBucket(512 * MB)).toBe('512MB-1GB');
        expect(toMemoryBucket(1 * GB)).toBe('1-2GB');
        expect(toMemoryBucket(2 * GB)).toBe('2-4GB');
        expect(toMemoryBucket(4 * GB)).toBe('4GB+');
    });
});

describe('capSmallCount()', () => {
    it('returns exact counts up to cap and clamps outside bounds', () => {
        expect(capSmallCount(0)).toBe(0);
        expect(capSmallCount(-5)).toBe(0);
        expect(capSmallCount(Number.NaN)).toBe(0);
        expect(capSmallCount(3)).toBe(3);
        expect(capSmallCount(50)).toBe(50);
        expect(capSmallCount(120)).toBe(50);
        expect(capSmallCount(15, 10)).toBe(10);
    });
});
