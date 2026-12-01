import { ColumnDef } from '@tanstack/react-table';
import { describe, expect, it } from 'vitest';

import { listSkeletonCells, sizeListColumns } from './list-column-sizing.js';

function field(name: string, type: string, extra: Record<string, unknown> = {}) {
    return {
        id: name,
        meta: { fieldInfo: { name, type, nullable: true, list: false, isScalar: true }, ...extra },
    };
}

const meta = (columns: Array<ColumnDef<any, any>>, id: string) =>
    columns.find(column => column.id === id)?.meta as Record<string, unknown>;

describe('sizeListColumns', () => {
    it('gives a column with a known content width that width', () => {
        const columns = sizeListColumns(
            [
                field('featuredAsset', 'Asset'),
                field('id', 'ID'),
                field('enabled', 'Boolean'),
                field('price', 'Money'),
                field('createdAt', 'DateTime'),
                field('sku', 'String'),
                field('name', 'String'),
            ],
            {},
        );
        expect(meta(columns, 'featuredAsset').width).toBe('5.5rem');
        expect(meta(columns, 'id').width).toBe('6rem');
        expect(meta(columns, 'enabled').width).toBe('7rem');
        expect(meta(columns, 'price').width).toBe('7rem');
        expect(meta(columns, 'createdAt').width).toBe('11rem');
        expect(meta(columns, 'sku').width).toBe('12rem');
        expect(meta(columns, 'name').width).toBeUndefined();
    });

    it('keeps the width and minimum width a column sets', () => {
        const columns = sizeListColumns(
            [
                field('featuredAsset', 'Asset', { width: '7rem' }),
                field('slug', 'String', { width: '14rem' }),
                field('name', 'String', { minWidth: '10rem' }),
            ],
            {},
        );
        expect(meta(columns, 'featuredAsset').width).toBe('7rem');
        expect(meta(columns, 'slug').width).toBe('14rem');
        expect(meta(columns, 'name')).toMatchObject({ minWidth: '10rem' });
        expect(meta(columns, 'name').width).toBeUndefined();
    });

    it('makes the first visible column without a width the main column', () => {
        const columns = sizeListColumns(
            [
                field('id', 'ID'),
                field('description', 'String'),
                field('name', 'String'),
                field('email', 'String'),
            ],
            { description: false },
        );
        expect(meta(columns, 'name').minWidth).toBe('9rem');
        expect(meta(columns, 'description').minWidth).toBeUndefined();
        expect(meta(columns, 'email').minWidth).toBeUndefined();
        expect(meta(columns, 'email').width).toBeUndefined();
    });

    it('prefers a column that sets its own minimum width as the main column', () => {
        const columns = sizeListColumns(
            [
                field('code', 'String', { width: undefined }),
                field('title', 'String'),
                field('name', 'String', { minWidth: '10rem' }),
            ],
            {},
        );
        expect(meta(columns, 'title').minWidth).toBeUndefined();
        expect(meta(columns, 'name').minWidth).toBe('10rem');
    });

    it('leaves the selection, actions and drag handle columns as they are', () => {
        const own = ['selection', 'actions', '__drag_handle__'].map(id => ({ id, cell: () => null }));
        const columns = sizeListColumns(own, {});
        columns.forEach((column, i) => expect(column).toBe(own[i]));
    });

    it('leaves a column without meta and without a new width without meta', () => {
        const columns = sizeListColumns([field('name', 'String'), { id: 'extra', cell: () => null }], {});
        expect(columns[1].meta).toBeUndefined();
    });

    it('wraps each cell once, so a cell keeps its component type across renders', () => {
        const cell = () => 'x';
        const [first] = sizeListColumns([{ ...field('name', 'String'), cell }], {});
        const [second] = sizeListColumns([{ ...field('name', 'String'), cell }], {});
        expect(first.cell).not.toBe(cell);
        expect(first.cell).toBe(second.cell);
    });
});

describe('listSkeletonCells', () => {
    it('draws a thumbnail for each image column', () => {
        const cells = listSkeletonCells([field('featuredAsset', 'Asset'), field('name', 'String')]);
        expect(Object.keys(cells)).toEqual(['featuredAsset']);
    });
});
