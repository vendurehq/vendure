import type { Meta, StoryObj } from '@storybook/react-vite';

import { useExampleValue, usePlaygroundValue } from '../../../../.storybook/use-playground-value.js';
import { withDescription } from '../../../../.storybook/with-description.js';

import { MoneyInput } from './money-input.js';

const meta = {
    title: 'Form Inputs/MoneyInput',
    component: MoneyInput,
    ...withDescription(import.meta.url, './money-input.js'),
    parameters: {
        layout: 'centered',
    },
    tags: ['autodocs'],
    argTypes: {
        value: {
            control: 'number',
            description: 'The current value in minor units (e.g., cents)',
        },
        currency: {
            control: 'select',
            options: ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD'],
            description: 'The currency code',
        },
    },
} satisfies Meta<typeof MoneyInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {
    args: {
        value: 9999,
        currency: 'USD',
    },
    render: (args, { id }) => {
        const field = usePlaygroundValue(id, args);
        return (
            <div className="w-[300px]">
                <MoneyInput {...args} {...field} />
            </div>
        );
    },
};

export const DifferentCurrencies: Story = {
    // Each amount has a fixed currency. A change here would only reset the edited amounts
    argTypes: { currency: { table: { disable: true } } },
    args: {
        value: 9999,
    },
    render: (args, { id }) => {
        const usd = useExampleValue(id, args);
        const eur = useExampleValue(id, args);
        const gbp = useExampleValue(id, args);
        const jpy = useExampleValue(id, args);
        return (
            <div className="w-[300px] space-y-4">
                <div className="space-y-2">
                    <label className="text-sm font-medium">USD</label>
                    <MoneyInput {...usd} currency="USD" />
                </div>

                <div className="space-y-2">
                    <label className="text-sm font-medium">EUR</label>
                    <MoneyInput {...eur} currency="EUR" />
                </div>

                <div className="space-y-2">
                    <label className="text-sm font-medium">GBP</label>
                    <MoneyInput {...gbp} currency="GBP" />
                </div>

                <div className="space-y-2">
                    <label className="text-sm font-medium">JPY</label>
                    <MoneyInput {...jpy} currency="JPY" />
                </div>
            </div>
        );
    },
};

export const LargeAmount: Story = {
    args: {
        value: 123,
        currency: 'USD',
    },
    render: (args, { id }) => {
        const field = usePlaygroundValue(id, args);
        return (
            <div className="w-[300px]">
                <MoneyInput {...args} {...field} />
            </div>
        );
    },
};
