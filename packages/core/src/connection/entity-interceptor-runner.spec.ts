import { DeepPartial } from '@vendure/common/lib/shared-types';
import { QueryRunner } from 'typeorm';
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
    removedAt: Date | null;
}

class Other extends VendureEntity {}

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

function setup(
    interceptors: EntityInterceptor[],
    rows: Note[],
    deleteDateColumn?: ReturnType<typeof column>,
    connectionOptions: object = {},
) {
    const writes = {
        update: vi.fn(() => Promise.resolve({ affected: rows.length })),
        updateAll: vi.fn(() => Promise.resolve({ affected: rows.length })),
        delete: vi.fn(() => Promise.resolve({ affected: rows.length })),
        deleteAll: vi.fn(() => Promise.resolve({ affected: rows.length })),
        softDelete: vi.fn(() => Promise.resolve({ affected: rows.length })),
        decrement: vi.fn(() => Promise.resolve({ affected: rows.length })),
    };
    const find = vi.fn((_target: unknown, _options: unknown) => Promise.resolve(rows));
    const metadata = {
        target: Note,
        columns: [
            column('id'),
            column('isDefault'),
            column('count'),
            column('deletedAt'),
            column('removedAt'),
        ],
        deleteDateColumn,
        relationsWithJoinColumns: [],
        ensureEntityIdMap: (id: unknown) => ({ id }),
        findColumnWithPropertyPath: (propertyPath: keyof Note) => column(propertyPath),
    };
    const queryRunner = {
        manager: {},
        connection: {
            createEntityManager: () => ({
                connection: { getMetadata: () => metadata, options: connectionOptions },
                create: () => new Note(),
                merge: (_: unknown, target: Note, ...sources: object[]) => Object.assign(target, ...sources),
                find,
                ...writes,
            }),
        },
    };
    const runner = new EntityInterceptorRunner(
        { entityOptions: { entityInterceptors: interceptors } } as any,
        {
            getRunningTransaction: (qr: unknown) =>
                qr === queryRunner ? { ctx: RequestContext.empty(), apiInput: undefined } : undefined,
        } as any,
    );
    return {
        runner,
        manager: runner.managerOf(queryRunner as unknown as QueryRunner),
        queryRunner,
        find,
        ...writes,
    };
}

describe('EntityInterceptorRunner', () => {
    it('returns the manager of the query runner when no interceptor is registered', () => {
        const { manager, queryRunner } = setup([], []);

        expect(manager).toBe(queryRunner.manager);
    });

    it('does not load the rows of a bulk update when no interceptor is registered for the entity', async () => {
        const { manager, find, update } = setup(
            [{ entities: [Other], willUpdate: vi.fn() }],
            [note({ id: 1, isDefault: true })],
        );

        await manager.update(Note, { isDefault: true }, { isDefault: false });

        expect(find).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(Note, { isDefault: true }, { isDefault: false });
    });

    it('calls willUpdate() only for the rows which the bulk update changes', async () => {
        const willUpdate = vi.fn();
        const { manager } = setup(
            [{ entities: [Note], willUpdate }],
            [note({ id: 1, isDefault: false }), note({ id: 2, isDefault: true })],
        );

        await manager.update(Note, [1, 2], { isDefault: false });

        expect(willUpdate).toHaveBeenCalledTimes(1);
        expect(willUpdate.mock.calls[0][1]).toMatchObject({ id: 2, isDefault: false });
        expect(willUpdate.mock.calls[0][2]).toMatchObject({
            before: { id: 2, isDefault: true },
            changedFields: ['isDefault'],
        });
    });

    it('does not load the rows of a bulk update when the interceptor has no hook which it calls', async () => {
        const { manager, find, update } = setup(
            [{ entities: [Note], willCreate: vi.fn() }],
            [note({ id: 1, isDefault: true })],
        );

        await manager.update(Note, { isDefault: true }, { isDefault: false });

        expect(find).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(Note, { isDefault: true }, { isDefault: false });
    });

    it('returns one manager for each query runner, also for a nested transaction', () => {
        const { runner, manager, queryRunner } = setup([{ entities: [Note], willUpdate: vi.fn() }], []);

        expect(runner.managerOf(queryRunner as unknown as QueryRunner)).toBe(manager);
    });

    it('runs no hook for criteria which are empty once TypeORM drops their undefined values', async () => {
        const willUpdate = vi.fn();
        const { manager, find } = setup([{ entities: [Note], willUpdate }], [note({ id: 1 })], undefined, {
            invalidWhereValuesBehavior: { undefined: 'ignore' },
        });

        await manager.update(Note, { id: undefined }, { isDefault: false });

        expect(find).not.toHaveBeenCalled();
        expect(willUpdate).not.toHaveBeenCalled();
    });

    it('runs no hook for empty criteria, which TypeORM rejects', async () => {
        const willUpdate = vi.fn();
        const willDelete = vi.fn();
        const { manager, find } = setup([{ entities: [Note], willUpdate, willDelete }], [note({ id: 1 })]);

        await manager.update(Note, {}, { isDefault: false });
        await manager.delete(Note, []);
        await manager.softDelete(Note, [{}]);

        expect(find).not.toHaveBeenCalled();
        expect(willUpdate).not.toHaveBeenCalled();
        expect(willDelete).not.toHaveBeenCalled();
    });

    it('calls willDelete() for a bulk update which sets a delete date column of another name', async () => {
        const willUpdate = vi.fn();
        const willDelete = vi.fn();
        const { manager } = setup(
            [{ entities: [Note], willUpdate, willDelete }],
            [note({ id: 1, removedAt: null })],
            column('removedAt'),
        );

        await manager.update(Note, 1, { removedAt: new Date() });

        expect(willUpdate).not.toHaveBeenCalled();
        expect(willDelete).toHaveBeenCalledTimes(1);
    });

    it('calls willDelete(), not willUpdate(), for a bulk update which sets deletedAt', async () => {
        const willUpdate = vi.fn();
        const willDelete = vi.fn();
        const { manager } = setup([{ entities: [Note], willUpdate, willDelete }], [note({ id: 1 })]);

        await manager.update(Note, { id: 1 }, { deletedAt: new Date() });

        expect(willUpdate).not.toHaveBeenCalled();
        expect(willDelete).toHaveBeenCalledTimes(1);
    });

    it('loads the row of an id which update() gets, and passes the id to TypeORM', async () => {
        const willUpdate = vi.fn();
        const { manager, find, update } = setup(
            [{ entities: [Note], willUpdate }],
            [note({ id: 1, isDefault: true })],
        );

        await manager.update(Note, 1, { isDefault: false });

        expect(find.mock.calls[0][1]).toMatchObject({ where: [{ id: 1 }] });
        expect(willUpdate).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledWith(Note, 1, { isDefault: false });
    });

    it('loads the rows of the ids which delete() gets', async () => {
        const willDelete = vi.fn();
        const {
            manager,
            find,
            delete: deleteRows,
        } = setup([{ entities: [Note], willDelete }], [note({ id: 1 }), note({ id: 2 })]);

        await manager.delete(Note, [1, 2]);

        expect(find.mock.calls[0][1]).toMatchObject({ where: [{ id: 1 }, { id: 2 }] });
        expect(willDelete).toHaveBeenCalledTimes(2);
        expect(deleteRows).toHaveBeenCalledWith(Note, [1, 2]);
    });

    it('passes a where condition of delete() through unchanged', async () => {
        const { manager, delete: deleteRows } = setup([{ entities: [Note], willDelete: vi.fn() }], []);

        await manager.delete(Note, { isDefault: true });

        expect(deleteRows).toHaveBeenCalledWith(Note, { isDefault: true });
    });

    it('calls willUpdate() for every row which updateAll() changes', async () => {
        const willUpdate = vi.fn();
        const { manager, find, updateAll } = setup(
            [{ entities: [Note], willUpdate }],
            [note({ id: 1, isDefault: false }), note({ id: 2, isDefault: true })],
        );

        await manager.updateAll(Note, { isDefault: false });

        expect(find.mock.calls[0][1]).toMatchObject({ where: {} });
        expect(willUpdate).toHaveBeenCalledTimes(1);
        expect(willUpdate.mock.calls[0][1]).toMatchObject({ id: 2, isDefault: false });
        expect(updateAll).toHaveBeenCalledWith(Note, { isDefault: false });
    });

    it('calls willDelete() for every row which deleteAll() deletes', async () => {
        const willDelete = vi.fn();
        const { manager, find, deleteAll } = setup(
            [{ entities: [Note], willDelete }],
            [note({ id: 1 }), note({ id: 2 })],
        );

        await manager.deleteAll(Note);

        expect(find.mock.calls[0][1]).toMatchObject({ where: {} });
        expect(willDelete).toHaveBeenCalledTimes(2);
        expect(deleteAll).toHaveBeenCalledWith(Note);
    });

    it('calls willDelete() for the rows which softDelete() gets', async () => {
        const willDelete = vi.fn();
        const { manager, softDelete } = setup([{ entities: [Note], willDelete }], [note({ id: 1 })]);

        await manager.softDelete(Note, 1);

        expect(willDelete).toHaveBeenCalledTimes(1);
        expect(willDelete.mock.calls[0][1]).toMatchObject({ id: 1 });
        expect(softDelete).toHaveBeenCalledWith(Note, 1);
    });

    it('passes willUpdate() the value which decrement() stores', async () => {
        const willUpdate = vi.fn();
        const { manager, decrement } = setup([{ entities: [Note], willUpdate }], [note({ id: 1, count: 5 })]);

        await manager.decrement(Note, { id: 1 }, 'count', 2);

        expect(willUpdate).toHaveBeenCalledTimes(1);
        expect(willUpdate.mock.calls[0][1]).toMatchObject({ id: 1, count: 3 });
        expect(willUpdate.mock.calls[0][2]).toMatchObject({ before: { count: 5 }, changedFields: ['count'] });
        expect(decrement).toHaveBeenCalledWith(Note, { id: 1 }, 'count', 2);
    });
});
