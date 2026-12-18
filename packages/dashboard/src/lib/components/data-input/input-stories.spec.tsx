import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { composeStories } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Editor } from '@tiptap/react';
import { act, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
// Storybook has no public export for this event. The tests need it to return args late.
import { UPDATE_STORY_ARGS } from 'storybook/internal/core-events';
import { addons } from 'storybook/preview-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as booleanInputStories from './boolean-input.stories.js';
import * as richTextInputStories from './rich-text-input.stories.js';

// Storybook adds a `CSS` object to jsdom that has no `supports`, which the Dashboard calls on import
vi.hoisted(() => vi.stubGlobal('CSS', { supports: () => false }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const booleanInput = composeStories(booleanInputStories);
const richTextInput = composeStories(richTextInputStories);

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const queryClient = new QueryClient();

let container: HTMLDivElement;
let root: Root;
let rejections: unknown[];
/** The args that the story sent to Storybook and Storybook has not rendered yet */
let sentArgs: Array<{ value: unknown; edit?: number }>;

// `register()` gives an async handler, so its error on a plain value arrives as a rejection
const onRejection = (reason: unknown) => rejections.push(String(reason));
const onArgsUpdate = ({ updatedArgs }: { updatedArgs: (typeof sentArgs)[number] }) =>
    sentArgs.push(updatedArgs);

beforeEach(() => {
    rejections = [];
    sentArgs = [];
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    );
    // The switch sends its click on to a hidden checkbox as a PointerEvent, which jsdom does not have
    vi.stubGlobal('PointerEvent', MouseEvent);
    process.on('unhandledRejection', onRejection);
    addons.getChannel().on(UPDATE_STORY_ARGS, onArgsUpdate);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    act(() => root.unmount());
    container.remove();
    addons.getChannel().off(UPDATE_STORY_ARGS, onArgsUpdate);
    vi.unstubAllGlobals();
    await new Promise(resolve => setTimeout(resolve));
    process.off('unhandledRejection', onRejection);
    expect(rejections).toEqual([]);
});

async function render(Story: ComponentType<any>, args?: { value: unknown }) {
    await act(async () =>
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={queryClient}>
                    <Story {...args} />
                </QueryClientProvider>
            </I18nProvider>,
        ),
    );
}

const sentValues = () => sentArgs.map(({ value }) => value);

const switchStates = () =>
    Array.from(container.querySelectorAll('[role="switch"]'), element =>
        element.getAttribute('aria-checked'),
    );

async function clickSwitch(index = 0) {
    await act(async () => container.querySelectorAll<HTMLElement>('[role="switch"]')[index].click());
}

const editorElement = () => container.querySelector('.rich-text-editor') as HTMLElement & { editor: Editor };

async function type(text: string) {
    await act(async () => {
        editorElement().editor.commands.insertContent(text);
    });
}

// OSS-1929: these examples passed form event handlers to inputs that report a value
describe('BooleanInput stories', () => {
    it('Playground sends a click to Controls and follows Controls', async () => {
        await render(booleanInput.Playground);
        expect(switchStates()).toEqual(['false']);

        await clickSwitch();
        expect(sentValues()).toEqual([true]);
        expect(switchStates()).toEqual(['true']);

        await render(booleanInput.Playground, sentArgs[0]);
        await render(booleanInput.Playground, { ...sentArgs[0], value: false });
        expect(switchStates()).toEqual(['false']);
    });

    // Safari does not focus a button on click, so the switch must not depend on focus
    it.each(['with', 'without'])('Playground ignores late args %s focus', async focus => {
        await render(booleanInput.Playground);
        if (focus === 'with') {
            act(() => container.querySelector<HTMLElement>('[role="switch"]')?.focus());
        }

        await clickSwitch();
        await clickSwitch();
        await clickSwitch();
        expect(sentValues()).toEqual([true, false, true]);

        for (const args of sentArgs) {
            await render(booleanInput.Playground, args);
            expect(switchStates()).toEqual(['true']);
        }
    });

    it('Playground follows a reset before Storybook returns the toggles', async () => {
        await render(booleanInput.Playground);
        await clickSwitch();
        await clickSwitch();
        await clickSwitch();
        await render(booleanInput.Playground, sentArgs[0]);

        await render(booleanInput.Playground, { value: false });
        expect(switchStates()).toEqual(['false']);
    });

    it('ProductSettings toggles each switch on its own', async () => {
        await render(booleanInput.ProductSettings);
        expect(switchStates()).toEqual(['false', 'false', 'false', 'false']);

        await clickSwitch(1);
        await clickSwitch(3);
        expect(switchStates()).toEqual(['false', 'true', 'false', 'true']);
    });

    it('StringValues starts with one switch on and one off, and toggles both', async () => {
        await render(booleanInput.StringValues);
        expect(switchStates()).toEqual(['true', 'false']);

        await clickSwitch(0);
        await clickSwitch(1);
        expect(switchStates()).toEqual(['false', 'true']);
    });
});

describe('RichTextInput stories', () => {
    it.each(['with', 'without'])('Playground ignores late args %s focus', async focus => {
        await render(richTextInput.Playground, { value: '<p></p>' });
        act(() => editorElement().focus());

        await type('a');
        await type('b');
        await type('c');
        expect(sentValues()).toEqual(['<p>a</p>', '<p>ab</p>', '<p>abc</p>']);
        if (focus === 'without') {
            act(() => editorElement().blur());
        }

        for (const args of sentArgs) {
            await render(richTextInput.Playground, args);
            expect(editorElement().innerHTML).toBe('<p>abc</p>');
        }
    });

    it('Playground follows Controls and a reset after an edit', async () => {
        await render(richTextInput.Playground);
        const initialContent = editorElement().editor.getHTML();
        await type('Typed. ');

        await render(richTextInput.Playground, { ...sentArgs[0], value: '<p>From Controls</p>' });
        expect(editorElement().innerHTML).toBe('<p>From Controls</p>');

        await render(richTextInput.Playground, { ...sentArgs[0], value: '' });
        expect(editorElement().editor.getHTML()).toBe('<p></p>');

        await type('Typed again');
        await render(richTextInput.Playground, { value: initialContent });
        expect(editorElement().editor.getHTML()).toBe(initialContent);
    });

    it('EmptyEditor starts empty and takes text', async () => {
        await render(richTextInput.EmptyEditor);
        expect(editorElement().textContent).toBe('');

        await type('Hello');
        expect(editorElement().innerHTML).toBe('<p>Hello</p>');
    });

    it('WithComplexContent keeps its content when edited', async () => {
        await render(richTextInput.WithComplexContent);
        expect(editorElement().querySelectorAll('h2, li, a, blockquote')).toHaveLength(6);

        await type('New: ');
        expect(editorElement().textContent).toContain('New: ');
        expect(editorElement().querySelectorAll('h2, li, a, blockquote')).toHaveLength(6);
    });
});
