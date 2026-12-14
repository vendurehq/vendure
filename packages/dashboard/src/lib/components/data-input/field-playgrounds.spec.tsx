import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { composeStories } from '@storybook/react-vite';
import { act, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { STORY_ARGS_UPDATED, UPDATE_STORY_ARGS } from 'storybook/internal/core-events';
import { addons } from 'storybook/preview-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as checkboxInputStories from './checkbox-input.stories.js';
import * as dateTimeInputStories from './datetime-input.stories.js';
import * as moneyInputStories from './money-input.stories.js';
import * as numberInputStories from './number-input.stories.js';

// Storybook adds a `CSS` object to jsdom that has no `supports`, which the Dashboard calls on import
vi.hoisted(() => vi.stubGlobal('CSS', { supports: () => false }));

vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({ moneyStrategyPrecision: 2 }),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({}) }));
vi.mock('@/vdb/hooks/use-display-locale.js', () => ({
    useDisplayLocale: () => ({ bcp47Tag: 'en-US', isRTL: false }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { Playground: CheckboxPlayground, MultipleCheckboxes } = composeStories(checkboxInputStories);
const {
    Playground: NumberPlayground,
    Float,
    WithPrefixAndSuffix,
    NullValue,
} = composeStories(numberInputStories);
const { Playground: MoneyPlayground, DifferentCurrencies, LargeAmount } = composeStories(moneyInputStories);
const { Playground: DateTimePlayground, FutureDate, ClearableValue } = composeStories(dateTimeInputStories);

type Args = Record<string, unknown>;
type Example = ComponentType<any> & { id: string; args: Args };

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const channel = addons.getChannel();

let container: HTMLDivElement;
let root: Root;
let rejections: string[];
let Story: Example;
/** What Controls shows. Storybook updates it at once and renders the story later. */
let controls: Args;

// `register()` gives an async handler, so its error on a plain value arrives as a rejection
const onRejection = (reason: unknown) => rejections.push(String(reason));
const onArgsUpdate = ({ storyId, updatedArgs }: { storyId: string; updatedArgs: Args }) => {
    if (storyId === Story.id) {
        controls = { ...controls, ...updatedArgs };
    }
};

beforeEach(() => {
    rejections = [];
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    );
    // Base UI sends a click on to its hidden checkbox as a PointerEvent, which jsdom does not have
    vi.stubGlobal('PointerEvent', MouseEvent);
    process.on('unhandledRejection', onRejection);
    channel.on(UPDATE_STORY_ARGS, onArgsUpdate);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    act(() => root.unmount());
    container.remove();
    channel.off(UPDATE_STORY_ARGS, onArgsUpdate);
    vi.unstubAllGlobals();
    await new Promise(resolve => setTimeout(resolve));
    process.off('unhandledRejection', onRejection);
    expect(rejections).toEqual([]);
});

async function renderArgs(args: Args) {
    await act(async () =>
        root.render(
            <I18nProvider i18n={i18n}>
                <Story key={Story.id} {...args} />
            </I18nProvider>,
        ),
    );
}

async function open(example: Example) {
    Story = example;
    controls = { ...example.args };
    await renderArgs(controls);
}

/**
 * Storybook can render older args after a newer edit. It then reports the args it holds by then, not
 * the ones it rendered (`onUpdateArgs` in its preview), so the event here always carries `controls`.
 */
async function returnArgs(renderedArgs = controls) {
    await renderArgs(renderedArgs);
    await act(async () => channel.emit(STORY_ARGS_UPDATED, { storyId: Story.id, args: controls }));
}

async function setControls(args: Args) {
    controls = { ...controls, ...args };
    await returnArgs();
}

/** Storybook also resets the args that have no initial value */
const reset = () =>
    setControls({ ...Object.fromEntries(Object.keys(controls).map(key => [key, undefined])), ...Story.args });

const query = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector) as T;
const inputs = () => Array.from(container.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])'));
const input = () => inputs()[0];

async function enter(text: string, element = input()) {
    await act(async () => {
        // React ignores an input event when the value was set through its own setter
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, text);
        element.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

async function click(element: HTMLElement) {
    await act(async () => element.click());
}

// OSS-1937: these examples passed form event handlers to inputs that report a value
describe('CheckboxInput examples', () => {
    const checkbox = () => query('[role="checkbox"]');
    const checked = () => checkbox().getAttribute('aria-checked');

    it('sends a click to Controls, and follows Controls and Reset', async () => {
        await open(CheckboxPlayground);
        expect(checked()).toBe('false');

        await click(checkbox());
        expect(checked()).toBe('true');
        expect(controls).toEqual({ value: true });
        await returnArgs();
        expect(checked()).toBe('true');

        await setControls({ value: false });
        expect(checked()).toBe('false');

        await click(checkbox());
        await reset();
        expect(checked()).toBe('false');

        await click(checkbox());
        expect(checked()).toBe('true');
        expect(controls).toEqual({ value: true });
    });

    it('keeps the last of several quick clicks', async () => {
        await open(CheckboxPlayground);
        const rendered: Args[] = [];
        for (let i = 0; i < 3; i++) {
            await click(checkbox());
            rendered.push(controls);
        }
        expect(rendered.map(({ value }) => value)).toEqual([true, false, true]);

        for (const args of rendered) {
            await returnArgs(args);
            expect(checked()).toBe('true');
        }
    });

    it('MultipleCheckboxes toggles each checkbox on its own', async () => {
        await open(MultipleCheckboxes);
        const checkboxes = () => Array.from(container.querySelectorAll<HTMLElement>('[role="checkbox"]'));
        const states = () => checkboxes().map(element => element.getAttribute('aria-checked'));
        expect(states()).toEqual(['false', 'false', 'false']);

        await click(checkboxes()[1]);
        expect(states()).toEqual(['false', 'true', 'false']);
        await click(checkboxes()[2]);
        await click(checkboxes()[1]);
        expect(states()).toEqual(['false', 'false', 'true']);
    });
});

describe('NumberInput examples', () => {
    it('sends typed numbers to Controls, with zero and an empty field', async () => {
        await open(NumberPlayground);
        for (const [text, value] of [
            ['57', 57],
            ['0', 0],
            ['', null],
            ['8', 8],
        ] as const) {
            await enter(text);
            expect(input().value).toBe(text);
            expect(controls.value).toBe(value);
            await returnArgs();
            expect(input().value).toBe(text);
        }
        expect(controls).toEqual({ ...NumberPlayground.args, value: 8 });
    });

    it('follows Controls and Reset after an edit', async () => {
        await open(NumberPlayground);
        await enter('57');
        await returnArgs();

        await setControls({ value: 73, max: 80, step: 5, disabled: true });
        expect(input()).toMatchObject({ value: '73', max: '80', step: '5', disabled: true });

        await reset();
        expect(input()).toMatchObject({ value: '42', max: '100', step: '1', disabled: false });

        await enter('58');
        expect(input().value).toBe('58');
        expect(controls.value).toBe(58);
    });

    it('keeps quick typing when Storybook renders older args', async () => {
        await open(NumberPlayground);
        const rendered: Args[] = [];
        for (const text of ['1', '12', '123']) {
            await enter(text);
            rendered.push(controls);
        }
        for (const args of rendered) {
            await returnArgs(args);
            expect(input().value).toBe('123');
        }
        expect(controls.value).toBe(123);
    });

    it.each([
        ['Float', Float, '1.25', '0.01'],
        ['WithPrefixAndSuffix', WithPrefixAndSuffix, '20', '10'],
        ['NullValue', NullValue, '5', '1'],
    ])('%s starts empty, takes a number and clears to null', async (_name, example, text, step) => {
        await open(example);
        expect(input()).toMatchObject({ value: '', step });

        await enter(text);
        await returnArgs();
        expect(input().value).toBe(text);
        expect(controls.value).toBe(Number(text));

        await enter('');
        expect(input().value).toBe('');
        expect(controls.value).toBeNull();

        await setControls({ value: 30, disabled: true });
        expect(input()).toMatchObject({ value: '30', disabled: true });
        await reset();
        expect(input()).toMatchObject({ value: '', step, disabled: false });
    });

    it('Float shows the step that the input uses', async () => {
        await open(Float);
        const expectStep = (step: string) => {
            expect(input().step).toBe(step);
            expect(container.textContent).toBe(`Floating point with step ${step}`);
        };
        expectStep('0.01');

        await setControls({ step: 0.25 });
        expectStep('0.25');
        await setControls({ step: undefined });
        expectStep('0.01');

        await setControls({ step: 0.5 });
        await reset();
        expectStep('0.01');
    });
});

describe('MoneyInput examples', () => {
    it('sends minor units to Controls and rounds when the field loses focus', async () => {
        await open(MoneyPlayground);
        expect(input().value).toBe('99.99');

        act(() => input().focus());
        await enter('57');
        expect(controls.value).toBe(5700);
        await enter('57.126');
        await returnArgs();
        expect(input().value).toBe('57.126');
        expect(controls.value).toBe(5713);

        await act(async () => input().blur());
        expect(input().value).toBe('57.13');
        expect(controls).toEqual({ value: 5713, currency: 'USD' });
    });

    it('follows Controls and Reset after an edit', async () => {
        await open(MoneyPlayground);
        act(() => input().focus());
        await enter('57');
        await act(async () => input().blur());
        await returnArgs();

        await setControls({ value: 73, currency: 'EUR' });
        expect(input().value).toBe('0.73');
        expect(container.textContent).toContain('€');

        await reset();
        expect(input().value).toBe('99.99');

        act(() => input().focus());
        await enter('0');
        await act(async () => input().blur());
        expect(input().value).toBe('0.00');
        expect(controls).toEqual({ value: 0, currency: 'USD' });
    });

    it('LargeAmount takes an amount and follows Reset', async () => {
        await open(LargeAmount);
        expect(input().value).toBe('1.23');

        act(() => input().focus());
        await enter('1234567.89');
        await act(async () => input().blur());
        await returnArgs();
        expect(input().value).toBe('1234567.89');
        expect(controls.value).toBe(123456789);

        await reset();
        expect(input().value).toBe('1.23');
    });

    it('DifferentCurrencies edits each amount on its own, and Controls and Reset set them all', async () => {
        await open(DifferentCurrencies);
        const amounts = () => inputs().map(({ value }) => value);
        // A change to any visible control sends the stored `value` again, which would undo the edits
        expect(DifferentCurrencies.argTypes).toMatchObject({ currency: { table: { disable: true } } });
        expect(amounts()).toEqual(['99.99', '99.99', '99.99', '99.99']);

        for (const [index, text] of [
            [1, '57'],
            [3, '8'],
        ] as const) {
            act(() => inputs()[index].focus());
            await enter(text, inputs()[index]);
            await act(async () => inputs()[index].blur());
        }
        expect(amounts()).toEqual(['99.99', '57.00', '99.99', '8.00']);
        expect(controls).toEqual({ value: 9999 });
        await renderArgs(controls);
        expect(amounts()).toEqual(['99.99', '57.00', '99.99', '8.00']);

        await setControls({ value: 250 });
        expect(amounts()).toEqual(['2.50', '2.50', '2.50', '2.50']);

        await reset();
        act(() => inputs()[0].focus());
        await enter('1', inputs()[0]);
        await act(async () => inputs()[0].blur());
        expect(amounts()).toEqual(['1.00', '99.99', '99.99', '99.99']);
        // Reset also works when the value in Controls did not change
        await reset();
        expect(amounts()).toEqual(['99.99', '99.99', '99.99', '99.99']);
    });
});

describe('DateTimeInput examples', () => {
    const localIso = (day: number, hours: number, minutes: number) =>
        new Date(2024, 5, day, hours, minutes).toISOString();
    const dateButton = () => query('[data-slot="date-time-picker"] button');

    async function pickDay(day: number) {
        await click(dateButton());
        const dayButton = Array.from(
            document.querySelectorAll<HTMLElement>('[data-slot="popover-content"] td button'),
        ).find(button => button.textContent === String(day));
        await click(dayButton as HTMLElement);
    }

    it('keeps the local time when the date changes, and the date when the time changes', async () => {
        await open(DateTimePlayground);
        expect(input().value).toBe('14:30');

        await pickDay(20);
        expect(dateButton().textContent).toBe('Jun 20, 2024');
        expect(input().value).toBe('14:30');
        expect(controls).toEqual({ value: localIso(20, 14, 30) });
        await returnArgs();

        await enter('09:05');
        expect(dateButton().textContent).toBe('Jun 20, 2024');
        expect(input().value).toBe('09:05');
        expect(controls).toEqual({ value: localIso(20, 9, 5) });
    });

    it('clears, and follows Controls and Reset', async () => {
        await open(DateTimePlayground);
        await click(query('[data-slot="date-time-picker"] > button:last-child'));
        expect(input().value).toBe('');
        expect(controls).toEqual({ value: null });
        await returnArgs();

        // The date control reports a timestamp
        await setControls({ value: new Date(localIso(3, 8, 15)).getTime() });
        expect(dateButton().textContent).toBe('Jun 3, 2024');
        expect(input().value).toBe('08:15');

        await reset();
        expect(dateButton().textContent).toBe('Jun 15, 2024');
        expect(input().value).toBe('14:30');

        await enter('16:45');
        expect(controls).toEqual({ value: localIso(15, 16, 45) });
    });

    it.each([
        ['FutureDate', FutureDate],
        ['ClearableValue', ClearableValue],
    ])('%s starts empty, takes a date and time, and clears', async (_name, example) => {
        await open(example);
        expect(input()).toMatchObject({ value: '', disabled: true });

        await pickDay(20);
        await returnArgs();
        await enter('09:05');
        await returnArgs();
        const now = new Date();
        expect(input()).toMatchObject({ value: '09:05', disabled: false });
        expect(controls.value).toBe(new Date(now.getFullYear(), now.getMonth(), 20, 9, 5).toISOString());

        await click(query('[data-slot="date-time-picker"] > button:last-child'));
        expect(input().value).toBe('');
        expect(controls.value).toBeNull();

        await setControls({ value: new Date(localIso(3, 8, 15)).getTime() });
        expect(dateButton().textContent).toBe('Jun 3, 2024');
        await reset();
        expect(input()).toMatchObject({ value: '', disabled: true });
    });
});
