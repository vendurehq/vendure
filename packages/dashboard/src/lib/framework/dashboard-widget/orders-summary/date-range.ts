import { differenceInCalendarDays, endOfDay, startOfDay, subDays } from 'date-fns';

export function previousPeriod(from: Date, to: Date) {
    const days = differenceInCalendarDays(to, from) + 1;
    return { from: startOfDay(subDays(from, days)), to: endOfDay(subDays(to, days)) };
}
