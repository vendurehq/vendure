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

    it('merges the jobs into one, with each Collection once', () => {
        const reduced = buffer.reduce([job({ collectionIds: [1, 2] }), job({ collectionIds: [2, 3] })]);

        expect(reduced.map(j => j.data.collectionIds)).toEqual([[1, 2, 3]]);
    });

    it('keeps an empty list, which means every Collection', () => {
        const reduced = buffer.reduce([job({ collectionIds: [1] }), job({ collectionIds: [] })]);

        expect(reduced.map(j => j.data.collectionIds)).toEqual([[]]);
    });

    it('reports every variant when one of the merged jobs asks for it', () => {
        const reduced = buffer.reduce([
            job({ collectionIds: [1], applyToChangedVariantsOnly: true }),
            job({ collectionIds: [2], applyToChangedVariantsOnly: false }),
        ]);

        expect(reduced.map(j => j.data.applyToChangedVariantsOnly)).toEqual([false]);
    });
});
