import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DataTableIdFilter } from './data-table-id-filter.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no CSS.escape, which the design system's popup alignment uses.
globalThis.CSS ??= {} as typeof CSS;
CSS.escape ??= (value: string) => value.replace(/[^\w-]/g, char => `\\${char}`);

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const onChange = vi.fn();

let container: HTMLDivElement;
let root: Root;
let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
    onChange.mockClear();
    // jsdom never finishes the popup's opening transition, which blocks the pointer.
    user = userEvent.setup({ pointerEventsCheck: 0 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

const open = (value?: Record<string, unknown>) =>
    act(async () =>
        root.render(
            <I18nProvider i18n={i18n}>
                <DataTableIdFilter value={value} onChange={onChange} />
            </I18nProvider>,
        ),
    );

const input = () => container.querySelector<HTMLInputElement>('input[placeholder]');
const operatorPicker = () => container.querySelector<HTMLElement>('[role="combobox"]')!;
const emitted = () => onChange.mock.lastCall?.[0];

async function typeValue(value: string) {
    await user.clear(input()!);
    await user.type(input()!, value);
}

async function pickOperator(label: string) {
    const option = () =>
        [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
            el => el.textContent?.trim() === label,
        );
    await user.click(operatorPicker());
    await act(() => vi.waitFor(() => expect(option()).toBeDefined()));
    await user.click(option()!);
    await act(() => vi.waitFor(() => expect(operatorPicker().textContent).toContain(label)));
}

// OSS-1942
describe('DataTableIdFilter', () => {
    it.each([
        ['in', ['1', '2'], '1, 2'],
        ['notIn', ['1', '2'], '1, 2'],
        ['in', ['7'], '7'],
        ['in', ['prod-a1', '0193e5c2-7d1f'], 'prod-a1, 0193e5c2-7d1f'],
        ['notIn', ['007'], '007'],
        ['in', [], ''],
    ])('reopens a saved "%s" filter for %j', async (operator, ids, text) => {
        await open({ [operator]: ids });

        expect(input()!.value).toBe(text);
        expect(emitted()).toEqual({ [operator]: ids });
    });

    it.each([
        ['eq', '1'],
        ['notEq', 'prod-a1'],
    ])('reopens a saved "%s" filter', async (operator, id) => {
        await open({ [operator]: id });

        expect(input()!.value).toBe(id);
        expect(emitted()).toEqual({ [operator]: id });
    });

    it('reopens a saved "isNull" filter without an ID field', async () => {
        await open({ isNull: true });

        expect(input()).toBeNull();
        expect(emitted()).toEqual({ isNull: true });
    });

    it('edits a reopened list, without spaces and empty segments', async () => {
        await open({ in: ['1', '2'] });

        await typeValue(' 1 ,, prod-a1,  3, ');

        expect(emitted()).toEqual({ in: ['1', 'prod-a1', '3'] });
    });

    it('keeps the IDs when a reopened list changes between "in" and "notIn"', async () => {
        await open({ in: ['1', '2'] });

        await pickOperator('is not in');

        expect(input()!.value).toBe('1, 2');
        expect(emitted()).toEqual({ notIn: ['1', '2'] });
    });

    it.each([
        ['is in', { in: [] }],
        ['is equal to', { eq: '' }],
    ])('starts with an empty ID field when "isNull" changes to "%s"', async (label, filter) => {
        await open({ isNull: true });

        await pickOperator(label);

        expect(input()!.value).toBe('');
        expect(emitted()).toEqual(filter);
    });
});
