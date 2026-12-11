import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, AriaAttributes, ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RichTextEditor } from '../shared/rich-text-editor/rich-text-editor.js';
import { Field, FieldDescription, FieldError, FieldLabel } from '../ui/field.js';

import { RichTextInput } from './rich-text-input.js';

vi.mock('@/vdb/graphql/api.js', () => ({ api: { mutate: () => vi.fn() } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const queryClient = new QueryClient();

let container: HTMLDivElement;
let root: Root;

let resizeObserved: Element[];

beforeEach(() => {
    resizeObserved = [];
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe(element: Element) {
                resizeObserved.push(element);
            }
            unobserve() {}
            disconnect() {}
        },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function renderInField(control: ReactNode, fieldInvalid?: boolean) {
    await act(async () => {
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={queryClient}>
                    <Field data-invalid={fieldInvalid || undefined}>{control}</Field>
                </QueryClientProvider>
            </I18nProvider>,
        );
    });
}

function render({
    fieldInvalid,
    ariaInvalid,
}: {
    fieldInvalid?: boolean;
    ariaInvalid?: AriaAttributes['aria-invalid'];
}) {
    const props = { value: '<p>Text</p>', onChange: vi.fn(), 'aria-invalid': ariaInvalid } as any;
    return renderInField(<RichTextInput {...props} />, fieldInvalid);
}

const editor = () => container.querySelector('.rich-text-editor') as HTMLElement;

// OSS-1808
it.each([
    { layout: 'standard field', id: 'field-description', htmlFor: 'field-description' },
    { layout: 'custom field', id: undefined, htmlFor: 'field-description' },
    { layout: 'operation argument', id: undefined, htmlFor: undefined },
    { layout: 'struct subfield', id: undefined, htmlFor: undefined, nestedLabel: true },
])(
    'associates the editable textbox with its label and current messages in a $layout',
    async ({ id, htmlFor, nestedLabel }) => {
        const labelElement = <FieldLabel htmlFor={htmlFor}>Description</FieldLabel>;
        const renderField = (invalid: boolean) =>
            renderInField(
                <>
                    {nestedLabel ? (
                        <>
                            <Field>
                                <FieldLabel>Another field</FieldLabel>
                            </Field>
                            <div>{labelElement}</div>
                        </>
                    ) : (
                        labelElement
                    )}
                    <RichTextInput
                        id={id}
                        name="description"
                        value=""
                        ref={vi.fn()}
                        onBlur={vi.fn()}
                        onChange={vi.fn()}
                    />
                    <FieldDescription id="description-help">Describe the product.</FieldDescription>
                    {invalid && <FieldError id="description-error">Enter a description.</FieldError>}
                </>,
                invalid,
            );

        await renderField(false);
        const element = editor();
        expect(element.matches('[contenteditable="true"][role="textbox"]')).toBe(true);
        expect(element.getAttribute('id')).toBe(id ?? null);
        const label = Array.from(container.querySelectorAll('label')).find(
            candidate => candidate.textContent === 'Description',
        );
        expect(label?.id).toBeTruthy();
        expect(element.getAttribute('aria-labelledby')).toBe(label?.id);
        expect(element.getAttribute('aria-describedby')).toBe('description-help');

        await renderField(true);
        expect(editor()).toBe(element);
        expect(element.getAttribute('aria-describedby')).toBe('description-help description-error');

        await renderField(false);
        expect(element.getAttribute('aria-describedby')).toBe('description-help');
    },
);

// OSS-1741
describe('RichTextInput invalid state', () => {
    it('marks the editor, and none of its controls, inside an invalid Field', async () => {
        await render({ fieldInvalid: true });

        expect(editor().getAttribute('aria-invalid')).toBe('true');
        expect(container.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);
    });

    it('does not mark the inputs of the image dialog', async () => {
        // jsdom has no layout: a width keeps the toolbar buttons out of the overflow menu
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
        await render({ fieldInvalid: true });

        await act(async () => {
            container.querySelector<HTMLButtonElement>('button[aria-label="Image"]')?.click();
        });

        const inputs = [...document.querySelectorAll('[role="dialog"] input')];
        expect(inputs).toHaveLength(5);
        expect(inputs.filter(input => input.getAttribute('aria-invalid') === 'true')).toEqual([]);
    });

    it('marks the editor from the aria-invalid prop of the form field wrappers', async () => {
        await render({ ariaInvalid: true });

        expect(editor().getAttribute('aria-invalid')).toBe('true');
    });

    it('marks a RichTextEditor used on its own inside an invalid Field', async () => {
        await renderInField(<RichTextEditor value="<p>Text</p>" onChange={vi.fn()} />, true);

        expect(editor().getAttribute('aria-invalid')).toBe('true');
    });

    it('updates the mounted editor when the state changes', async () => {
        await render({});
        const element = editor();
        expect(element.hasAttribute('aria-invalid')).toBe(false);

        await render({ fieldInvalid: true });
        expect(editor()).toBe(element);
        expect(element.getAttribute('aria-invalid')).toBe('true');

        await render({});
        expect(element.hasAttribute('aria-invalid')).toBe(false);
    });

    it('lets the table controls follow the size of the editor', async () => {
        await render({ fieldInvalid: true });

        const wrapper = container.querySelector('[data-testid="rich-text-editor"]');
        // One observer for the row and column icons, one for the delete button
        expect(resizeObserved.filter(element => element === wrapper)).toHaveLength(2);
    });
});
