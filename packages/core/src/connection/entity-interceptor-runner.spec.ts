import { DeepPartial } from '@vendure/common/lib/shared-types';
import { In, Repository } from 'typeorm';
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
        metadata: {
            target: Note,
            primaryColumns: [{ createValueMap: (value: unknown) => ({ id: value }) }],
        },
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
        delete: vi.fn(() => Promise.resolve({ affected: rows.length })),
    };
    return {
        repository: runner.wrapRepository(repository as unknown as Repository<Note>),
        find: repository.find,
        update: repository.update,
        delete: repository.delete,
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

    it('turns the id of update() into a where condition, as TypeORM does', async () => {
        const willUpdate = vi.fn();
        const { repository, find, update } = setup(
            [{ entities: [Note], willUpdate }],
            [note({ id: 1, isDefault: true })],
        );

        await repository.update(1, { isDefault: false });

        expect(find.mock.calls[0][0]).toMatchObject({ where: { id: 1 } });
        expect(willUpdate).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledWith({ id: 1 }, { isDefault: false });
    });

    it('turns the ids of delete() into an In condition', async () => {
        const willDelete = vi.fn();
        const {
            repository,
            find,
            delete: deleteRows,
        } = setup([{ entities: [Note], willDelete }], [note({ id: 1 }), note({ id: 2 })]);

        await repository.delete([1, 2]);

        expect(find.mock.calls[0][0]).toMatchObject({ where: { id: In([1, 2]) } });
        expect(willDelete).toHaveBeenCalledTimes(2);
        expect(deleteRows).toHaveBeenCalledWith({ id: In([1, 2]) });
    });

    it('passes a where condition of delete() through unchanged', async () => {
        const { repository, delete: deleteRows } = setup([{ entities: [Note], willDelete: vi.fn() }], []);

        await repository.delete({ isDefault: true });

        expect(deleteRows).toHaveBeenCalledWith({ isDefault: true });
    });
});
