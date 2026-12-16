import { useDayPickerLocale } from '@/vdb/hooks/use-day-picker-locale.js';
import { DatePicker as UiDatePicker, type DatePickerProps } from '@vendure-io/ui/components/molecules/date-picker';
import {
    DateTimePicker as UiDateTimePicker,
    type DateTimePickerProps,
} from '@vendure-io/ui/components/molecules/date-time-picker';

export type { DatePickerProps, DateTimePickerProps };

// The dashboard exports its instant-valued DateRangePicker wrapper separately.
export type {
    DateRangePickerProps,
    DateRangePreset,
    DateRangeValue,
} from '@vendure-io/ui/components/molecules/date-range-picker';

export function DatePicker({ calendarProps, ...props }: DatePickerProps) {
    const locale = useDayPickerLocale();
    return <UiDatePicker {...props} calendarProps={{ locale, ...calendarProps }} />;
}

export function DateTimePicker({ calendarProps, ...props }: DateTimePickerProps) {
    const locale = useDayPickerLocale();
    return <UiDateTimePicker {...props} calendarProps={{ locale, ...calendarProps }} />;
}
