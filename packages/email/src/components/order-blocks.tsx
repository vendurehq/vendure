import type { CSSProperties, ReactNode } from 'react';

import {
    emailDetails,
    EmailExtensionPoint,
    orderLineDetails,
    useEmailExtensionRows,
} from '../email-extension';

import { emailTheme, FormattedDate, Money } from './blocks';
import { useEmailLabel } from './labels';
import { Column, Img, Row, Section, Text } from './react-email';

export const EMAIL_DATA_TABLE_CLASS = 'email-data-table';

/*
 * The props of the order components are minimal structural types rather than the Order entity, so
 * that they accept an Order entity, its JSON-serialized form (which is what templates receive after
 * the job queue), or plain sample data, e.g. from an email editor.
 */

export interface EmailOrderAddress {
    fullName?: string | null;
    company?: string | null;
    streetLine1?: string | null;
    streetLine2?: string | null;
    city?: string | null;
    province?: string | null;
    postalCode?: string | null;
    country?: string | null;
    phoneNumber?: string | null;
}

/**
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export interface EmailOrderLine {
    id?: string | number | null;
    quantity: number;
    discountedLinePriceWithTax: number;
    productVariant: { name: string };
    featuredAsset?: { preview: string } | null;
}

/**
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export interface EmailShippingLine {
    priceWithTax: number;
    shippingMethod?: { name: string } | null;
    /** The name of the chosen option, when the shipping method offers several. */
    shippingOptionName?: string | null;
}

/**
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export interface EmailOrder {
    code: string;
    currencyCode: string;
    orderPlacedAt?: Date | string | null;
    subTotalWithTax: number;
    totalWithTax: number;
    lines: EmailOrderLine[];
    discounts?: Array<{ description: string; amountWithTax: number }>;
    /** Surcharges and fees. They are not part of the subtotal. */
    surcharges?: Array<{ description: string; priceWithTax: number }>;
    shippingAddress?: EmailOrderAddress | null;
    customer?: { firstName?: string | null; lastName?: string | null } | null;
}

const label: CSSProperties = {
    margin: 0,
    fontSize: '12px',
    lineHeight: '18px',
    color: emailTheme.muted,
};
const value: CSSProperties = {
    margin: '2px 0 0',
    fontSize: '14px',
    lineHeight: '20px',
    fontWeight: 600,
    color: emailTheme.heading,
};

function Box({ children }: Readonly<{ children?: ReactNode }>) {
    return (
        <Section style={{ padding: `8px ${emailTheme.gutter}` }}>
            <Section
                style={{
                    border: `1px solid ${emailTheme.border}`,
                    borderRadius: '8px',
                    padding: '14px 16px',
                }}
            >
                {children}
            </Section>
        </Section>
    );
}

/**
 * @description
 * The order number, date and total in a row of three. Place it directly in {@link EmailLayout}.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export function OrderHighlights({ order }: Readonly<{ order: EmailOrder }>) {
    const orderNumberLabel = useEmailLabel('labelOrderNumber');
    const dateLabel = useEmailLabel('labelDate');
    const totalLabel = useEmailLabel('labelTotal');
    return (
        <Box>
            <Row>
                <Column style={{ width: '40%', verticalAlign: 'top' }}>
                    <Text style={label}>{orderNumberLabel}</Text>
                    <Text style={value}>{order.code}</Text>
                </Column>
                <Column style={{ width: '30%', verticalAlign: 'top' }}>
                    <Text style={label}>{dateLabel}</Text>
                    <Text style={value}>
                        <FormattedDate value={order.orderPlacedAt} />
                    </Text>
                </Column>
                <Column style={{ width: '30%', verticalAlign: 'top', textAlign: 'right' }}>
                    <Text style={label}>{totalLabel}</Text>
                    <Text style={value}>
                        <Money value={order.totalWithTax} currencyCode={order.currencyCode} />
                    </Text>
                </Column>
            </Row>
        </Box>
    );
}

/**
 * @description
 * A postal address, with an optional small heading such as "Shipping to".
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export function AddressBlock({
    heading,
    address,
}: Readonly<{ heading?: string; address?: EmailOrderAddress | null }>) {
    if (!address) {
        return null;
    }
    const cityLine = [address.postalCode, address.city].filter(Boolean).join(' ');
    const lines = [
        address.company,
        address.streetLine1,
        address.streetLine2,
        cityLine,
        address.province,
        address.country,
        address.phoneNumber,
    ].filter(Boolean);
    return (
        <>
            {heading ? <Text style={{ ...label, margin: '0 0 6px' }}>{heading}</Text> : null}
            <Text style={{ margin: 0, fontSize: '14px', lineHeight: '22px', color: emailTheme.text }}>
                {address.fullName ? (
                    <>
                        <span style={{ fontWeight: 600, color: emailTheme.heading }}>{address.fullName}</span>
                        <br />
                    </>
                ) : null}
                {lines.map(line => (
                    <span key={line}>
                        {line}
                        <br />
                    </span>
                ))}
            </Text>
        </>
    );
}

const cell: CSSProperties = {
    padding: '12px 0',
    borderBottom: `1px solid ${emailTheme.border}`,
    fontSize: '14px',
    lineHeight: '20px',
    color: emailTheme.text,
    verticalAlign: 'middle',
};
const amountCell: CSSProperties = {
    ...cell,
    textAlign: 'right',
    whiteSpace: 'nowrap',
    color: emailTheme.heading,
};
const totalsCell: CSSProperties = {
    padding: '4px 0',
    fontSize: '14px',
    lineHeight: '22px',
    color: emailTheme.text,
};
const totalsAmount: CSSProperties = { ...totalsCell, textAlign: 'right', whiteSpace: 'nowrap' };

function LineImage({ src, alt }: Readonly<{ src?: string | null; alt: string }>) {
    if (!src) {
        return (
            <div
                style={{
                    width: '56px',
                    height: '56px',
                    borderRadius: '8px',
                    backgroundColor: emailTheme.pageBackground,
                    border: `1px solid ${emailTheme.border}`,
                }}
            />
        );
    }
    return (
        <Img
            src={withPreset(src, 112)}
            alt={alt}
            width="56"
            height="56"
            style={{
                borderRadius: '8px',
                border: `1px solid ${emailTheme.border}`,
                objectFit: 'cover',
                display: 'block',
            }}
        />
    );
}

function LineName({
    name,
    quantity,
    lineId,
}: Readonly<{ name: string; quantity: number; lineId?: string | number | null }>) {
    const quantityLabel = useEmailLabel('labelQuantity');
    return (
        <>
            <span style={{ fontWeight: 600, color: emailTheme.heading }}>{name}</span>
            <br />
            <span
                style={{ fontSize: '13px', color: emailTheme.muted }}
            >{`${quantityLabel} ${quantity}`}</span>
            <EmailExtensionItemRows extensionPoint={orderLineDetails} item={{ id: lineId }} />
        </>
    );
}

/**
 * @description
 * The label and value rows that the {@link EmailExtension}s add to one item of a per-item
 * extension point, such as an order line, as small grey "Label: value" lines. Each line starts with
 * a line break, so place it after the name of the item, in the same cell or paragraph.
 * {@link OrderSummary} and {@link FulfillmentSummary} use it for {@link orderLineDetails}. Renders
 * nothing when the item has no rows.
 *
 * A template that lists the items of its own per-item extension point renders it once per item. When the
 * list can be empty, also call {@link useEmailExtensionPointRendered} once in the component that
 * renders the list.
 *
 * @example
 * ```tsx
 * <EmailText>
 *     {`${line.quantity} x ${line.name}`}
 *     <EmailExtensionItemRows extensionPoint={quoteLineDetails} item={line} />
 * </EmailText>
 * ```
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export function EmailExtensionItemRows<Item>({
    extensionPoint,
    item,
}: Readonly<{ extensionPoint: EmailExtensionPoint<Item>; item: NoInfer<Item> }>) {
    const rows = useEmailExtensionRows(extensionPoint, item);
    return rows.map(row => (
        <span key={row.key}>
            <br />
            <span style={{ fontSize: '13px', color: emailTheme.muted }}>{`${row.label}: ${row.value}`}</span>
        </span>
    ));
}

/**
 * @description
 * The label and value rows that the {@link EmailExtension}s add to an extension point about the
 * email as a whole, such as a PO number, in a box. `extensionPoint` defaults to {@link emailDetails}, the
 * `details` extension point of the default order emails. Place it directly in {@link EmailLayout}. Renders
 * nothing when there are no rows.
 *
 * A template must render each extension point that its definition declares. For a per-item extension point
 * (such as the lines of a quote), render the rows of each item with {@link EmailExtensionItemRows}.
 *
 * @example
 * ```tsx
 * <EmailExtensionRows extensionPoint={emailDetails} />
 * ```
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export function EmailExtensionRows({
    extensionPoint = emailDetails,
}: Readonly<{ extensionPoint?: EmailExtensionPoint<void> }>) {
    const rows = useEmailExtensionRows(extensionPoint);
    if (!rows.length) {
        return null;
    }
    return (
        <Box>
            {rows.map((row, index) => (
                <Section key={row.key} style={index ? { marginTop: '10px' } : undefined}>
                    <Text style={label}>{row.label}</Text>
                    <Text style={{ ...value, whiteSpace: 'pre-line' }}>{row.value}</Text>
                </Section>
            ))}
        </Box>
    );
}

function shippingLabel(shipping: string, shippingLine: EmailShippingLine): string {
    const method = shippingLine.shippingMethod?.name;
    if (!method) {
        return shipping;
    }
    return shippingLine.shippingOptionName
        ? `${shipping} (${method}: ${shippingLine.shippingOptionName})`
        : `${shipping} (${method})`;
}

/**
 * @description
 * The order lines with images, then the sub-total, discounts, shipping, surcharges and total.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export function OrderSummary({
    order,
    shippingLines = [],
}: Readonly<{
    order: EmailOrder;
    shippingLines?: EmailShippingLine[];
}>) {
    const currencyCode = order.currencyCode;
    const subtotalLabel = useEmailLabel('labelSubtotal');
    const shippingText = useEmailLabel('labelShipping');
    const totalLabel = useEmailLabel('labelTotal');
    return (
        <>
            <table
                className={EMAIL_DATA_TABLE_CLASS}
                width="100%"
                cellPadding={0}
                cellSpacing={0}
                role="presentation"
                style={{ borderCollapse: 'collapse', borderTop: `1px solid ${emailTheme.border}` }}
            >
                <tbody>
                    {order.lines.map(line => (
                        <tr key={String(line.id ?? line.productVariant.name)}>
                            <td style={{ ...cell, width: '72px' }}>
                                <LineImage src={line.featuredAsset?.preview} alt={line.productVariant.name} />
                            </td>
                            <td style={cell}>
                                <LineName
                                    name={line.productVariant.name}
                                    quantity={line.quantity}
                                    lineId={line.id}
                                />
                            </td>
                            <td style={amountCell}>
                                <Money value={line.discountedLinePriceWithTax} currencyCode={currencyCode} />
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <table
                className={EMAIL_DATA_TABLE_CLASS}
                width="100%"
                cellPadding={0}
                cellSpacing={0}
                role="presentation"
                style={{ borderCollapse: 'collapse', marginTop: '12px' }}
            >
                <tbody>
                    <tr>
                        <td style={totalsCell}>{subtotalLabel}</td>
                        <td style={totalsAmount}>
                            <Money value={order.subTotalWithTax} currencyCode={currencyCode} />
                        </td>
                    </tr>
                    {(order.discounts ?? []).map(discount => (
                        <tr key={discount.description}>
                            <td style={totalsCell}>{discount.description}</td>
                            <td style={totalsAmount}>
                                <Money value={discount.amountWithTax} currencyCode={currencyCode} />
                            </td>
                        </tr>
                    ))}
                    {shippingLines.map(shippingLine => (
                        <tr key={shippingLine.shippingMethod?.name ?? 'shipping'}>
                            <td style={totalsCell}>{shippingLabel(shippingText, shippingLine)}</td>
                            <td style={totalsAmount}>
                                <Money value={shippingLine.priceWithTax} currencyCode={currencyCode} />
                            </td>
                        </tr>
                    ))}
                    {(order.surcharges ?? []).map((surcharge, index) => (
                        <tr key={`${surcharge.description}-${index}`}>
                            <td style={totalsCell}>{surcharge.description}</td>
                            <td style={totalsAmount}>
                                <Money value={surcharge.priceWithTax} currencyCode={currencyCode} />
                            </td>
                        </tr>
                    ))}
                    <tr>
                        <td
                            style={{
                                ...totalsCell,
                                paddingTop: '12px',
                                borderTop: `1px solid ${emailTheme.border}`,
                                fontSize: '16px',
                                fontWeight: 600,
                                color: emailTheme.heading,
                            }}
                        >
                            {totalLabel}
                        </td>
                        <td
                            style={{
                                ...totalsAmount,
                                paddingTop: '12px',
                                borderTop: `1px solid ${emailTheme.border}`,
                                fontSize: '16px',
                                fontWeight: 600,
                                color: emailTheme.heading,
                            }}
                        >
                            <Money value={order.totalWithTax} currencyCode={currencyCode} />
                        </td>
                    </tr>
                </tbody>
            </table>
        </>
    );
}

export interface EmailFulfillment {
    method: string;
    trackingCode?: string | null;
    lines: Array<{
        id?: string | number | null;
        quantity: number;
        productVariant: { name: string };
        featuredAsset?: { preview: string } | null;
    }>;
}

/**
 * @description
 * The items in one fulfillment (shipment), with the shipping method and tracking code.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export function FulfillmentSummary({ fulfillment }: Readonly<{ fulfillment: EmailFulfillment }>) {
    const shippingMethodLabel = useEmailLabel('labelShippingMethod');
    const trackingNumberLabel = useEmailLabel('labelTrackingNumber');
    return (
        <>
            <Row style={{ marginBottom: '16px' }}>
                <Column style={{ width: '50%', verticalAlign: 'top' }}>
                    <Text style={label}>{shippingMethodLabel}</Text>
                    <Text style={value}>{fulfillment.method}</Text>
                </Column>
                {fulfillment.trackingCode ? (
                    <Column style={{ width: '50%', verticalAlign: 'top' }}>
                        <Text style={label}>{trackingNumberLabel}</Text>
                        <Text
                            style={{ ...value, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
                        >
                            {fulfillment.trackingCode}
                        </Text>
                    </Column>
                ) : null}
            </Row>
            <table
                className={EMAIL_DATA_TABLE_CLASS}
                width="100%"
                cellPadding={0}
                cellSpacing={0}
                role="presentation"
                style={{ borderCollapse: 'collapse', borderTop: `1px solid ${emailTheme.border}` }}
            >
                <tbody>
                    {fulfillment.lines.map(line => (
                        <tr key={String(line.id ?? line.productVariant.name)}>
                            <td style={{ ...cell, width: '72px' }}>
                                <LineImage src={line.featuredAsset?.preview} alt={line.productVariant.name} />
                            </td>
                            <td style={cell}>
                                <LineName
                                    name={line.productVariant.name}
                                    quantity={line.quantity}
                                    lineId={line.id}
                                />
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </>
    );
}

function withPreset(url: string, size: number) {
    return `${url}${url.includes('?') ? '&' : '?'}w=${size}&h=${size}&mode=crop`;
}
