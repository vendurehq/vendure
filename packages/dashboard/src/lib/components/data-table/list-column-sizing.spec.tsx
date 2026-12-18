import { addDisplayComponent } from '@/vdb/framework/extension-api/display-component-extensions.js';
import { ColumnDef } from '@tanstack/react-table';
import { renderToStaticMarkup } from 'react-dom/server';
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
                field('name', 'String'),
                field('id', 'ID'),
                field('enabled', 'Boolean'),
                field('price', 'Money'),
                field('createdAt', 'DateTime'),
                field('sku', 'String'),
                field('slug', 'String'),
            ],
            {},
        );
        expect(meta(columns, 'slug').width).toBe('12rem');
        expect(meta(columns, 'name').width).toBe('100%');
        expect(meta(columns, 'featuredAsset').width).toBe('5.5rem');
        expect(meta(columns, 'id').width).toBe('6rem');
        expect(meta(columns, 'enabled').width).toBe('6rem');
        expect(meta(columns, 'price').width).toBe('6.5rem');
        expect(meta(columns, 'createdAt').width).toBe('11rem');
        expect(meta(columns, 'sku').width).toBe('9rem');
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
        expect(meta(columns, 'name')).toMatchObject({ width: '100%', minWidth: '10rem' });
    });

    it('makes the first visible text column without a width the main column, and gives the others a text width', () => {
        const columns = sizeListColumns(
            [
                field('id', 'ID'),
                field('description', 'String'),
                field('name', 'String'),
                field('email', 'String'),
            ],
            { description: false },
        );
        expect(meta(columns, 'name')).toMatchObject({ width: '100%', minWidth: '9.25rem' });
        expect(meta(columns, 'description').width).toBe('7rem');
        expect(meta(columns, 'email').width).toBe('7rem');
        expect(meta(columns, 'email').minWidth).toBeUndefined();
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
        expect(meta(columns, 'title').width).toBe('7rem');
        expect(meta(columns, 'name')).toMatchObject({ width: '100%', minWidth: '10rem' });
    });

    it('leaves the selection, actions and drag handle columns as they are', () => {
        const own = ['selection', 'actions', '__drag_handle__'].map(id => ({ id, cell: () => null }));
        const columns = sizeListColumns(own, {});
        columns.forEach((column, i) => expect(column).toBe(own[i]));
    });

    it('gives a state its badge width and never makes it the main column', () => {
        const columns = sizeListColumns([field('state', 'String'), field('code', 'String')], {});
        expect(meta(columns, 'state').width).toBe('10rem');
        expect(meta(columns, 'code').width).toBe('100%');
    });

    it('makes a code the main column when no name comes before it', () => {
        const columns = sizeListColumns(
            [field('id', 'ID'), field('code', 'String'), field('token', 'String')],
            {},
        );
        expect(meta(columns, 'code').width).toBe('100%');
        expect(meta(columns, 'token').width).toBe('9rem');
    });

    it('gives a column without field info a text width, and no other meta', () => {
        const columns = sizeListColumns([field('name', 'String'), { id: 'extra', cell: () => null }], {});
        expect(columns[1].meta).toEqual({ width: '7rem' });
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

    /** The text sizes of the lines in a loading cell. */
    const lines = (cell: React.ReactNode) =>
        Array.from(
            renderToStaticMarkup(cell).matchAll(/data-skeleton="line"[^>]*/g),
            ([line]) => /text-(?:sm|xs)/.exec(line)?.[0],
        );

    it('draws a date and its time for each date column without a cell of its own', () => {
        const cells = listSkeletonCells([
            field('createdAt', 'DateTime'),
            field('lastUsedAt', 'DateTime', { hasCustomCell: true }),
        ]);
        expect(Object.keys(cells)).toEqual(['createdAt']);
        expect(lines(cells.createdAt)).toEqual(['text-sm', 'text-xs']);
    });

    it('draws one line for a date column once an extension has registered its display component', () => {
        const displayComponentId = 'sizing-page_list-table_createdAt';
        const { createdAt } = listSkeletonCells([field('createdAt', 'DateTime', { displayComponentId })]);
        expect(lines(createdAt)).toHaveLength(2);

        addDisplayComponent({
            pageId: 'sizing-page',
            blockId: 'list-table',
            field: 'createdAt',
            component: () => <span>2 hours ago</span>,
        });
        expect(lines(createdAt)).toHaveLength(1);
    });
});
