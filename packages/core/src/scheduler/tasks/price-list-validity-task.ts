import { PriceListValidityService } from '../../service/helpers/price-list/price-list-validity.service';
import { ScheduledTask } from '../scheduled-task';

/**
 * @description
 * A {@link ScheduledTask} which publishes a {@link PriceListValidityEvent} for the PriceLists whose
 * validity started or ended since its last run. Prices read through the API do not depend on it,
 * because validity is checked when a price is read. It is for code which stores prices, such as a
 * search index.
 *
 * It runs every minute by default, and is part of the default `schedulerOptions.tasks`.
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
