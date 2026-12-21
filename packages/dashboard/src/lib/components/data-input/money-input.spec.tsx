import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MoneyInput } from './money-input.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// The precision the reporter had configured. Every hook which needs it reads it from the
// server config, so mocking that one seam covers both the display and the minor-unit
// conversion.
const precisionOf = vi.hoisted(() => ({ value: 3 }));

vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({ moneyStrategyPrecision: precisionOf.value }),
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ market: { currencyCode: 'USD' }, store: undefined }),
}));

vi.mock('@/vdb/hooks/use-display-locale.js', () => ({
    useDisplayLocale: () => ({ bcp47Tag: 'en-US', isRTL: false }),
}));

const containers: HTMLElement[] = [];

async function renderMoneyInput(
    value: number | undefined,
    props: { allowEmpty?: boolean; type?: 'money' | 'percentage'; onBlur?: () => void } = {},
) {
    const onChange = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(createElement(MoneyInput, { value, onChange, ...props } as any));
    });
    const input = container.querySelector('input') as HTMLInputElement;
    return {
        input,
        onChange,
        // jsdom fires focusin/focusout alongside focus/blur, which is what React 19 listens
        // for at the root container.
        focus: () => act(async () => input.focus()),
        blur: () => act(async () => input.blur()),
        type: (text: string) =>
            act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }),
        press: (key: string) =>
            act(async () => {
                input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
            }),
        unmount: () => act(() => root.unmount()),
    };
}

afterEach(() => {
    precisionOf.value = 3;
    for (const container of containers.splice(0)) {
        container.remove();
    }
});

// #5447 — MoneyInput hardcoded 2 decimals and a 0.01 step, so at moneyStrategyPrecision 3
// a stored 275 displayed as 0.28 and a focus/blur with no typing wrote 280 back.
describe('MoneyInput at moneyStrategyPrecision 3', () => {
    it('displays 275 minor units as 0.275', async () => {
        const { input, unmount } = await renderMoneyInput(275);
        expect(input.value).toBe('0.275');
        unmount();
    });

    it('leaves the value unchanged when the field is focused and blurred without typing', async () => {
        const { input, onChange, focus, blur, unmount } = await renderMoneyInput(275);
        await focus();
        await blur();
        for (const call of onChange.mock.calls) {
            expect(call[0]).toBe(275);
        }
        expect(input.value).toBe('0.275');
        unmount();
    });

    it('steps by the smallest unit of the precision on ArrowUp', async () => {
        const { input, onChange, focus, press, unmount } = await renderMoneyInput(275);
        await focus();
        await press('ArrowUp');
        expect(onChange).toHaveBeenLastCalledWith(276);
        expect(input.value).toBe('0.276');
        unmount();
    });
});

describe('MoneyInput with allowEmpty', () => {
    it('shows no amount as an empty input', async () => {
        const { input, unmount } = await renderMoneyInput(undefined, { allowEmpty: true });
        expect(input.value).toBe('');
        unmount();
    });

    it('reports a cleared amount as undefined and keeps the input empty on blur', async () => {
        const { input, onChange, focus, type, blur, unmount } = await renderMoneyInput(275, {
            allowEmpty: true,
        });
        await focus();
        await type('');
        await blur();
        expect(onChange).toHaveBeenLastCalledWith(undefined);
        expect(onChange).not.toHaveBeenCalledWith(0);
        expect(input.value).toBe('');
        unmount();
    });

    it('still treats a cleared amount as zero without the option', async () => {
        const { input, onChange, focus, type, blur, unmount } = await renderMoneyInput(275);
        await focus();
        await type('');
        await blur();
        expect(onChange).toHaveBeenLastCalledWith(0);
        expect(input.value).toBe('0.000');
        unmount();
    });
});

describe('MoneyInput as a percentage', () => {
    it('reads and writes the percentage itself, not minor units', async () => {
        const { input, onChange, focus, type, blur, unmount } = await renderMoneyInput(12.5, {
            type: 'percentage',
            allowEmpty: true,
        });
        expect(input.value).toBe('12.5');
        await focus();
        await type('20');
        await blur();
        expect(onChange).toHaveBeenLastCalledWith(20);
        expect(input.value).toBe('20');
        unmount();
    });

    it('shows a percent sign instead of a currency symbol, and keeps an empty input empty', async () => {
        const { input, onChange, focus, type, blur, unmount } = await renderMoneyInput(undefined, {
            type: 'percentage',
            allowEmpty: true,
        });
        expect(input.parentElement?.textContent).toContain('%');
        expect(input.parentElement?.textContent).not.toContain('$');
        await focus();
        await type('');
        await blur();
        expect(onChange).toHaveBeenLastCalledWith(undefined);
        expect(input.value).toBe('');
        unmount();
    });
});

describe('MoneyInput blur', () => {
    it('calls the onBlur of the form field', async () => {
        const onBlur = vi.fn();
        const { focus, blur, unmount } = await renderMoneyInput(100, { onBlur });
        await focus();
        await blur();
        expect(onBlur).toHaveBeenCalledTimes(1);
        unmount();
    });
});

describe('MoneyInput percentage validation', () => {
    it('accepts a fractional percentage without a step mismatch', async () => {
        const { input, unmount } = await renderMoneyInput(12.5, { type: 'percentage', allowEmpty: true });
        expect(input.step).toBe('any');
        expect(input.validity.stepMismatch).toBe(false);
        unmount();
    });

    it('reports 0 and above 100 as no value, and marks the input invalid', async () => {
        const { input, onChange, focus, type, blur, unmount } = await renderMoneyInput(12.5, {
            type: 'percentage',
            allowEmpty: true,
        });
        await focus();
        for (const text of ['0', '101']) {
            await type(text);
            expect(onChange).toHaveBeenLastCalledWith(undefined);
            expect(input.getAttribute('aria-invalid')).toBe('true');
        }
        await blur();
        expect(input.value).toBe('101');
        await focus();
        await type('100');
        expect(onChange).toHaveBeenLastCalledWith(100);
        expect(input.getAttribute('aria-invalid')).toBeNull();
        unmount();
    });
});

describe('MoneyInput blur order', () => {
    it('calls the onBlur of the form field after the value is committed', async () => {
        const calls: string[] = [];
        const onBlur = vi.fn(() => calls.push('blur'));
        const { onChange, focus, type, blur, unmount } = await renderMoneyInput(100, { onBlur });
        onChange.mockImplementation(() => calls.push('change'));
        await focus();
        await type('5');
        calls.length = 0;
        await blur();
        expect(calls).toEqual(['change', 'blur']);
        unmount();
    });
});

// The same text rules as every price input: see parse-price-text.spec.ts. This spec runs at
// precision 3.
describe('MoneyInput reads typed text with the price parser', () => {
    it.each([
        ['12,50', 12500],
        ['1,234.50', 1234500],
        ['1.234,50', 1234500],
        ['1,234,567', 1234567000],
        ['5.', 5000],
        ['0', 0],
    ])('reads %s as %d', async (text, minor) => {
        const { input, onChange, focus, type, blur, unmount } = await renderMoneyInput(100, {
            allowEmpty: true,
        });
        await focus();
        await type(text);
        expect(onChange).toHaveBeenLastCalledWith(minor);
        await blur();
        expect(onChange).toHaveBeenLastCalledWith(minor);
        expect(input.value).toBe((minor / 1000).toFixed(3));
        unmount();
    });

    it.each(['.', '1.2345', '1,234', '1,23,456'])('reports %s as no value, marked invalid', async text => {
        const { input, onChange, focus, type, blur, unmount } = await renderMoneyInput(100, {
            allowEmpty: true,
        });
        await focus();
        await type(text);
        expect(onChange).toHaveBeenLastCalledWith(undefined);
        expect(input.getAttribute('aria-invalid')).toBe('true');
        await blur();
        expect(input.value).toBe(text);
        unmount();
    });

    it('offers a decimal keyboard', async () => {
        const { input, unmount } = await renderMoneyInput(100);
        expect(input.inputMode).toBe('decimal');
        unmount();
    });
});

describe('MoneyInput at other precisions', () => {
    it.each([
        [2, '1,234', undefined],
        [2, '1,5', 150],
        [2, '1.234,5', 123450],
        [0, '1,234', 1234],
        [0, '1.234', 1234],
        [0, '12,345,678', 12345678],
        [0, '1,5', undefined],
        [1, '1,234', undefined],
    ])('at precision %d reads %s as %s', async (precision, text, minor) => {
        precisionOf.value = precision;
        const { onChange, focus, type, unmount } = await renderMoneyInput(100, { allowEmpty: true });
        await focus();
        await type(text);
        expect(onChange).toHaveBeenLastCalledWith(minor);
        unmount();
    });
});

describe('MoneyInput arrow keys', () => {
    it('steps from comma-formatted text by one minor unit', async () => {
        const { input, onChange, focus, type, press, unmount } = await renderMoneyInput(100, {
            allowEmpty: true,
        });
        await focus();
        await type('1,5');
        await press('ArrowUp');
        expect(onChange).toHaveBeenLastCalledWith(1501);
        expect(input.value).toBe('1.501');
        await press('ArrowDown');
        await press('ArrowDown');
        expect(onChange).toHaveBeenLastCalledWith(1499);
        unmount();
    });

    it('steps from the current value when the text is not an amount', async () => {
        const { input, onChange, focus, type, press, unmount } = await renderMoneyInput(500);
        await focus();
        await type('1.2345');
        await press('ArrowUp');
        expect(onChange).toHaveBeenLastCalledWith(501);
        expect(input.value).toBe('0.501');
        unmount();
    });

    it('steps from zero when the text is not an amount and the input has no value, and not below zero', async () => {
        const { input, onChange, focus, type, press, unmount } = await renderMoneyInput(0, {
            allowEmpty: true,
        });
        await focus();
        await type('1,23,456');
        await press('ArrowDown');
        expect(onChange).not.toHaveBeenLastCalledWith(-1);
        expect(input.value).toBe('1,23,456');
        await press('ArrowUp');
        expect(onChange).toHaveBeenLastCalledWith(1);
        expect(input.value).toBe('0.001');
        unmount();
    });
});

describe('MoneyInput percentage text', () => {
    it('reads a decimal comma', async () => {
        const { onChange, focus, type, unmount } = await renderMoneyInput(undefined, {
            type: 'percentage',
            allowEmpty: true,
        });
        await focus();
        await type('12,5');
        expect(onChange).toHaveBeenLastCalledWith(12.5);
        unmount();
    });
});

describe('MoneyInput without allowEmpty', () => {
    it('never reports undefined: it keeps the last amount, marks the input invalid and returns to it on blur', async () => {
        const { input, onChange, focus, type, blur, unmount } = await renderMoneyInput(275);
        await focus();
        for (const text of ['.', '1,234', '1.2345']) {
            onChange.mockClear();
            await type(text);
            expect(onChange).not.toHaveBeenCalled();
            expect(input.getAttribute('aria-invalid')).toBe('true');
        }
        await blur();
        expect(onChange).not.toHaveBeenCalledWith(undefined);
        expect(input.value).toBe('0.275');
        unmount();
    });

    it('holds back Enter while the text is invalid, and shows the saved amount once it is left', async () => {
        const { input, onChange, focus, type, blur, unmount } = await renderMoneyInput(275);
        await focus();
        await type('1.2345');
        const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        await act(async () => {
            input.dispatchEvent(enter);
        });
        expect(enter.defaultPrevented).toBe(true);
        await blur();
        expect(input.value).toBe('0.275');
        expect(onChange).not.toHaveBeenCalled();
        unmount();
    });

    it('treats spaces alone as empty: zero for a required input, no value when allowed', async () => {
        const required = await renderMoneyInput(275);
        await required.focus();
        await required.type('   ');
        expect(required.onChange).toHaveBeenLastCalledWith(0);
        required.unmount();
        const optional = await renderMoneyInput(275, { allowEmpty: true });
        await optional.focus();
        await optional.type('   ');
        expect(optional.onChange).toHaveBeenLastCalledWith(undefined);
        optional.unmount();
    });
});

describe('MoneyInput inside a form that stringifies the amount', () => {
    it('does not throw or lose the amount when the text is not a number', async () => {
        // The wiring the add-surcharge form uses: `onChange={value => field.onChange(value.toString())}`
        const stored: string[] = [];
        const container = document.createElement('div');
        document.body.appendChild(container);
        containers.push(container);
        const root = createRoot(container);
        await act(async () => {
            root.render(
                createElement(MoneyInput, {
                    value: 0,
                    onChange: (value: number) => stored.push(value.toString()),
                } as any),
            );
        });
        const input = container.querySelector('input') as HTMLInputElement;
        await act(async () => input.focus());
        for (const text of ['.', '1,234', '1.2345']) {
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }
        await act(async () => input.blur());
        expect(stored).toEqual([]);
        await act(async () => root.unmount());
    });
});
