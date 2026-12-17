import type { ConfigurableFieldDef } from '@/vdb/framework/form-engine/form-engine-types.js';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef } from 'react';
import { useController, useForm } from 'react-hook-form';
import { useArgs } from 'storybook/preview-api';

import { asField } from '../../../../.storybook/as-field.js';
import { withDescription } from '../../../../.storybook/with-description.js';
import { Field, FieldDescription, FieldError, FieldLabel } from '../ui/field.js';

import { RichTextInput } from './rich-text-input.js';

const meta = {
    title: 'Form Inputs/RichTextInput',
    component: RichTextInput,
    ...withDescription(import.meta.url, './rich-text-input.js'),
    parameters: {
        layout: 'centered',
    },
    tags: ['autodocs'],
    argTypes: {
        value: {
            control: 'text',
            description: 'The rich text HTML content',
        },
    },
} satisfies Meta<typeof RichTextInput>;

export default meta;
type Story = StoryObj<typeof meta>;

interface PlaygroundArgs {
    value: string;
    /** The number of the edit that set the value. Reset removes it. */
    edit?: number;
}

// Counts across the two playgrounds on the Docs page
let lastEdit = 0;

// Storybook's `useArgs` throws when React state re-renders the story itself, so the state lives here.
function SyncedRichTextInput({
    value,
    edit,
    onArgsChange,
}: Readonly<PlaygroundArgs & { onArgsChange(args: PlaygroundArgs): void }>) {
    const { control } = useForm({ defaultValues: { content: value } });
    const { field } = useController({ control, name: 'content' });
    const { onChange: setContent } = field;
    const ownEdit = useRef(0);
    useEffect(() => {
        // Storybook returns each edit as args with a delay. Skip the ones older than the last edit,
        // because they would remove newer characters.
        if (edit === undefined || edit >= ownEdit.current) {
            setContent(value);
        }
    }, [value, edit, setContent]);
    return (
        <div className="grid grid-cols-[minmax(0,600px)]">
            <RichTextInput
                {...field}
                onChange={newValue => {
                    setContent(newValue);
                    ownEdit.current = ++lastEdit;
                    onArgsChange({ value: newValue, edit: ownEdit.current });
                }}
            />
        </div>
    );
}

export const Playground: Story = {
    args: {
        value: '<p>Edit this <strong>rich text</strong> content!</p>',
    },
    parameters: {
        docs: {
            source: {
                code: `const { field } = useController({ control, name: 'content' });

<RichTextInput {...field} />`,
            },
        },
    },
    render: () => {
        const [{ value, edit }, updateArgs] = useArgs<PlaygroundArgs>();
        return <SyncedRichTextInput value={value} edit={edit} onArgsChange={updateArgs} />;
    },
};

export const EmptyEditor: Story = {
    render: () => {
        const { control } = useForm({ defaultValues: { empty: '' } });
        const { field } = useController({ control, name: 'empty' });
        return (
            <div className="grid grid-cols-[minmax(0,600px)]">
                <RichTextInput {...field} />
            </div>
        );
    },
};

export const WithValidationError: Story = {
    render: () => {
        const { control } = useForm({
            defaultValues: {
                description: '',
                customDetails: '<p>Made to order.</p>',
                message: '<p>Thanks for your order.</p>',
                care: '<p>Wash by hand.</p>',
            },
        });
        const { field: description } = useController({ control, name: 'description' });
        const { field: customDetails } = useController({ control, name: 'customDetails' });
        const { field: message } = useController({ control, name: 'message' });
        const { field: care } = useController({ control, name: 'care' });
        const descriptionMissing = !description.value || description.value === '<p></p>';
        return (
            <div className="grid grid-cols-[minmax(0,600px)] gap-4">
                <Field data-invalid={descriptionMissing || undefined}>
                    <FieldLabel htmlFor="field-description">Description</FieldLabel>
                    <RichTextInput {...description} id="field-description" />
                    <FieldDescription>Describe the product.</FieldDescription>
                    {descriptionMissing && <FieldError>Enter a description.</FieldError>}
                </Field>
                <Field>
                    <FieldLabel htmlFor="field-custom-details">Additional details</FieldLabel>
                    <RichTextInput {...customDetails} />
                </Field>
                <Field>
                    <FieldLabel>Message</FieldLabel>
                    <RichTextInput {...message} />
                </Field>
                <Field>
                    <div className="flex items-baseline gap-4">
                        <div className="flex-1">
                            <FieldLabel>Care instructions</FieldLabel>
                        </div>
                        <div className="flex-[2]">
                            <RichTextInput {...care} />
                        </div>
                    </div>
                </Field>
            </div>
        );
    },
};

export const WithComplexContent: Story = {
    render: () => {
        const { control } = useForm({
            defaultValues: {
                complex: `
                    <h2>Product Description</h2>
                    <p>This is a <strong>high-quality</strong> product with the following features:</p>
                    <ul>
                        <li>Feature one with <em>emphasis</em></li>
                        <li>Feature two with a <a href="https://example.com">link</a></li>
                        <li>Feature three</li>
                    </ul>
                    <blockquote>
                        <p>Customer testimonial goes here</p>
                    </blockquote>
                `,
            },
        });
        const { field } = useController({ control, name: 'complex' });
        return (
            <div className="grid grid-cols-[minmax(0,600px)]">
                <RichTextInput {...field} />
            </div>
        );
    },
};

export const ReadonlyMode: Story = {
    render: () => {
        const { register } = useForm();
        const field = register('readonly');
        return (
            <div className="grid grid-cols-[minmax(0,600px)]">
                <RichTextInput
                    {...asField(field)}
                    value="<p>This content is <strong>readonly</strong> and cannot be edited.</p>"
                    fieldDef={{ readonly: true } as ConfigurableFieldDef}
                />
            </div>
        );
    },
};
