import type { Meta, StoryObj } from '@storybook/react-vite';

import { usePlaygroundValue } from '../../../../.storybook/use-playground-value.js';
import { withDescription } from '../../../../.storybook/with-description.js';

import { TextInput } from './text-input.js';

const meta = {
    title: 'Form Inputs/TextInput',
    component: TextInput,
    ...withDescription(import.meta.url, './text-input.js'),
    parameters: {
        layout: 'centered',
    },
    tags: ['autodocs'],
    argTypes: {
        value: {
            control: 'text',
            description: 'The current value',
        },
        placeholder: {
            control: 'text',
            description: 'Placeholder text',
        },
        disabled: {
            control: 'boolean',
            description: 'Whether the input is disabled',
        },
    },
    render: (args, { id }) => {
        const field = usePlaygroundValue(id, args);
        return <TextInput {...args} {...field} />;
    },
} satisfies Meta<typeof TextInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {
    args: {
        value: 'Edit me!',
        placeholder: 'Enter text',
        disabled: false,
    },
};

export const LongText: Story = {
    args: {
        value: 'This text is much longer than the input. '.repeat(8).trim(),
    },
};
