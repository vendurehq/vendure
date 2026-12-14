import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { composeStories } from '@storybook/react-vite';
import { act, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RESET_STORY_ARGS, STORY_ARGS_UPDATED, UPDATE_STORY_ARGS } from 'storybook/internal/core-events';
import { addons } from 'storybook/preview-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as passwordFormInputStories from './password-form-input.stories.js';
import * as textInputStories from './text-input.stories.js';
import * as textareaInputStories from './textarea-input.stories.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { Playground: TextPlayground, LongText: TextLongText } = composeStories(textInputStories);
const { Playground: TextareaPlayground, LongText: TextareaLongText } = composeStories(textareaInputStories);
const { Playground: PasswordPlayground, ChangePassword } = composeStories(passwordFormInputStories);

type Args = Record<string, unknown>;
type Example = ComponentType<any> & { id: string; args: Args };
type Field = HTMLInputElement | HTMLTextAreaElement;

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

/** Storybook can render older args after a newer edit, but always reports the args it holds by then */
async function returnArgs(renderedArgs = controls) {
    await renderArgs(renderedArgs);
    await act(async () => channel.emit(STORY_ARGS_UPDATED, { storyId: Story.id, args: controls }));
}

async function setControls(args: Args) {
    controls = { ...controls, ...args };
    await returnArgs();
}

/** Storybook also resets the args that have no initial value */
async function reset() {
    await act(async () => channel.emit(RESET_STORY_ARGS, { storyId: Story.id }));
    await setControls({
        ...Object.fromEntries(Object.keys(controls).map(key => [key, undefined])),
        ...Story.args,
    });
}

const fields = () => Array.from(container.querySelectorAll<Field>('input, textarea'));
const field = () => fields()[0];
const values = () => fields().map(({ value }) => value);

async function enter(text: string, element = field()) {
    await act(async () => {
        // React ignores an input event when the value was set through its own setter
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set?.call(element, text);
        element.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

// OSS-1939: these examples passed form event handlers to inputs that report a value
describe.each([
    ['TextInput Playground', TextPlayground, 'Sample text'],
    ['TextInput LongText', TextLongText, 'Sample text '.repeat(50)],
    ['TextareaInput Playground', TextareaPlayground, 'First line\n\nThird line'],
    ['TextareaInput LongText', TextareaLongText, 'Sample line\n'.repeat(50)],
])('%s', (_name, example: Example, text) => {
    const initialValue = example.args.value ?? '';

    it('sends typed and cleared text to Controls', async () => {
        await open(example);
        expect(field().value).toBe(initialValue);

        for (const value of [text, '', 'New sample']) {
            await enter(value);
            expect(field().value).toBe(value);
            expect(controls).toEqual({ ...example.args, value });
            await returnArgs();
            expect(field().value).toBe(value);
        }
    });

    it('follows Controls and Reset after an edit', async () => {
        await open(example);
        await enter(text);
        await returnArgs();

        await setControls({ disabled: true });
        expect(field()).toMatchObject({ value: text, disabled: true });
        await setControls({ value: 'From Controls', disabled: false });
        expect(field()).toMatchObject({ value: 'From Controls', disabled: false });

        await reset();
        expect(field()).toMatchObject({ value: initialValue, disabled: false });

        await enter('After reset');
        expect(field().value).toBe('After reset');
        expect(controls.value).toBe('After reset');
    });

    it('keeps quick typing when Storybook renders older args', async () => {
        await open(example);
        const rendered: Args[] = [];
        for (const value of ['a', 'ab', 'abc']) {
            await enter(value);
            rendered.push(controls);
        }
        for (const args of rendered) {
            await returnArgs(args);
            expect(field().value).toBe('abc');
        }
        expect(controls.value).toBe('abc');
    });
});

it('TextInput shows the placeholder from Controls', async () => {
    await open(TextPlayground);
    await enter('');
    expect(field()).toMatchObject({ value: '', placeholder: 'Enter text' });
    await returnArgs();
    await setControls({ placeholder: 'Sample placeholder' });
    expect(field()).toMatchObject({ value: '', placeholder: 'Sample placeholder' });
});

describe('PasswordFormInput examples', () => {
    /** Everything the example sends to Storybook, which Controls, the page link and addons can read */
    let sent: string[];
    beforeEach(() => {
        sent = [];
        const emit = channel.emit.bind(channel);
        vi.spyOn(channel, 'emit').mockImplementation((...event) => {
            sent.push(JSON.stringify(event));
            emit(...event);
        });
    });
    afterEach(() => vi.restoreAllMocks());

    it('Playground keeps the typed password out of Controls and events', async () => {
        await open(PasswordPlayground);
        expect(field().value).toBe('secret123');

        for (const value of ['dummy-typed', '', 'dummy-typed-again']) {
            await enter(value);
            expect(field().value).toBe(value);
        }
        expect(controls).toEqual(PasswordPlayground.args);
        expect(sent).toEqual([]);
    });

    it('Playground follows the value control and Reset, and keeps an edit when it is disabled', async () => {
        await open(PasswordPlayground);
        await enter('dummy-typed');
        await setControls({ disabled: true });
        expect(field()).toMatchObject({ value: 'dummy-typed', disabled: true });
        await setControls({ disabled: false });

        await setControls({ value: 'dummy-initial' });
        expect(field()).toMatchObject({ value: 'dummy-initial', disabled: false });
        await enter('dummy-typed');
        await reset();
        expect(field().value).toBe('secret123');

        // Reset also works when no control changed
        await enter('dummy-typed');
        await reset();
        expect(field().value).toBe('secret123');
        expect(sent.join()).not.toContain('dummy-typed');
    });

    it.each([
        ['Playground', PasswordPlayground],
        ['ChangePassword', ChangePassword],
    ])('%s keeps the typed password out of the accessibility report and the Docs code', (_name, example) => {
        expect(example.parameters).toMatchObject({
            a11y: { config: { noHtml: true } },
            docs: { source: { type: 'code' } },
        });
    });

    it('reveals and hides the typed password', async () => {
        await open(PasswordPlayground);
        await enter('dummy-typed');
        const toggle = () => container.querySelector('button') as HTMLButtonElement;
        expect(field().type).toBe('password');
        await act(async () => toggle().click());
        expect(field()).toMatchObject({ type: 'text', value: 'dummy-typed' });
        await act(async () => toggle().click());
        expect(field()).toMatchObject({ type: 'password', value: 'dummy-typed' });
    });

    it('ChangePassword edits each password on its own, and keeps them out of Controls and events', async () => {
        await open(ChangePassword);
        // One control cannot set three passwords
        expect(ChangePassword.argTypes).toMatchObject({ value: { table: { disable: true } } });
        expect(values()).toEqual(['', '', '']);

        await enter('dummy-new', fields()[1]);
        expect(values()).toEqual(['', 'dummy-new', '']);
        await enter('dummy-confirm', fields()[2]);
        await enter('dummy-current', fields()[0]);
        await enter('', fields()[1]);
        expect(values()).toEqual(['dummy-current', '', 'dummy-confirm']);
        expect(controls).toEqual({});
        expect(sent).toEqual([]);

        await setControls({ disabled: true });
        expect(fields().map(({ disabled }) => disabled)).toEqual([true, true, true]);
        expect(values()).toEqual(['dummy-current', '', 'dummy-confirm']);

        await reset();
        expect(fields().map(({ disabled }) => disabled)).toEqual([false, false, false]);
        expect(values()).toEqual(['', '', '']);
        expect(sent.join()).not.toContain('dummy');
    });
});
