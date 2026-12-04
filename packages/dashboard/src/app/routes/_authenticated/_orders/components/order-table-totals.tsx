import { Badge } from '@/vdb/components/ui/badge.js';
import { TableCell, TableRow } from '@/vdb/components/ui/table.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans } from '@lingui/react/macro';

import { Order } from '../utils/order-types.js';
import { getShippingLineLabel } from '../utils/order-utils.js';

import { MoneyGrossNet } from './money-gross-net.js';

export interface OrderTableTotalsProps {
    order: Order;
    columnCount: number;
}

export function OrderTableTotals({ order, columnCount }: Readonly<OrderTableTotalsProps>) {
    const { formatCurrency } = useLocalFormat();
    const currencyCode = order.currencyCode;
    return (
        <>
            {order.discounts?.length > 0
                ? order.discounts.map((discount, index) => (
                      <TableRow key={`${discount.description}-${index}`} className="hover:bg-transparent">
                          <TableCell colSpan={columnCount - 1} className="h-12">
                              <Trans>Discount</Trans>: {discount.description}
                          </TableCell>
                          <TableCell colSpan={1} className="h-12">
                              <MoneyGrossNet
                                  priceWithTax={discount.amountWithTax}
                                  price={discount.amount}
                                  currencyCode={currencyCode}
                              />
                          </TableCell>
                      </TableRow>
                  ))
                : null}
            <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columnCount - 1} className="h-12">
                    <Trans>Sub total</Trans>
                </TableCell>
                <TableCell colSpan={1} className="h-12">
                    <MoneyGrossNet
                        priceWithTax={order.subTotalWithTax}
                        price={order.subTotal}
                        currencyCode={currencyCode}
                    />
                </TableCell>
            </TableRow>
            {/* The sub total is the lines only, so the surcharges follow it */}
            {order.surcharges?.length > 0
                ? order.surcharges.map((surcharge, index) => (
                      <TableRow key={`${surcharge.description}-${index}`} className="hover:bg-transparent">
                          <TableCell colSpan={columnCount - 1} className="h-12">
                              <Trans>Surcharge</Trans>: {surcharge.description}
                          </TableCell>
                          <TableCell colSpan={1} className="h-12">
                              <MoneyGrossNet
                                  priceWithTax={surcharge.priceWithTax}
                                  price={surcharge.price}
                                  currencyCode={currencyCode}
                              />
                          </TableCell>
                      </TableRow>
                  ))
                : null}
            {/* With one surcharge, its row already shows the total */}
            {order.surcharges?.length > 1 ? (
                <TableRow className="hover:bg-transparent" data-testid="order-surcharge-total">
                    <TableCell colSpan={columnCount - 1} className="h-12">
                        <Trans>Surcharges total</Trans>
                    </TableCell>
                    <TableCell colSpan={1} className="h-12">
                        <MoneyGrossNet
                            priceWithTax={order.surchargeTotalWithTax}
                            price={order.surchargeTotal}
                            currencyCode={currencyCode}
                        />
                    </TableCell>
                </TableRow>
            ) : null}
            <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columnCount - 1} className="h-12">
                    <div className="flex flex-wrap gap-1">
                        <div>
                            <Trans>Shipping</Trans>
                        </div>
                        {order.shippingLines.map(sl => (
                            <Badge variant="outline" key={sl.id}>
                                {getShippingLineLabel(sl) || <Trans>No shipping method</Trans>}
                                {order.shippingLines.length > 1
                                    ? ` (${formatCurrency(sl.discountedPriceWithTax, order.currencyCode)})`
                                    : ''}
                            </Badge>
                        ))}
                    </div>
                </TableCell>
                <TableCell colSpan={1} className="h-12">
                    <MoneyGrossNet
                        priceWithTax={order.shippingWithTax}
                        price={order.shipping}
                        currencyCode={currencyCode}
                    />
                </TableCell>
            </TableRow>
            <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columnCount - 1} className="h-12 font-bold">
                    <Trans>Total</Trans>
                </TableCell>
                <TableCell colSpan={1} className="h-12 font-bold">
                    <MoneyGrossNet
                        priceWithTax={order.totalWithTax}
                        price={order.total}
                        currencyCode={currencyCode}
                    />
                </TableCell>
            </TableRow>
        </>
    );
}
