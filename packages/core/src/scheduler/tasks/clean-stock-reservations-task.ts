import { StockReservationService } from '../../service/services/stock-reservation.service';
import { ScheduledTask } from '../scheduled-task';

/**
 * @description
 * A {@link ScheduledTask} that deletes expired {@link StockReservation}s. An expired reservation
 * stops counting when it expires, whether or not this task has run, so the task only keeps the
 * table small.
 *
 * @example
 * ```ts
 * import { cleanStockReservationsTask, VendureConfig } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *   // ...
 *   schedulerOptions: {
 *     tasks: [
 *       cleanStockReservationsTask.configure({
 *         // The default schedule is every hour
 *         schedule: cron => cron.every(15).minutes(),
 *         params: {
 *           // How many reservations to delete in each batch
 *           // Default: 1000
 *           batchSize: 5_000,
 *         },
 *       }),
 *     ],
 *   },
 * };
 * ```
 *
 * @since 4.0.0
 * @docsCategory scheduled-tasks
 */
export const cleanStockReservationsTask = new ScheduledTask({
    id: 'clean-stock-reservations',
    description: 'Delete expired stock reservations from the database',
    params: {
        batchSize: 1000,
    },
    schedule: cron => cron.every(1).hours(),
    async execute({ injector, params, scheduledContext }) {
        const deleted = await injector
            .get(StockReservationService)
            .deleteExpired(scheduledContext, params.batchSize);
        return { deleted };
    },
});
