import type { Meta, StoryObj } from '@storybook/react-vite';

import { usePlaygroundValue } from '../../../../.storybook/use-playground-value.js';
import { withDescription } from '../../../../.storybook/with-description.js';

import { TextareaInput } from './textarea-input.js';

const meta = {
    title: 'Form Inputs/TextareaInput',
    component: TextareaInput,
    ...withDescription(import.meta.url, './textarea-input.js'),
    parameters: {
        layout: 'centered',
    },
    tags: ['autodocs'],
    argTypes: {
        value: {
            control: 'text',
            description: 'The current value',
        },
        disabled: {
            control: 'boolean',
            description: 'Whether the textarea is disabled',
        },
    },
    render: (args, { id }) => {
        const field = usePlaygroundValue(id, args);
        return (
            <div className="grid grid-cols-[minmax(0,500px)]">
                {/* A textarea keeps its text when its value becomes null, so Reset sends an empty text */}
                <TextareaInput {...args} {...field} value={field.value ?? ''} />
            </div>
        );
    },
} satisfies Meta<typeof TextareaInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {
    args: {
        value: 'Edit this text!\nMultiple lines supported.',
        disabled: false,
    },
};

export const LongText: Story = {
    args: {
        value: Array(4).fill('This paragraph is longer than one line. '.repeat(4).trim()).join('\n\n'),
    },
};
