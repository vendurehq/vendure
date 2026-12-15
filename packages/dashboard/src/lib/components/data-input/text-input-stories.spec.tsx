import { composeStories } from '@storybook/react-vite';
import { act } from 'react';
import { RESET_STORY_ARGS } from 'storybook/internal/core-events';
import { addons } from 'storybook/preview-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    type Args,
    click,
    container,
    controls,
    enterText,
    type Example,
    open,
    reset,
    returnArgs,
    setControls,
    setupFieldStoryTests,
} from '../../../../.storybook/field-story-test.js';

import * as passwordFormInputStories from './password-form-input.stories.js';
import * as textInputStories from './text-input.stories.js';
import * as textareaInputStories from './textarea-input.stories.js';

const { Playground: TextPlayground, LongText: TextLongText } = composeStories(textInputStories);
const { Playground: TextareaPlayground, LongText: TextareaLongText } = composeStories(textareaInputStories);
const { Playground: PasswordPlayground, ChangePassword } = composeStories(passwordFormInputStories);

const channel = addons.getChannel();

setupFieldStoryTests();

const fields = () =>
    Array.from(container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'));
const field = () => fields()[0];
const values = () => fields().map(({ value }) => value);

const enter = (text: string, element = field()) => enterText(element, text);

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

it.each([
    ['TextInput', TextLongText],
    ['TextareaInput', TextareaLongText],
])('%s LongText starts with a long text', async (_name, example: Example) => {
    await open(example);
    expect(field().value.length).toBeGreaterThan(200);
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
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const enterAll = async (...texts: string[]) => {
        for (const [index, text] of texts.entries()) {
            await enter(text, fields()[index]);
        }
    };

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

    it('Playground offers only fixed initial passwords in Controls', () => {
        expect(PasswordPlayground.argTypes).toMatchObject({
            value: { options: ['', 'secret123'], control: { type: 'inline-radio' } },
        });
    });

    it('Playground takes a new initial password, and keeps an edit when it is disabled', async () => {
        await open(PasswordPlayground);
        await enter('dummy-typed');
        await setControls({ disabled: true });
        expect(field()).toMatchObject({ value: 'dummy-typed', disabled: true });
        await setControls({ disabled: false });
        expect(field()).toMatchObject({ value: 'dummy-typed', disabled: false });

        await setControls({ value: '' });
        expect(field().value).toBe('');
        await enter('dummy-typed');
        await setControls({ value: 'secret123' });
        expect(field().value).toBe('secret123');
        expect(sent.join()).not.toContain('dummy-typed');
    });

    it('Playground returns to the initial password on a full Reset and on a reset of value', async () => {
        await open(PasswordPlayground);
        await setControls({ value: '' });
        await enter('dummy-typed');
        await setControls({ disabled: true });
        await reset();
        expect(field()).toMatchObject({ value: 'secret123', disabled: false });

        // Both also work when no control changed
        for (const argNames of [undefined, ['value'], ['disabled', 'value']]) {
            await enter('dummy-typed');
            await reset(argNames);
            expect(field().value).toBe('secret123');
        }
        expect(sent.join()).not.toContain('dummy-typed');
    });

    it('ChangePassword clears all three passwords on a full Reset only', async () => {
        await open(ChangePassword);
        await enterAll('dummy-current', 'dummy-new', 'dummy-confirm');
        await setControls({ disabled: true });
        await reset(['value']);
        expect(values()).toEqual(['dummy-current', 'dummy-new', 'dummy-confirm']);

        await reset();
        expect(values()).toEqual(['', '', '']);
        expect(fields().map(({ disabled }) => disabled)).toEqual([false, false, false]);
        expect(sent.join()).not.toContain('dummy');
    });

    it.each([
        ['Playground', PasswordPlayground, ['dummy-typed']],
        ['ChangePassword', ChangePassword, ['dummy-current', 'dummy-new', 'dummy-confirm']],
    ])('%s keeps the typed passwords on a reset of other args or stories', async (_name, example, typed) => {
        await open(example);
        await enterAll(...typed);
        await setControls({ disabled: true });

        await reset([]);
        expect(values()).toEqual(typed);
        expect(field().disabled).toBe(true);
        await reset(['disabled']);
        expect(values()).toEqual(typed);
        expect(field().disabled).toBe(false);
        // The names of the form fields are not args
        await reset(['password', 'currentPassword', 'newPassword', 'confirmPassword']);
        expect(values()).toEqual(typed);
        await act(async () => channel.emit(RESET_STORY_ARGS, { storyId: 'another--story' }));
        expect(values()).toEqual(typed);
    });

    it('stops listening for resets when the example closes', async () => {
        const listeners = () => channel.listenerCount(RESET_STORY_ARGS);
        const before = listeners();
        await open(PasswordPlayground);
        expect(listeners()).toBe(before + 1);
        await open(TextPlayground);
        expect(listeners()).toBe(before);
    });

    // A guard against removing the settings. Only a browser can check what the addons then send
    it.each([
        ['Playground', PasswordPlayground],
        ['ChangePassword', ChangePassword],
    ])('%s sets noHtml for the accessibility addon and the code source type for Docs', (_name, example) => {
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
        await click(toggle());
        expect(field()).toMatchObject({ type: 'text', value: 'dummy-typed' });
        await click(toggle());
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
        expect(sent.join()).not.toContain('dummy');
    });
});
