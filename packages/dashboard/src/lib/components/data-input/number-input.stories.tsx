import type { ConfigurableFieldDef } from '@/vdb/framework/form-engine/form-engine-types.js';
import type { Meta, StoryObj } from '@storybook/react-vite';

import { usePlaygroundValue } from '../../../../.storybook/use-playground-value.js';
import { withDescription } from '../../../../.storybook/with-description.js';

import { NumberInput } from './number-input.js';

const meta = {
    title: 'Form Inputs/NumberInput',
    component: NumberInput,
    ...withDescription(import.meta.url, './number-input.js'),
    parameters: {
        layout: 'centered',
    },
    tags: ['autodocs'],
    argTypes: {
        value: {
            control: 'number',
            description: 'The current value',
        },
        min: {
            control: 'number',
            description: 'Minimum value',
        },
        max: {
            control: 'number',
            description: 'Maximum value',
        },
        step: {
            control: 'number',
            description: 'Step increment',
        },
        disabled: {
            control: 'boolean',
            description: 'Whether the input is disabled',
        },
    },
} satisfies Meta<typeof NumberInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {
    args: {
        value: 42,
        min: 0,
        max: 100,
        step: 1,
        disabled: false,
    },
    render: (args, { id }) => {
        const field = usePlaygroundValue(id, args);
        return (
            <div className="w-[300px]">
                <NumberInput {...args} {...field} />
            </div>
        );
    },
};

export const Float: Story = {
    args: {
        step: 0.01,
    },
    render: (args: { step?: number; value?: unknown }, { id }) => {
        const field = usePlaygroundValue(id, args);
        return (
            <div className="w-[300px] space-y-2">
                <NumberInput {...args} {...field} fieldDef={{ type: 'float' } as ConfigurableFieldDef} />
                <div className="text-sm text-muted-foreground">
                    {/* The input uses the same step when the control is empty */}
                    <div>Floating point with step {args.step ?? 0.01}</div>
                </div>
            </div>
        );
    },
};

export const WithPrefixAndSuffix: Story = {
    args: {
        step: 10,
    },
    render: (args, { id }) => {
        const field = usePlaygroundValue(id, args);
        return (
            <div className="w-[300px] space-y-2">
                <NumberInput
                    {...args}
                    {...field}
                    fieldDef={{ ui: { prefix: '$', suffix: 'USD' } } as ConfigurableFieldDef}
                />
                <div className="text-sm text-muted-foreground">
                    Demonstrates fieldDef.ui.prefix and fieldDef.ui.suffix
                </div>
            </div>
        );
    },
};

export const NullValue: Story = {
    render: (args, { id }) => {
        const field = usePlaygroundValue(id, args);
        return (
            <div className="w-[300px] space-y-2">
                <NumberInput {...args} {...field} />
                <div className="text-sm text-muted-foreground">
                    <div className="mt-1 text-xs">When input is cleared, value becomes null</div>
                </div>
            </div>
        );
    },
};
