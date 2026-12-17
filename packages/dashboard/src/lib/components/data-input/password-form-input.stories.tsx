import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { RESET_STORY_ARGS } from 'storybook/internal/core-events';
import { addons } from 'storybook/preview-api';

import { withDescription } from '../../../../.storybook/with-description.js';

import { PasswordFormInput } from './password-form-input.js';

const EXAMPLE_PASSWORD = 'secret123';

const meta = {
    title: 'Form Inputs/PasswordFormInput',
    component: PasswordFormInput,
    ...withDescription(import.meta.url, './password-form-input.js'),
    parameters: {
        layout: 'centered',
        // The accessibility report quotes the HTML of each input, which holds the typed password
        a11y: { config: { noHtml: true } },
        // Code built from the rendered example would print the state of the form
        docs: { source: { type: 'code' } },
    },
    tags: ['autodocs'],
    argTypes: {
        value: {
            // The page link shows this value, so Controls offers no way to type a password
            options: ['', EXAMPLE_PASSWORD],
            control: { type: 'inline-radio', labels: { '': 'Empty', [EXAMPLE_PASSWORD]: 'Example' } },
            description: 'The initial password value. Typed passwords stay in the field.',
        },
        disabled: {
            control: 'boolean',
            description: 'Whether the input is disabled',
        },
    },
} satisfies Meta<typeof PasswordFormInput>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Controls and the page link show the args, so a typed password must never reach them. The fields start
 * with `values`, and take new `values`. They keep the typed passwords when another arg changes.
 *
 * A full Reset returns every field to `values`. A reset of single args does so only when it names
 * `valueArg`, the arg that holds the initial password.
 *
 * Reset must also work when no arg changed, and then only its event tells. The event comes from the same
 * internal Storybook path as the events in `use-playground-value.ts`. Check it when you update Storybook.
 */
function usePasswordFields<T extends Record<string, string>>(storyId: string, values: T, valueArg?: string) {
    const { control, reset } = useForm<Record<keyof T & string, string>>({ values });
    useEffect(() => {
        const channel = addons.getChannel();
        const onReset = (event: { storyId: string; argNames?: string[] }) => {
            const isReset = !event.argNames || event.argNames.some(name => name === valueArg);
            if (event.storyId === storyId && isReset) {
                reset();
            }
        };
        channel.on(RESET_STORY_ARGS, onReset);
        return () => channel.off(RESET_STORY_ARGS, onReset);
    }, [storyId, valueArg, reset]);
    return control;
}

export const Playground: Story = {
    args: {
        value: EXAMPLE_PASSWORD,
        disabled: false,
    },
    render: (args: { value?: string; disabled?: boolean }, { id }) => {
        const control = usePasswordFields(id, { password: args.value ?? '' }, 'value');
        return (
            <div className="grid grid-cols-[minmax(0,300px)]">
                <Controller
                    control={control}
                    name="password"
                    render={({ field }) => <PasswordFormInput {...args} {...field} />}
                />
            </div>
        );
    },
};

export const ChangePassword: Story = {
    // Each input has its own value, so one control cannot set them
    argTypes: { value: { table: { disable: true } } },
    render: (args: { disabled?: boolean }, { id }) => {
        const control = usePasswordFields(id, {
            currentPassword: '',
            newPassword: '',
            confirmPassword: '',
        });
        return (
            <div className="grid grid-cols-[minmax(0,300px)] gap-4">
                <div className="space-y-2">
                    <label className="text-sm font-medium">Current Password</label>
                    <Controller
                        control={control}
                        name="currentPassword"
                        render={({ field }) => <PasswordFormInput {...field} disabled={args.disabled} />}
                    />
                </div>
                <div className="space-y-2">
                    <label className="text-sm font-medium">New Password</label>
                    <Controller
                        control={control}
                        name="newPassword"
                        render={({ field }) => <PasswordFormInput {...field} disabled={args.disabled} />}
                    />
                </div>
                <div className="space-y-2">
                    <label className="text-sm font-medium">Confirm New Password</label>
                    <Controller
                        control={control}
                        name="confirmPassword"
                        render={({ field }) => <PasswordFormInput {...field} disabled={args.disabled} />}
                    />
                </div>
            </div>
        );
    },
};
