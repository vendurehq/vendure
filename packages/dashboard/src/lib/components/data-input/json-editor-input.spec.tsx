import { i18n } from '@lingui/core';
import { generateMessageId } from '@lingui/message-utils/generateMessageId';
import { I18nProvider } from '@lingui/react';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getInputComponent } from '../../framework/extension-api/input-component-extensions.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/vdb/hooks/use-theme.js', () => ({
    useTheme: () => ({ theme: 'light' }),
    useResolvedTheme: () => 'light',
}));

i18n.loadAndActivate({ locale: 'en', messages: {} });

const cleanups: Array<() => void> = [];

async function renderJsonInput(initialValue: unknown, props: Record<string, unknown> = {}) {
    const Component = getInputComponent('json-editor-form-input') as any;
    const onChange = vi.fn();
    function Field() {
        const [value, setValue] = useState(initialValue);
        return createElement(Component, {
            name: 'data',
            onBlur: vi.fn(),
            ref: vi.fn(),
            ...props,
            value,
            onChange: (next: unknown) => {
                onChange(next);
                setValue(next);
            },
        });
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
    await act(async () => {
        root.render(createElement(I18nProvider, { i18n }, createElement(Field)));
    });
    return { container, onChange };
}

function findText(container: HTMLElement, text: string) {
    return Array.from(container.querySelectorAll('*')).find(
        element => element.children.length === 0 && element.textContent?.replace(/"/g, '') === text,
    ) as HTMLElement;
}

function doubleClick(element: HTMLElement) {
    return act(async () => {
        element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
}

function typeInto(element: HTMLInputElement | HTMLTextAreaElement, text: string) {
    return act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
        setValue?.call(element, text);
        element.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

const json = '{"title":"Hello","count":3}';

describe('json-editor-form-input', () => {
    it('renders a JSON string as a structured editor', async () => {
        const { container, onChange } = await renderJsonInput(json);

        expect(container.querySelector('textarea')).toBeNull();
        for (const text of ['Hello', '3']) {
            expect(findText(container, text)).toBeDefined();
        }
        expect(container.textContent).toContain('title');
        expect(container.textContent).toContain('count');
        expect(onChange).not.toHaveBeenCalled();
    });

    it('calls onChange with a JSON string when a value is edited in the editor', async () => {
        const { container, onChange } = await renderJsonInput(json);
        const value = findText(container, 'Hello');
        expect(value, 'no editable "Hello" value node in the editor').toBeDefined();

        await doubleClick(value);
        const input = container.querySelector('textarea, input') as HTMLTextAreaElement;
        await typeInto(input, 'Goodbye');
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });

        expect(onChange).toHaveBeenCalled();
        const next = onChange.mock.lastCall?.[0];
        expect(typeof next).toBe('string');
        expect(JSON.parse(next)).toEqual({ title: 'Goodbye', count: 3 });
    });

    it('lets the user switch to text editing with a focusable button', async () => {
        const ref = vi.fn();
        const { container, onChange } = await renderJsonInput(json, { ref });
        const button = Array.from(container.querySelectorAll('button')).find(
            element => element.textContent === 'Edit JSON value',
        ) as HTMLButtonElement;
        expect(ref).toHaveBeenLastCalledWith(button);

        await act(async () => button.click());
        const input = container.querySelector('textarea') as HTMLTextAreaElement;
        expect(document.activeElement).toBe(input);
        expect(input.value).toBe(json);

        await typeInto(input, '{"title":"Bye"}');
        expect(onChange).toHaveBeenLastCalledWith('{"title":"Bye"}');
        await act(async () => input.blur());
        expect(container.querySelector('textarea')).toBeNull();
    });

    it.each([
        '{"id":9007199254740993,"title":"Hello"}',
        '{"ratio":0.12345678901234567,"title":"Hello"}',
        '{"huge":1e999,"title":"Hello"}',
        '{"tiny":1e-999,"title":"Hello"}',
        '{"title":"Hello","title":"Bye"}',
        '{"2":"b","1":"a"}',
    ])('keeps %s as text because the editor would change untouched data', async value => {
        const { container } = await renderJsonInput(value);

        expect(container.querySelector('textarea')?.value).toBe(value);
    });

    it.each(['{ "title": "Hello" }', '{"title":"H\\u0065llo"}'])('opens the editor for %s', async value => {
        const { container } = await renderJsonInput(value);

        expect(container.querySelector('textarea')).toBeNull();
        expect(findText(container, 'Hello')).toBeDefined();
    });

    it('keeps the indentation when saving from the editor', async () => {
        const { container, onChange } = await renderJsonInput('{\n    "title": "Hello"\n}');

        await doubleClick(findText(container, 'Hello'));
        const input = container.querySelector('textarea, input') as HTMLTextAreaElement;
        await typeInto(input, 'Bye');
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });

        expect(onChange).toHaveBeenLastCalledWith('{\n    "title": "Bye"\n}');
    });

    it('translates the labels of the editor', async () => {
        i18n.loadAndActivate({
            locale: 'de',
            messages: {
                [generateMessageId('{0, plural, one {# item} other {# items}}', 'json')]: 'Elemente',
            },
        });
        const { container } = await renderJsonInput(json);
        const label = findText(container, 'Elemente');
        await act(async () => i18n.loadAndActivate({ locale: 'en', messages: {} }));

        expect(label).toBeDefined();
    });

    it('opens the editor when long digits are only inside a string', async () => {
        const { container } = await renderJsonInput('{"id":"say \\"9007199254740993\\""}');

        expect(container.querySelector('textarea')).toBeNull();
    });

    it('stays a text field while a valid object is typed', async () => {
        const { container, onChange } = await renderJsonInput('');
        const input = container.querySelector('textarea') as HTMLTextAreaElement;
        await act(async () => input.focus());

        await typeInto(input, '{"a": 1}');

        expect(onChange).toHaveBeenLastCalledWith('{"a": 1}');
        expect(container.querySelector('textarea')).toBe(input);
        expect(document.activeElement).toBe(input);
    });

    it('keeps an invalid JSON value editable as text without overwriting it', async () => {
        const { container, onChange } = await renderJsonInput('{"a": ');
        const input = container.querySelector('textarea, input') as HTMLTextAreaElement;

        expect(input.value).toBe('{"a": ');
        expect(input.disabled || input.readOnly).toBe(false);
        expect(onChange).not.toHaveBeenCalled();

        await typeInto(input, '{"a": 1');
        expect(onChange).toHaveBeenLastCalledWith('{"a": 1');
    });

    it.each(['', null, undefined])('renders the empty value %j without calling onChange', async value => {
        const { onChange } = await renderJsonInput(value);

        expect(onChange).not.toHaveBeenCalled();
    });

    it.each([
        ['disabled', { disabled: true }],
        ['a readonly custom field', { fieldDef: { name: 'data', type: 'text', readonly: true } }],
    ])('offers no way to edit with %s', async (_, props) => {
        const { container, onChange } = await renderJsonInput(json, props);
        const value = findText(container, 'Hello');
        if (value) {
            await doubleClick(value);
        }

        expect(container.querySelector('textarea:not(:disabled), input:not(:disabled)')).toBeNull();
        expect(container.querySelector('.jer-edit-buttons > :not(.jer-copy-pulse)')).toBeNull();
        expect(container.textContent).not.toContain('Edit JSON value');
        expect(onChange).not.toHaveBeenCalled();
    });
});
