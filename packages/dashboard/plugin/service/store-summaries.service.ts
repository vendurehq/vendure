import { Injectable } from '@nestjs/common';
import { OrderType, Permission } from '@vendure/common/lib/generated-types';
import {
    CurrencyCode,
    ID,
    Order,
    RequestContext,
    Store,
    StoreService,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
import { endOfDay, startOfDay } from 'date-fns';

import { DashboardStoreSummariesInput, DashboardStoreSummary } from '../types.js';

/** The most Stores in one answer: the limit of `storeIds`, and of `take` without them. */
const MAX_STORES = 100;

type RawStoreTotals = {
    storeId: ID;
    currencyCode: CurrencyCode;
    orderCount: string | number;
    totalWithTax: string | number;
};

type StoreTotals = Omit<DashboardStoreSummary, 'store'>;

/**
 * Sums up the orders of several Stores, each in its own currencies. Amounts in different currencies
 * are never added up.
 */
@Injectable()
export class StoreSummariesService {
    constructor(
        private readonly connection: TransactionalConnection,
        private readonly storeService: StoreService,
    ) {}

    /**
     * Returns the Stores of `input.storeIds`, or else those with orders in the period. The Stores with
     * the most orders come first. A Store in which the active user can't read orders is left out.
     */
    async getSummaries(
        ctx: RequestContext,
        { startDate, endDate, storeIds, take }: DashboardStoreSummariesInput,
    ): Promise<DashboardStoreSummary[]> {
        if (storeIds && storeIds.length > MAX_STORES) {
            throw new UserInputError(`storeIds can have at most ${MAX_STORES} ids`);
        }
        const readableIds = await this.storeService.getCoveredStoreIds(ctx, {
            permissions: [Permission.ReadOrder],
        });
        const requestedIds = storeIds?.map(String).filter(id => isReadable(id, readableIds));
        const includedIds = requestedIds ?? readableIds?.map(String);
        if (includedIds?.length === 0) {
            return [];
        }
        const totals = await this.loadTotals(
            ctx,
            startOfDay(new Date(startDate)),
            endOfDay(new Date(endDate)),
            includedIds,
        );
        // The Stores asked for are all listed, also those without orders
        const limit = requestedIds ? undefined : Math.min(Math.max(take ?? MAX_STORES, 0), MAX_STORES);
        const countOrders = (id: string) => totals.get(id)?.orderCount ?? 0;
        const listedIds = (requestedIds ? [...new Set(requestedIds)] : [...totals.keys()])
            .sort((a, b) => countOrders(b) - countOrders(a) || a.localeCompare(b, 'en', { numeric: true }))
            .slice(0, limit);
        if (listedIds.length === 0) {
            return [];
        }
        // Not a list query, whose `take` has a limit that depends on the configuration
        const stores = await this.connection
            .getRepository(ctx, Store)
            .createQueryBuilder('store')
            .where('store.id IN (:...listedIds)', { listedIds })
            .getMany();
        return listedIds.flatMap(id => {
            const store = stores.find(s => String(s.id) === id);
            return store ? { store, ...(totals.get(id) ?? { orderCount: 0, revenue: [] }) } : [];
        });
    }

    /** The totals by the id of the Store. A Store without orders in the period has none. */
    private async loadTotals(
        ctx: RequestContext,
        startDate: Date,
        endDate: Date,
        storeIds: ID[] | undefined,
    ): Promise<Map<string, StoreTotals>> {
        const qb = this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .select('order.storeId', 'storeId')
            .addSelect('order.currencyCode', 'currencyCode')
            .addSelect('COUNT(order.id)', 'orderCount')
            .addSelect('COALESCE(SUM(order.totalWithTax), 0)', 'totalWithTax')
            .where('order.orderPlacedAt >= :startDate', { startDate: startDate.toISOString() })
            .andWhere('order.orderPlacedAt <= :endDate', { endDate: endDate.toISOString() })
            // The orders of the Sellers are parts of an order of the Store, which has their totals
            .andWhere('order.type != :sellerOrderType', { sellerOrderType: OrderType.Seller });
        if (storeIds) {
            qb.andWhere('order.storeId IN (:...storeIds)', { storeIds });
        }
        const rows: RawStoreTotals[] = await qb
            .groupBy('order.storeId')
            .addGroupBy('order.currencyCode')
            .getRawMany();

        const totals = new Map<string, StoreTotals>();
        for (const { storeId, currencyCode, orderCount, totalWithTax } of rows) {
            const store = totals.get(String(storeId)) ?? { orderCount: 0, revenue: [] };
            store.orderCount += Number(orderCount);
            store.revenue.push({ currencyCode, totalWithTax: Number(totalWithTax) });
            totals.set(String(storeId), store);
        }
        for (const { revenue } of totals.values()) {
            revenue.sort((a, b) => a.currencyCode.localeCompare(b.currencyCode));
        }
        return totals;
    }
}

const isReadable = (id: string, readableIds: ID[] | undefined) =>
    !readableIds || readableIds.some(readableId => String(readableId) === id);
