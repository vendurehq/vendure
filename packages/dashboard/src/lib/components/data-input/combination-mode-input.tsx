import { SegmentedControl, SegmentedControlItem } from '@/vdb/components/ui/segmented-control.js';
import { DashboardFormComponentProps } from '@/vdb/framework/form-engine/form-engine-types.js';
import { Trans, useLingui } from '@lingui/react/macro';

export type CombinationModeInputProps = DashboardFormComponentProps & {
    position?: number;
};

export const CombinationModeInput = ({
    value,
    onChange,
    position,
    disabled,
    // Not passed on: SegmentedControl places its picked fill through its own ref, and a `ref` in
    // its props replaces that one, so no segment would show as picked.
    ref: _ref,
    ...props
}: Readonly<CombinationModeInputProps>) => {
    const { t } = useLingui();
    const booleanValue = value === 'true' || value === true;

    // Only show for items after the first one
    const selectable = position !== undefined && position > 0;

    if (!selectable) {
        return null;
    }

    return (
        <SegmentedControl
            size="sm"
            value={booleanValue ? 'and' : 'or'}
            onValueChange={next => onChange(next === 'and')}
            disabled={disabled}
            aria-label={t`Combine with the condition before`}
            {...props}
        >
            <SegmentedControlItem value="and">
                <Trans>AND</Trans>
            </SegmentedControlItem>
            <SegmentedControlItem value="or">
                <Trans>OR</Trans>
            </SegmentedControlItem>
        </SegmentedControl>
    );
};
