import { PriceListValidityService } from '../../service/helpers/price-list/price-list-validity.service';
import { ScheduledTask } from '../scheduled-task';

// TODO(v4-channels P2-4): confirm that price reads check validity as the task's doc says
/**
 * @description
 * A {@link ScheduledTask} which publishes a {@link PriceListValidityEvent} for the PriceLists whose
 * validity started or ended since its last run. It is for code which stores prices, such as a
 * search index. Reading a price does not depend on it: the price resolver is to check validity at
 * read time, as `validFrom <= time < validUntil`.
 *
 * It is part of the default `schedulerOptions.tasks`, with a schedule of every minute. It runs only
 * when a scheduler strategy is configured, such as by the {@link DefaultSchedulerPlugin}: the
 * default strategy runs no tasks. A project which sets its own `tasks` must include it.
 *
 * @example
 * ```ts
 * import { priceListValidityTask, VendureConfig } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *   // ...
 *   schedulerOptions: {
 *     tasks: [
 *       priceListValidityTask.configure({
 *         schedule: cron => cron.every(5).minutes(),
 *       }),
 *     ],
 *   },
 * };
 * ```
 *
 * @since 4.0.0
 * @docsCategory scheduled-tasks
 */
export const priceListValidityTask = new ScheduledTask({
    id: 'price-list-validity',
    description: 'Publish an event for price lists whose validity started or ended',
    schedule: cron => cron.every(1).minutes(),
    async execute({ injector, scheduledContext }) {
        return injector.get(PriceListValidityService).publishChanges(scheduledContext);
    },
});
