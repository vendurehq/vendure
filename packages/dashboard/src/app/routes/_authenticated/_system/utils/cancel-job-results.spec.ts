import { describe, expect, it } from 'vitest';

import { countCancelJobResults } from './cancel-job-results.js';

const returned = (state: string) => ({ status: 'fulfilled' as const, value: { cancelJob: { state } } });
const failed = { status: 'rejected' as const, reason: new Error('Network error') };

describe('countCancelJobResults', () => {
    it('counts a job returned as CANCELLED as cancelled', () => {
        expect(countCancelJobResults([returned('CANCELLED'), returned('CANCELLED')])).toEqual({
            cancelled: 2,
            settled: 0,
            unconfirmed: 0,
        });
    });

    it('does not count a job which settled before the cancellation as cancelled', () => {
        expect(countCancelJobResults([returned('COMPLETED'), returned('FAILED')])).toEqual({
            cancelled: 0,
            settled: 2,
            unconfirmed: 0,
        });
    });

    it('counts a failed request as unconfirmed, because the cancellation may have been stored', () => {
        expect(countCancelJobResults([failed])).toEqual({ cancelled: 0, settled: 0, unconfirmed: 1 });
    });

    it('counts mixed results separately', () => {
        expect(
            countCancelJobResults([
                returned('CANCELLED'),
                returned('COMPLETED'),
                failed,
                returned('CANCELLED'),
            ]),
        ).toEqual({ cancelled: 2, settled: 1, unconfirmed: 1 });
    });
});
