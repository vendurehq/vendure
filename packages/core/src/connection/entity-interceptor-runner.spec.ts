import { DeepPartial } from '@vendure/common/lib/shared-types';
import { Repository } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../api/common/request-context';
import { EntityInterceptor } from '../config/entity/entity-interceptor';
import { VendureEntity } from '../entity/base/base.entity';

import { EntityInterceptorRunner } from './entity-interceptor-runner';

class Note extends VendureEntity {
    constructor(input?: DeepPartial<Note>) {
        super(input);
    }

    isDefault: boolean;
    deletedAt: Date | null;
}

function note(values: DeepPartial<Note>): Note {
    return new Note({ deletedAt: null, ...values });
}

function column(propertyPath: keyof Note) {
    return { propertyPath, getEntityValue: (entity: any) => entity[propertyPath] };
}

function setup(interceptors: EntityInterceptor[], rows: Note[]) {
    const queryRunner = {};
    const runner = new EntityInterceptorRunner(
        { entityOptions: { entityInterceptors: interceptors } } as any,
        {
            getRunningTransaction: (qr: unknown) =>
                qr === queryRunner ? { ctx: RequestContext.empty(), apiInput: undefined } : undefined,
        } as any,
    );
    const repository = {
        metadata: { target: Note },
        manager: {
            queryRunner,
            connection: {
                getMetadata: () => ({
                    columns: [column('id'), column('isDefault'), column('deletedAt')],
                    relations: [],
                }),
            },
            create: () => new Note(),
            merge: (_: unknown, target: Note, ...sources: object[]) => Object.assign(target, ...sources),
        },
        find: vi.fn(() => Promise.resolve(rows)),
        update: vi.fn(() => Promise.resolve({ affected: rows.length })),
    };
    return {
        runner,
        repository: repository as unknown as Repository<Note>,
        find: repository.find,
        update: repository.update,
    };
}

describe('EntityInterceptorRunner', () => {
    it('does not load the rows of a bulk update when no interceptor is registered for the entity', async () => {
        const { runner, repository, find, update } = setup([], [note({ id: 1, isDefault: true })]);

        await runner.bulkUpdate(repository, { isDefault: true }, { isDefault: false });

        expect(find).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith({ isDefault: true }, { isDefault: false });
    });

    it('calls willUpdate() only for the rows which the bulk update changes', async () => {
        const willUpdate = vi.fn();
        const { runner, repository } = setup(
            [{ entities: [Note], willUpdate }],
            [note({ id: 1, isDefault: false }), note({ id: 2, isDefault: true })],
        );

        await runner.bulkUpdate(repository, {}, { isDefault: false });

        expect(willUpdate).toHaveBeenCalledTimes(1);
        expect(willUpdate.mock.calls[0][1]).toMatchObject({ id: 2, isDefault: false });
        expect(willUpdate.mock.calls[0][2]).toMatchObject({
            before: { id: 2, isDefault: true },
            changedFields: ['isDefault'],
        });
    });

    it('calls willDelete(), not willUpdate(), for a bulk update which sets deletedAt', async () => {
        const willUpdate = vi.fn();
        const willDelete = vi.fn();
        const { runner, repository } = setup(
            [{ entities: [Note], willUpdate, willDelete }],
            [note({ id: 1 })],
        );

        await runner.bulkUpdate(repository, { id: 1 }, { deletedAt: new Date() });

        expect(willUpdate).not.toHaveBeenCalled();
        expect(willDelete).toHaveBeenCalledTimes(1);
    });
});
