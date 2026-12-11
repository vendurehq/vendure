import { describe, expect, it, vi } from 'vitest';

import { createOrFindConcurrent } from './create-or-find';

const uniqueViolation = Object.assign(new Error('duplicate key value violates unique constraint'), {
    code: '23505',
});

describe('createOrFindConcurrent()', () => {
    it('returns the created entity', async () => {
        const findExisting = vi.fn();
        await expect(createOrFindConcurrent(() => Promise.resolve('created'), findExisting)).resolves.toBe(
            'created',
        );
        expect(findExisting).not.toHaveBeenCalled();
    });

    it('returns the entity which another import created first', async () => {
        const result = createOrFindConcurrent(
            () => Promise.reject(uniqueViolation),
            () => Promise.resolve('existing'),
        );
        await expect(result).resolves.toBe('existing');
    });

    it('throws the unique violation when there is no entity to read', async () => {
        const result = createOrFindConcurrent(
            () => Promise.reject(uniqueViolation),
            () => Promise.resolve(undefined),
        );
        await expect(result).rejects.toBe(uniqueViolation);
    });

    it('throws any other error without reading', async () => {
        const error = new Error('connection lost');
        const findExisting = vi.fn();
        await expect(createOrFindConcurrent(() => Promise.reject(error), findExisting)).rejects.toBe(error);
        expect(findExisting).not.toHaveBeenCalled();
    });
});
