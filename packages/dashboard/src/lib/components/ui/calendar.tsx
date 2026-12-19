import { useDayPickerLocale } from '@/vdb/hooks/use-day-picker-locale.js';
import { Calendar as UiCalendar } from '@vendure-io/ui/components/atoms/calendar';
import type { ComponentProps } from 'react';

export { CalendarDayButton } from '@vendure-io/ui/components/atoms/calendar';

export function Calendar(props: ComponentProps<typeof UiCalendar>) {
    const locale = useDayPickerLocale();
    return <UiCalendar locale={locale} {...props} />;
}
