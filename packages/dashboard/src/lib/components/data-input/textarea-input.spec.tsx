import { getInputComponent } from '@/vdb/framework/extension-api/input-component-extensions.js';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Controller, useForm, type UseFormReturn } from 'react-hook-form';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: vi.fn(), mutate: vi.fn() } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type NotesForm = { notes: string | null; other: string };

let container: HTMLDivElement;
let root: Root;
let form: UseFormReturn<NotesForm>;
const onFieldChange = vi.fn();
let consoleError: MockInstance<typeof console.error>;

function TestForm({
    componentId,
    values,
    disabled,
    readonly,
}: {
    componentId: string;
    values: NotesForm;
    disabled?: boolean;
    readonly?: boolean;
}) {
    form = useForm<NotesForm>({ defaultValues: values, values });
    // Subscribes to the dirty state, as the Update button of a detail page does
    const { isDirty } = form.formState;
    const Component = getInputComponent(componentId)!;
    return (
        <>
            <Controller
                control={form.control}
                name="notes"
                disabled={disabled}
                render={({ field }) => (
                    <Component
                        {...field}
                        onChange={value => {
                            onFieldChange(value);
                            field.onChange(value);
                        }}
                        fieldDef={{ name: 'notes', type: 'text', readonly } as any}
                    />
                )}
            />
            <output>{isDirty ? 'dirty' : 'clean'}</output>
        </>
    );
}

beforeEach(() => {
    onFieldChange.mockClear();
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    const reactWarnings = consoleError.mock.calls;
    vi.restoreAllMocks();
    // React logs its null value and controlled/uncontrolled warnings only once per run
    expect(reactWarnings).toEqual([]);
});

const textarea = () => container.querySelector('textarea') as HTMLTextAreaElement;
const dirtyState = () => container.querySelector('output')?.textContent;

const render = (props: Parameters<typeof TestForm>[0]) =>
    act(async () => root.render(<TestForm {...props} />));

const type = (text: string) =>
    act(async () => {
        // Through the prototype, so React sees the new value as user input
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
            textarea(),
            textarea().value + text,
        );
        textarea().dispatchEvent(new Event('input', { bubbles: true }));
    });

async function submit() {
    const onSubmit = vi.fn();
    await act(async () => form.handleSubmit(onSubmit)());
    return onSubmit.mock.calls[0][0] as NotesForm;
}

// OSS-1952
describe.each(['textarea-form-input', 'json-editor-form-input'])('%s', componentId => {
    const text = 'Line one\nLine two';

    it.each([
        { name: 'null', empty: null },
        { name: 'an empty string', empty: '' },
    ])('clears the text when the loaded value changes to $name', async ({ empty }) => {
        await render({ componentId, values: { notes: text, other: 'a' } });
        const element = textarea();
        expect(element.value).toBe(text);

        await render({ componentId, values: { notes: empty, other: 'b' } });

        expect(textarea()).toBe(element);
        expect(element.value).toBe('');
        expect(form.getValues('notes')).toBe(empty);
        expect(dirtyState()).toBe('clean');
        expect(onFieldChange).not.toHaveBeenCalled();
    });

    // react-hook-form never passes `undefined` after the first render, but a caller without a form can
    it('clears the text when the value prop changes to undefined', async () => {
        const Component = getInputComponent(componentId)!;
        const renderValue = (value: string | undefined) =>
            act(async () =>
                root.render(
                    <Component
                        name="notes"
                        ref={vi.fn()}
                        onBlur={vi.fn()}
                        onChange={onFieldChange}
                        value={value}
                    />,
                ),
            );
        await renderValue(text);
        await renderValue(undefined);

        expect(textarea().value).toBe('');
        expect(onFieldChange).not.toHaveBeenCalled();
    });

    it('keeps a null value through focus, blur and submit', async () => {
        await render({ componentId, values: { notes: text, other: 'a' } });
        await act(async () => form.reset({ notes: null, other: 'a' }));
        await act(async () => textarea().focus());
        await act(async () => textarea().blur());

        expect(textarea().value).toBe('');
        expect(form.getFieldState('notes').isTouched).toBe(true);
        expect(dirtyState()).toBe('clean');
        expect(onFieldChange).not.toHaveBeenCalled();
        expect((await submit()).notes).toBeNull();
    });

    it('submits only the new text when the user types after a reset', async () => {
        await render({ componentId, values: { notes: text, other: 'a' } });

        for (const next of ['First', 'Second\nline']) {
            await act(async () => form.reset({ notes: null, other: 'a' }));
            expect(textarea().value).toBe('');
            await type(next);
            expect(textarea().value).toBe(next);
            expect(dirtyState()).toBe('dirty');
            expect((await submit()).notes).toBe(next);
        }
    });

    it('shows text again after a null value', async () => {
        await render({ componentId, values: { notes: null, other: 'a' } });
        expect(textarea().value).toBe('');

        await act(async () => form.reset({ notes: text, other: 'a' }));

        expect(textarea().value).toBe(text);
        expect(dirtyState()).toBe('clean');
    });

    it.each([
        { name: 'disabled', props: { disabled: true } },
        { name: 'read-only', props: { readonly: true } },
    ])('clears a $name field and keeps it disabled', async ({ props }) => {
        await render({ componentId, values: { notes: text, other: 'a' }, ...props });
        expect(textarea().value).toBe(text);
        expect(textarea().disabled).toBe(true);

        await render({ componentId, values: { notes: null, other: 'a' }, ...props });

        expect(textarea().value).toBe('');
        expect(textarea().disabled).toBe(true);
        expect(onFieldChange).not.toHaveBeenCalled();
    });
});
