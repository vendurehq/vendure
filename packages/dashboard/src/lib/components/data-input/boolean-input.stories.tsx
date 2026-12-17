import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef } from 'react';
import { useController, useForm } from 'react-hook-form';
import { useArgs } from 'storybook/preview-api';

import { withDescription } from '../../../../.storybook/with-description.js';

import { BooleanInput } from './boolean-input.js';

const meta = {
    title: 'Form Inputs/BooleanInput',
    component: BooleanInput,
    ...withDescription(import.meta.url, './boolean-input.js'),
    parameters: {
        layout: 'centered',
    },
    tags: ['autodocs'],
    argTypes: {
        value: {
            control: 'boolean',
            description: 'Whether the switch is on',
        },
    },
} satisfies Meta<typeof BooleanInput>;

export default meta;
type Story = StoryObj<typeof meta>;

interface PlaygroundArgs {
    value: boolean;
    /** The number of the edit that set the value. Reset removes it. */
    edit?: number;
}

// Counts across the two playgrounds on the Docs page. Only the first one gets new args,
// so the switch keeps its own value.
let lastEdit = 0;

function SyncedBooleanInput({
    value,
    edit,
    onArgsChange,
}: Readonly<PlaygroundArgs & { onArgsChange(args: PlaygroundArgs): void }>) {
    const { control } = useForm({ defaultValues: { playground: value } });
    const { field } = useController({ control, name: 'playground' });
    const { onChange: setChecked } = field;
    const ownEdit = useRef(0);
    useEffect(() => {
        // Storybook returns each toggle as args with a delay. Skip the ones older than the last toggle.
        if (edit === undefined || edit >= ownEdit.current) {
            setChecked(value);
        }
    }, [value, edit, setChecked]);
    return (
        <div className="flex items-center gap-2">
            <BooleanInput
                {...field}
                onChange={newValue => {
                    setChecked(newValue);
                    ownEdit.current = ++lastEdit;
                    onArgsChange({ value: newValue, edit: ownEdit.current });
                }}
            />
            <label className="text-sm font-medium">Enable notifications</label>
        </div>
    );
}

export const Playground: Story = {
    args: {
        value: false,
    },
    parameters: {
        docs: {
            source: {
                code: `const { field } = useController({ control, name: 'enabled' });

<BooleanInput {...field} />`,
            },
        },
    },
    render: () => {
        const [{ value, edit }, updateArgs] = useArgs<PlaygroundArgs>();
        return <SyncedBooleanInput value={value} edit={edit} onArgsChange={updateArgs} />;
    },
};

export const ProductSettings: Story = {
    render: () => {
        const { control } = useForm({
            defaultValues: { enabled: false, featured: false, trackInventory: false, allowBackorder: false },
        });
        const { field: enabled } = useController({ control, name: 'enabled' });
        const { field: featured } = useController({ control, name: 'featured' });
        const { field: trackInventory } = useController({ control, name: 'trackInventory' });
        const { field: allowBackorder } = useController({ control, name: 'allowBackorder' });
        return (
            <div className="w-[350px] space-y-3">
                <div className="flex items-center justify-between">
                    <div>
                        <label className="text-sm font-medium">Product enabled</label>
                        <p className="text-xs text-muted-foreground">
                            Make this product visible in the catalog
                        </p>
                    </div>
                    <BooleanInput {...enabled} />
                </div>
                <div className="flex items-center justify-between">
                    <div>
                        <label className="text-sm font-medium">Featured</label>
                        <p className="text-xs text-muted-foreground">Show on homepage</p>
                    </div>
                    <BooleanInput {...featured} />
                </div>
                <div className="flex items-center justify-between">
                    <div>
                        <label className="text-sm font-medium">Track inventory</label>
                        <p className="text-xs text-muted-foreground">Monitor stock levels</p>
                    </div>
                    <BooleanInput {...trackInventory} />
                </div>
                <div className="flex items-center justify-between">
                    <div>
                        <label className="text-sm font-medium">Allow backorder</label>
                        <p className="text-xs text-muted-foreground">Accept orders when out of stock</p>
                    </div>
                    <BooleanInput {...allowBackorder} />
                </div>
            </div>
        );
    },
};

export const StringValues: Story = {
    render: () => {
        const { control } = useForm({ defaultValues: { trueValue: 'true', falseValue: 'false' } });
        const { field: trueValue } = useController({ control, name: 'trueValue' });
        const { field: falseValue } = useController({ control, name: 'falseValue' });
        return (
            <div className="space-y-4">
                <div className="flex items-center gap-2">
                    <BooleanInput {...trueValue} />
                    <label className="text-sm font-medium">String value: "true"</label>
                </div>

                <div className="flex items-center gap-2">
                    <BooleanInput {...falseValue} />
                    <label className="text-sm font-medium">String value: "false"</label>
                </div>

                <div className="text-sm text-muted-foreground">
                    Demonstrates handling of string "true"/"false" values
                </div>
            </div>
        );
    },
};
