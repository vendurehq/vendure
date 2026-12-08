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
    count: number | null;
    deletedAt: Date | null;
}

function note(values: DeepPartial<Note>): Note {
    return new Note({ deletedAt: null, ...values });
}

function column(propertyPath: keyof Note) {
    return {
        propertyPath,
        getEntityValue: (entity: any) => entity[propertyPath],
        createValueMap: (value: unknown) => ({ [propertyPath]: value }),
    };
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
        metadata: {
            target: Note,
            ensureEntityIdMap: (id: unknown) => ({ id }),
            findColumnWithPropertyPath: (propertyPath: keyof Note) => column(propertyPath),
        },
        manager: {
            queryRunner,
            connection: {
                getMetadata: () => ({
                    columns: [column('id'), column('isDefault'), column('count'), column('deletedAt')],
                    relationsWithJoinColumns: [],
                }),
            },
            create: () => new Note(),
            merge: (_: unknown, target: Note, ...sources: object[]) => Object.assign(target, ...sources),
        },
        find: vi.fn(() => Promise.resolve(rows)),
        update: vi.fn(() => Promise.resolve({ affected: rows.length })),
        updateAll: vi.fn(() => Promise.resolve({ affected: rows.length })),
        delete: vi.fn(() => Promise.resolve({ affected: rows.length })),
        deleteAll: vi.fn(() => Promise.resolve({ affected: rows.length })),
        softDelete: vi.fn(() => Promise.resolve({ affected: rows.length })),
        decrement: vi.fn(() => Promise.resolve({ affected: rows.length })),
    };
    return {
        repository: runner.wrapRepository(repository as unknown as Repository<Note>),
        find: repository.find,
        update: repository.update,
        updateAll: repository.updateAll,
        delete: repository.delete,
        deleteAll: repository.deleteAll,
        softDelete: repository.softDelete,
        decrement: repository.decrement,
    };
}

describe('EntityInterceptorRunner', () => {
    it('does not load the rows of a bulk update when no interceptor is registered for the entity', async () => {
        const { repository, find, update } = setup([], [note({ id: 1, isDefault: true })]);

        await repository.update({ isDefault: true }, { isDefault: false });

        expect(find).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith({ isDefault: true }, { isDefault: false });
    });

    it('calls willUpdate() only for the rows which the bulk update changes', async () => {
        const willUpdate = vi.fn();
        const { repository } = setup(
            [{ entities: [Note], willUpdate }],
            [note({ id: 1, isDefault: false }), note({ id: 2, isDefault: true })],
        );

        await repository.update({}, { isDefault: false });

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
        const { repository } = setup([{ entities: [Note], willUpdate, willDelete }], [note({ id: 1 })]);

        await repository.update({ id: 1 }, { deletedAt: new Date() });

        expect(willUpdate).not.toHaveBeenCalled();
        expect(willDelete).toHaveBeenCalledTimes(1);
    });

    it('loads the row of an id which update() gets, and passes the id to TypeORM', async () => {
        const willUpdate = vi.fn();
        const { repository, find, update } = setup(
            [{ entities: [Note], willUpdate }],
            [note({ id: 1, isDefault: true })],
        );

        await repository.update(1, { isDefault: false });

        expect(find.mock.calls[0][0]).toMatchObject({ where: [{ id: 1 }] });
        expect(willUpdate).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledWith(1, { isDefault: false });
    });

    it('loads the rows of the ids which delete() gets', async () => {
        const willDelete = vi.fn();
        const {
            repository,
            find,
            delete: deleteRows,
        } = setup([{ entities: [Note], willDelete }], [note({ id: 1 }), note({ id: 2 })]);

        await repository.delete([1, 2]);

        expect(find.mock.calls[0][0]).toMatchObject({ where: [{ id: 1 }, { id: 2 }] });
        expect(willDelete).toHaveBeenCalledTimes(2);
        expect(deleteRows).toHaveBeenCalledWith([1, 2]);
    });

    it('passes a where condition of delete() through unchanged', async () => {
        const { repository, delete: deleteRows } = setup([{ entities: [Note], willDelete: vi.fn() }], []);

        await repository.delete({ isDefault: true });

        expect(deleteRows).toHaveBeenCalledWith({ isDefault: true });
    });

    it('calls willUpdate() for every row which updateAll() changes', async () => {
        const willUpdate = vi.fn();
        const { repository, find, updateAll } = setup(
            [{ entities: [Note], willUpdate }],
            [note({ id: 1, isDefault: false }), note({ id: 2, isDefault: true })],
        );

        await repository.updateAll({ isDefault: false });

        expect(find.mock.calls[0][0]).toMatchObject({ where: {} });
        expect(willUpdate).toHaveBeenCalledTimes(1);
        expect(willUpdate.mock.calls[0][1]).toMatchObject({ id: 2, isDefault: false });
        expect(updateAll).toHaveBeenCalledWith({ isDefault: false });
    });

    it('calls willDelete() for every row which deleteAll() deletes', async () => {
        const willDelete = vi.fn();
        const { repository, find, deleteAll } = setup(
            [{ entities: [Note], willDelete }],
            [note({ id: 1 }), note({ id: 2 })],
        );

        await repository.deleteAll();

        expect(find.mock.calls[0][0]).toMatchObject({ where: {} });
        expect(willDelete).toHaveBeenCalledTimes(2);
        expect(deleteAll).toHaveBeenCalledWith();
    });

    it('calls willDelete() for the rows which softDelete() gets', async () => {
        const willDelete = vi.fn();
        const { repository, softDelete } = setup([{ entities: [Note], willDelete }], [note({ id: 1 })]);

        await repository.softDelete(1);

        expect(willDelete).toHaveBeenCalledTimes(1);
        expect(willDelete.mock.calls[0][1]).toMatchObject({ id: 1 });
        expect(softDelete).toHaveBeenCalledWith(1);
    });

    it('passes willUpdate() the value which decrement() stores', async () => {
        const willUpdate = vi.fn();
        const { repository, decrement } = setup(
            [{ entities: [Note], willUpdate }],
            [note({ id: 1, count: 5 })],
        );

        await repository.decrement({ id: 1 }, 'count', 2);

        expect(willUpdate).toHaveBeenCalledTimes(1);
        expect(willUpdate.mock.calls[0][1]).toMatchObject({ id: 1, count: 3 });
        expect(willUpdate.mock.calls[0][2]).toMatchObject({ before: { count: 5 }, changedFields: ['count'] });
        expect(decrement).toHaveBeenCalledWith({ id: 1 }, 'count', 2);
    });
});
