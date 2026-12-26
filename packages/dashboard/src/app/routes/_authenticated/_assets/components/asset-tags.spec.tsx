import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
let isHeld: (options: TagListOptions) => boolean;
let released: Promise<void>;
let release: () => void;

/** Holds back the answers to the requests that match, until `release()`. */
function hold(matches: typeof isHeld) {
    isHeld = matches;
    released = new Promise(resolve => (release = resolve));
}

// Answers as the server does: `contains` ignores case, `eq` does not, the tags are in the order of
// their values, and a page is cut to `take`
function listTags({ skip = 0, take = 100, filter }: TagListOptions = {}) {
    const { contains, eq } = filter?.value ?? {};
    const matches = tags
        .filter(
            ({ value }) =>
                (contains === undefined || value.toLowerCase().includes(contains.toLowerCase())) &&
                (eq === undefined || value === eq),
        )
        .sort((a, b) => a.value.localeCompare(b.value));
    return { tags: { items: matches.slice(skip, skip + take), totalItems: matches.length } };
}

let root: ReturnType<typeof createRoot>;
let container: HTMLElement;

beforeEach(() => {
    tags = manyTags.map((value, index) => ({ id: String(index), value }));
    isHeld = () => false;
    api.query.mockImplementation(async (_document: unknown, { options }: { options: TagListOptions }) => {
        if (isHeld(options)) {
            await released;
        }
        return listTags(options);
    });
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
    // `keepPreviousData` is the default of the Dashboard, see `app-providers.tsx`
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, placeholderData: keepPreviousData } },
    });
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
async function type(input: HTMLInputElement, value: string, delay = 350) {
    await act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
    });
    await wait(delay);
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
        // The first input is the search
        expect(inputs()).toHaveLength(1 + 25);

        await click('Load more');

        expect(inputs()).toHaveLength(1 + 50);
    });
});

describe('AssetTagsEditor', () => {
    const options = () =>
        Array.from(document.querySelectorAll('[role="option"]')).map(option => option.textContent);
    const isNextPage = ({ skip = 0 }: TagListOptions) => skip > 0;
    const search = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')!;

    it('finds a tag that is not among the first 100 and does not offer to create it', async () => {
        await render(<AssetTagsEditor selectedTags={[]} onTagsChange={vi.fn()} />);

        await type(search(), 'zebra');

        expect(options()).toEqual(['zebra']);
    });

    it('does not offer to create a tag that is behind the first page of matches', async () => {
        for (let index = 0; index < 30; index++) {
            tags.push({ id: `partial-${index}`, value: `a zebra ${index}` });
        }
        hold(isNextPage);
        await render(<AssetTagsEditor selectedTags={[]} onTagsChange={vi.fn()} />);

        await type(search(), 'zebra');

        expect(options()).toHaveLength(25);
        expect(options()).not.toContain('zebra');
        expect(options()).not.toContain('Create "zebra"');
    });

    it('keeps the offer to create a tag while the next matches load', async () => {
        hold(isNextPage);
        await render(<AssetTagsEditor selectedTags={[]} onTagsChange={vi.fn()} />);

        await type(search(), 'tag');
        expect(api.query).toHaveBeenLastCalledWith(expect.anything(), {
            options: expect.objectContaining({ skip: 25, filter: { value: { contains: 'tag' } } }),
        });
        expect(options()).toHaveLength(1 + 25);
        expect(options()[0]).toBe('Create "tag"');

        release();
        await wait(0);
        expect(options().length).toBeGreaterThan(1 + 25);
        expect(options()[0]).toBe('Create "tag"');
    });

    it('does not offer to create a tag before the answer for the typed text', async () => {
        await render(<AssetTagsEditor selectedTags={[]} onTagsChange={vi.fn()} />);
        await type(search(), 'giraffe');
        expect(options()).toEqual(['Create "giraffe"']);

        hold(() => true);
        await type(search(), 'okapi', 0);
        expect(options().join()).not.toContain('Create');
        await wait(350);
        expect(options().join()).not.toContain('Create');

        release();
        await wait(0);
        expect(options()).toEqual(['Create "okapi"']);

        // The answer from before the tag existed is not used again
        tags.push({ id: 'new', value: 'giraffe' });
        hold(() => true);
        await type(search(), 'giraffe');
        expect(options().join()).not.toContain('Create');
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
