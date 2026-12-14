import type { Meta, StoryObj } from '@storybook/react-vite';
import { useForm } from 'react-hook-form';

import { asField } from '../../../../.storybook/as-field.js';
import { usePlaygroundValue } from '../../../../.storybook/use-playground-value.js';
import { withDescription } from '../../../../.storybook/with-description.js';

import { DateTimeInput } from './datetime-input.js';

const meta = {
    title: 'Form Inputs/DateTimeInput',
    component: DateTimeInput,
    ...withDescription(import.meta.url, './datetime-input.js'),
    parameters: {
        layout: 'centered',
    },
    tags: ['autodocs'],
    argTypes: {
        value: {
            // Storybook sends an ISO string to Controls as a `Date`, which a text control cannot show
            control: 'date',
            // The date control reports a timestamp, and a link to the story holds that timestamp
            type: 'number',
            table: { type: { summary: 'string' } },
            description: 'ISO 8601 datetime string',
        },
    },
} satisfies Meta<typeof DateTimeInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {
    args: {
        value: new Date('2024-06-15T14:30:00').toISOString(),
    },
    render: (args, { id }) => {
        const field = usePlaygroundValue(id, args);
        return (
            <div className="w-[400px]">
                <DateTimeInput
                    {...args}
                    {...field}
                    value={typeof field.value === 'number' ? new Date(field.value) : field.value}
                />
            </div>
        );
    },
};

export const FutureDate: Story = {
    render: () => {
        const { register } = useForm();
        const field = register('future');
        return (
            <div className="w-[400px]">
                <DateTimeInput {...asField(field)} />
            </div>
        );
    },
};

export const ClearableValue: Story = {
    render: () => {
        const { register } = useForm();
        const field = register('clearable');
        return (
            <div className="w-[400px]">
                <DateTimeInput {...asField(field)} />
            </div>
        );
    },
};
