import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DataTableStringFilter } from './data-table-string-filter.js';

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const onChange = vi.fn();

let container: HTMLDivElement;
let root: Root;
let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
    onChange.mockClear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // jsdom has no CSS.escape, which the open Select calls to place its popup.
    vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^\w-]/g, char => `\\${char}`) });
    // jsdom never finishes the popup's opening transition, which blocks the pointer.
    user = userEvent.setup({ pointerEventsCheck: 0 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
});

const open = (value?: Record<string, unknown>) =>
    act(async () =>
        root.render(
            <I18nProvider i18n={i18n}>
                <DataTableStringFilter value={value} onChange={onChange} />
            </I18nProvider>,
        ),
    );

const input = () => container.querySelector<HTMLInputElement>('input[placeholder]');
const operatorPicker = () => container.querySelector<HTMLElement>('[role="combobox"]')!;
const emitted = () => onChange.mock.lastCall?.[0];

async function typeValue(value: string) {
    await user.clear(input()!);
    await user.click(input()!);
    await user.paste(value);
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

// OSS-1945
describe('DataTableStringFilter', () => {
    it.each([
        ['in', ['Albania', 'Algeria'], 'Albania, Algeria'],
        ['notIn', ['Albania', 'Algeria'], 'Albania, Algeria'],
        ['in', ['Albania'], 'Albania'],
        ['notIn', ['Åland Islands', '日本', "Côte d'Ivoire"], "Åland Islands, 日本, Côte d'Ivoire"],
        ['in', ['Korea, Republic of', 'Japan'], 'Korea, Republic of, Japan'],
        ['in', [' Albania ', 'New  Zealand'], ' Albania , New  Zealand'],
        ['in', [], ''],
    ])('reopens a saved "%s" filter for %j without changing it', async (operator, values, text) => {
        await open({ [operator]: values });

        expect(emitted()).toEqual({ [operator]: values });
        expect(input()!.value).toBe(text);
    });

    it.each([
        ['eq', 'Albania'],
        ['notEq', 'Albania'],
        ['contains', ' land'],
        ['notContains', 'Korea, Republic of'],
        ['regex', '^A.{1,3}, (b|c)$'],
    ])('reopens a saved "%s" filter without changing it', async (operator, value) => {
        await open({ [operator]: value });

        expect(input()!.value).toBe(value);
        expect(emitted()).toEqual({ [operator]: value });
    });

    it('reopens a saved "isNull" filter without a text field', async () => {
        await open({ isNull: true });

        expect(input()).toBeNull();
        expect(emitted()).toEqual({ isNull: true });
    });

    it('starts a new filter with "contains" and no text', async () => {
        await open();

        expect(input()!.value).toBe('');
        expect(emitted()).toEqual({ contains: '' });
    });

    it('edits a reopened list, without outer spaces and empty segments', async () => {
        await open({ in: ['Albania', 'Algeria'] });

        await typeValue(' Albania ,, Åland Islands,  , Japan, ');

        expect(emitted()).toEqual({ in: ['Albania', 'Åland Islands', 'Japan'] });
    });

    it('keeps the saved list when an edit is typed back', async () => {
        await open({ in: ['Korea, Republic of'] });

        await user.type(input()!, 'x');
        expect(emitted()).toEqual({ in: ['Korea', 'Republic ofx'] });
        await user.type(input()!, '{Backspace}');

        expect(emitted()).toEqual({ in: ['Korea, Republic of'] });
    });

    it('clears a reopened list', async () => {
        await open({ in: ['Albania', 'Algeria'] });

        await user.clear(input()!);

        expect(emitted()).toEqual({ in: [] });
    });

    it('keeps the saved values when a list changes between "in" and "notIn"', async () => {
        await open({ in: ['Korea, Republic of', 'Japan'] });

        await pickOperator('is not in');

        expect(emitted()).toEqual({ notIn: ['Korea, Republic of', 'Japan'] });
    });

    it('turns a list into text for a single-value operator, and back', async () => {
        await open({ in: ['Albania', 'Algeria'] });

        await pickOperator('is equal to');
        expect(emitted()).toEqual({ eq: 'Albania, Algeria' });
        expect(input()!.value).toBe('Albania, Algeria');

        await pickOperator('is in');
        expect(emitted()).toEqual({ in: ['Albania', 'Algeria'] });
    });

    it('splits the text of a single-value operator into a list', async () => {
        await open({ contains: 'Albania, Algeria' });

        await pickOperator('is in');

        expect(emitted()).toEqual({ in: ['Albania', 'Algeria'] });
    });

    it.each([
        ['is in', { in: [] }],
        ['is equal to', { eq: '' }],
    ])('starts with an empty text field when "isNull" changes to "%s"', async (label, filter) => {
        await open({ isNull: true });

        await pickOperator(label);

        expect(emitted()).toEqual(filter);
        expect(input()!.value).toBe('');
    });
});
