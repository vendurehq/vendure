import { describe, expect, it } from 'vitest';

import { Job } from '../../../job-queue/job';
import { ApplyCollectionFiltersJobData } from '../../../service/services/collection.service';

import { CollectionJobBuffer } from './collection-job-buffer';

function job(data: Partial<ApplyCollectionFiltersJobData>): Job<ApplyCollectionFiltersJobData> {
    return new Job<ApplyCollectionFiltersJobData>({
        queueName: 'apply-collection-filters',
        data: { ctx: { languageCode: 'en' as any }, collectionIds: [], ...data },
    });
}

describe('CollectionJobBuffer', () => {
    const buffer = new CollectionJobBuffer();
    const storeCtx = { languageCode: 'en' as any, storeId: 2, marketId: 2 };

    it('merges the jobs of one owner, and keeps the owners apart', () => {
        const reduced = buffer.reduce([
            job({ collectionIds: [1, 2] }),
            job({ ctx: storeCtx, collectionIds: [5] }),
            job({ collectionIds: [2, 3] }),
        ]);

        expect(reduced.map(j => [j.data.ctx, j.data.collectionIds])).toEqual([
            [{ languageCode: 'en' }, [1, 2, 3]],
            [storeCtx, [5]],
        ]);
    });

    it('keeps an empty list, which means every Collection of the owner', () => {
        const reduced = buffer.reduce([job({ collectionIds: [1] }), job({ collectionIds: [] })]);

        expect(reduced.map(j => j.data.collectionIds)).toEqual([[]]);
    });

    it('re-reports every variant when one of the merged jobs asks for it', () => {
        const reduced = buffer.reduce([
            job({ collectionIds: [1], applyToChangedVariantsOnly: true }),
            job({ collectionIds: [2], applyToChangedVariantsOnly: false }),
        ]);

        expect(reduced.map(j => j.data.applyToChangedVariantsOnly)).toEqual([false]);
    });
});
