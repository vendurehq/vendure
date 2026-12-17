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

// OSS-2013
describe('MultiSelect id', () => {
    const modes = [
        ['multiple', { multiple: true, value: [] }, 'INPUT'],
        ['single with search', { multiple: false, value: '', showSearch: true }, 'INPUT'],
        ['single', { multiple: false, value: '' }, 'BUTTON'],
    ] as const;

    const elementsWithId = (id: string) =>
        Array.from(document.querySelectorAll('[id]')).filter(element => element.id === id);

    it.each(modes)('gives the id to the control that a label names (%s)', (_mode, props, tagName) => {
        render(
            <>
                <label htmlFor="country">Country</label>
                <MultiSelect {...(props as any)} id="country" onChange={() => {}} items={items} />
            </>,
        );

        const control = document.getElementById('country') as HTMLInputElement;
        expect(control.tagName).toBe(tagName);
        expect(control.getAttribute('role')).toBe('combobox');
        expect(Array.from(control.labels ?? []).map(label => label.textContent)).toEqual(['Country']);
        expect(elementsWithId('country')).toHaveLength(1);
    });

    it.each(modes)('gives each control its own id without an id (%s)', (_mode, props) => {
        render(
            <>
                <MultiSelect {...(props as any)} onChange={() => {}} items={items} />
                <MultiSelect {...(props as any)} onChange={() => {}} items={items} />
            </>,
        );

        const ids = Array.from(container.querySelectorAll('[role="combobox"]')).map(element => element.id);
        expect(ids).toHaveLength(2);
        expect(ids.every(Boolean)).toBe(true);
        expect(new Set(ids).size).toBe(2);
        for (const id of ids) {
            expect(elementsWithId(id)).toHaveLength(1);
        }
    });

    it('keeps the name of the search input while its list is open', async () => {
        render(
            <>
                <label htmlFor="country">Country</label>
                <MultiSelect multiple value={[]} id="country" onChange={() => {}} items={items} />
            </>,
        );

        await search('Aus');

        const input = document.getElementById('country') as HTMLInputElement;
        expect(input.getAttribute('aria-expanded')).toBe('true');
        const names = (input.getAttribute('aria-labelledby') ?? '')
            .split(' ')
            .filter(Boolean)
            .map(id => document.getElementById(id)?.textContent);
        expect(names).toEqual(['Country']);
    });
    it.each(modes)('locks the control only when disabled (%s)', (_mode, props) => {
        render(
            <>
                <MultiSelect {...(props as any)} id="locked" disabled onChange={() => {}} items={items} />
                <MultiSelect {...(props as any)} id="open" onChange={() => {}} items={items} />
            </>,
        );

        expect((document.getElementById('locked') as HTMLInputElement).disabled).toBe(true);
        expect((document.getElementById('open') as HTMLInputElement).disabled).toBe(false);
    });
});
