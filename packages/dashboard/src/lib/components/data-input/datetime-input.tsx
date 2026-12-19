import { DateTimePicker } from '@/vdb/components/ui/date-picker.js';
import { DashboardFormComponentProps } from '@/vdb/framework/form-engine/form-engine-types.js';
import { isFieldDisabled } from '@/vdb/framework/form-engine/utils.js';
import { useLingui } from '@lingui/react/macro';

export { useDayPickerLocale } from '@/vdb/hooks/use-day-picker-locale.js';

/**
 * @description
 * A component for selecting a date and time.
 *
 * @docsCategory form-components
 * @docsPage DateTimeInput
 */
export function DateTimeInput({ value, onChange, fieldDef, disabled }: Readonly<DashboardFormComponentProps>) {
    const { t } = useLingui();
    const readOnly = isFieldDisabled(disabled, fieldDef);
    // The form engine may hold either a `Date` (e.g. from a filter) or an ISO
    // string; the v2 picker is string-valued and edits the instant in the
    // user's local zone.
    const isoValue = value instanceof Date ? value.toISOString() : (value ?? undefined);

    return (
        <DateTimePicker
            value={isoValue || undefined}
            disabled={readOnly}
            placeholder={t`Pick a date and time`}
            onValueChange={next => onChange(next ?? null)}
        />
    );
}
