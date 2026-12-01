import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MultiSelect } from './multi-select.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has neither; Base UI uses both when it opens a list.
if (!(window as any).PointerEvent) {
    (window as any).PointerEvent = class extends MouseEvent {};
}
Element.prototype.scrollIntoView ??= () => {};

// Stands in for a catalog of another language, so an untranslated text fails.
vi.mock('@lingui/react', () => ({
    useLingui: () => ({ _: (d: { message?: string; id: string }) => `translated: ${d.message ?? d.id}` }),
}));

const items = [
    { value: '1', label: 'Austria' },
    { value: '2', label: 'Germany' },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
});

function render(element: React.ReactElement) {
    act(() => root.render(element));
}

async function search(text: string) {
    const input = container.querySelector('input:not([aria-hidden="true"])') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        input.focus();
        input.click();
    });
    await act(async () => {
        setValue.call(input, text);
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    });
}

// Base UI appends a word joiner, so screen readers announce a repeated text again.
const emptyText = () =>
    document.querySelector('[data-slot="combobox-empty"]')?.textContent?.replace('\u2060', '');

describe('MultiSelect texts', () => {
    // OSS-1794: the empty list of a searchable single select showed the search placeholder.
    it.each([
        ['multiple', true],
        ['single', false],
    ])('says that a search without a match has no results (%s)', async (_mode, multiple) => {
        render(
            <MultiSelect
                multiple={multiple}
                value={multiple ? [] : ''}
                onChange={() => {}}
                items={items}
                showSearch
                searchPlaceholder="Search countries..."
            />,
        );

        await search('zzz');

        expect(emptyText()).toBe('translated: No results found');
    });

    it.each([
        ['multiple', { multiple: true, value: [] }],
        ['single with search', { multiple: false, value: '', showSearch: true }],
    ])('translates the default placeholder of the input (%s)', (_mode, props) => {
        render(<MultiSelect {...(props as any)} onChange={() => {}} items={items} />);

        expect(container.querySelector('input')?.placeholder).toBe('translated: Select items');
    });

    it('translates the default placeholder of the select trigger', () => {
        render(<MultiSelect multiple={false} value="" onChange={() => {}} items={items} />);

        expect(container.textContent).toContain('translated: Select items');
    });
});
