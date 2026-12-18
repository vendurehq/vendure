import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RESET_STORY_ARGS, STORY_ARGS_UPDATED, UPDATE_STORY_ARGS } from 'storybook/internal/core-events';
import { addons } from 'storybook/preview-api';
import { afterEach, beforeEach, expect } from 'vitest';

/**
 * Test setup for examples that hold a form field. It renders an example and plays the part of
 * Storybook: it stores the args, and sends the events that Storybook sends for Controls and Reset.
 * Only for specs: `preview.tsx` must not import it.
 */

export type Args = Record<string, unknown>;
export type Example = ComponentType<any> & { id: string; args: Args };

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const channel = addons.getChannel();

export let container: HTMLDivElement;
/** What Controls shows. Storybook updates it at once and renders the story later. */
export let controls: Args;

let root: Root;
let rejections: string[];
let Story: Example;

// `register()` gives an async handler, so its error on a plain value arrives as a rejection
const onRejection = (reason: unknown) => rejections.push(String(reason));
const onArgsUpdate = ({ storyId, updatedArgs }: { storyId: string; updatedArgs: Args }) => {
    if (storyId === Story.id) {
        controls = { ...controls, ...updatedArgs };
    }
};

/**
 * Call it once at the top of a spec. Register the mocks of the spec before it, because Vitest runs
 * `afterEach` in reverse order and the example needs them until it is unmounted.
 */
export function setupFieldStoryTests() {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
}

export async function renderArgs(args: Args) {
    await act(async () =>
        root.render(
            <I18nProvider i18n={i18n}>
                <Story key={Story.id} {...args} />
            </I18nProvider>,
        ),
    );
}

export async function open(example: Example) {
    Story = example;
    controls = { ...example.args };
    await renderArgs(controls);
}

/**
 * Storybook can render older args after a newer edit. It then reports the args it holds by then, not
 * the ones it rendered (`onUpdateArgs` in its preview), so the event here always carries `controls`.
 */
export async function returnArgs(renderedArgs = controls) {
    await renderArgs(renderedArgs);
    await act(async () => channel.emit(STORY_ARGS_UPDATED, { storyId: Story.id, args: controls }));
}

export async function setControls(args: Args) {
    controls = { ...controls, ...args };
    await returnArgs();
}

/**
 * Without `argNames`, this is the Reset button: it resets every arg, also the ones that have no
 * initial value. With `argNames`, only these args are reset, and an empty list resets none
 * (`onResetArgs` in the Storybook preview).
 */
export async function reset(argNames?: string[]) {
    await act(async () => channel.emit(RESET_STORY_ARGS, { storyId: Story.id, argNames }));
    const names = argNames ?? Object.keys({ ...Story.args, ...controls });
    await setControls(Object.fromEntries(names.map(name => [name, Story.args[name]])));
}

export async function enterText(element: HTMLInputElement | HTMLTextAreaElement, text: string) {
    const { prototype } = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    await act(async () => {
        // React ignores an input event when the value was set through its own setter
        Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, text);
        element.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

export async function click(element: HTMLElement) {
    await act(async () => element.click());
}
