import { SegmentedControl, SegmentedControlItem } from '@/vdb/components/ui/segmented-control.js';
import { DashboardFormComponentProps } from '@/vdb/framework/form-engine/form-engine-types.js';
import { useLingui } from '@lingui/react/macro';

export type CombinationModeInputProps = DashboardFormComponentProps & {
    position?: number;
};

export const CombinationModeInput = ({
    value,
    onChange,
    position,
    disabled,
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
            {/* Plain strings, not <Trans>: a lone element child makes a segment an icon-only square. */}
            <SegmentedControlItem value="and">{t`AND`}</SegmentedControlItem>
            <SegmentedControlItem value="or">{t`OR`}</SegmentedControlItem>
        </SegmentedControl>
    );
};
