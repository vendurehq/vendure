import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
vi.mock('@/vdb/graphql/api.js', () => ({ api }));

import { AssetTagsEditor } from './asset-tags-editor.js';
import { ManageTagsDialog } from './manage-tags-dialog.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

interface TagListOptions {
    skip?: number;
    take?: number;
    filter?: { value: { contains?: string; eq?: string } };
}

const manyTags = [
    ...Array.from({ length: 130 }, (_, index) => `tag-${String(index).padStart(3, '0')}`),
    'zebra',
];
let tags: Array<{ id: string; value: string }>;

// Answers as the server does: `contains` ignores case, `eq` does not, and a page is cut to `take`
function listTags({ skip = 0, take = 100, filter }: TagListOptions = {}) {
    const { contains, eq } = filter?.value ?? {};
    const matches = tags.filter(
        ({ value }) =>
            (contains === undefined || value.toLowerCase().includes(contains.toLowerCase())) &&
            (eq === undefined || value === eq),
    );
    return { tags: { items: matches.slice(skip, skip + take), totalItems: matches.length } };
}

let root: ReturnType<typeof createRoot>;
let container: HTMLElement;

beforeEach(() => {
    tags = manyTags.map((value, index) => ({ id: String(index), value }));
    api.query.mockImplementation(async (_document: unknown, variables: { options?: TagListOptions }) =>
        listTags(variables.options),
    );
    api.mutate.mockResolvedValue({});
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
});

async function render(children: ReactNode) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () =>
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
            </I18nProvider>,
        ),
    );
    await wait(0);
}

/** Lets time pass, then lets the queries that this started answer. */
async function wait(ms: number) {
    await act(() => new Promise(resolve => setTimeout(resolve, ms)));
    await act(() => new Promise(resolve => setTimeout(resolve)));
}

/** Types as a user does, then waits for the search delay and the answer. */
async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
    });
    await wait(350);
}

const inputs = () => Array.from(document.querySelectorAll<HTMLInputElement>('[role="dialog"] input'));
async function click(name: string) {
    act(() =>
        Array.from(document.querySelectorAll('button'))
            .find(button => button.textContent === name || button.getAttribute('aria-label') === name)!
            .click(),
    );
    await wait(0);
}

// OSS-2110 — only the first 100 tags could be managed
describe('ManageTagsDialog', () => {
    it('finds, renames and deletes tags that are not among the first 100', async () => {
        await render(<ManageTagsDialog open onOpenChange={vi.fn()} />);
        expect(inputs().some(input => input.value === 'zebra')).toBe(false);

        await type(inputs()[0], 'zeb');
        await type(
            inputs().find(input => input.value === 'zebra')!,
            'okapi',
        );
        await type(inputs()[0], 'tag-129');
        await click('Delete tag-129');
        await click('Save Changes');

        expect(api.mutate.mock.calls.map(([, variables]) => variables)).toEqual([
            { id: '129' },
            { input: { id: '130', value: 'okapi' } },
        ]);
    });

    it('loads the next tags on request', async () => {
        await render(<ManageTagsDialog open onOpenChange={vi.fn()} />);
        const before = inputs().length;

        await click('Load more');

        expect(inputs().length).toBeGreaterThan(before);
    });
});

describe('AssetTagsEditor', () => {
    const options = () =>
        Array.from(document.querySelectorAll('[role="option"]')).map(option => option.textContent);
    const search = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')!;

    it('finds a tag that is not among the first 100 and does not offer to create it', async () => {
        await render(<AssetTagsEditor selectedTags={[]} onTagsChange={vi.fn()} />);

        await type(search(), 'zebra');

        expect(options()).toEqual(['zebra']);
    });

    it('does not offer to create a tag that is behind the first page of matches', async () => {
        tags.push({ id: 'last', value: 'tag-' });
        await render(<AssetTagsEditor selectedTags={[]} onTagsChange={vi.fn()} />);

        await type(search(), 'tag-');

        expect(options()).toContain('tag-000');
        expect(options()).not.toContain('Create "tag-"');
    });

    it('creates a tag that does not exist', async () => {
        api.mutate.mockResolvedValue({ createTag: { id: 'new', value: 'giraffe' } });
        const onTagsChange = vi.fn();
        await render(<AssetTagsEditor selectedTags={['zebra']} onTagsChange={onTagsChange} />);

        await type(search(), 'giraffe');
        expect(options()).toEqual(['Create "giraffe"']);
        await act(async () => document.querySelector<HTMLElement>('[role="option"]')!.click());

        expect(api.mutate).toHaveBeenCalledWith(expect.anything(), { input: { value: 'giraffe' } });
        expect(onTagsChange).toHaveBeenCalledWith(['zebra', 'giraffe']);
    });
});
