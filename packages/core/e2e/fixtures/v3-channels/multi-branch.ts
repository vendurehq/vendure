import { Permission } from '@vendure/common/lib/generated-types';

import { catalogAdmin, catalogAndOrderReader, orderAdmin } from './permissions';
import { DEFAULT, FixtureDefinition, ProductSlug } from './types';

const ALL_PRODUCTS: ProductSlug[] = ['mug', 'tshirt', 'poster', 'lamp'];
const BRANCHES = ['branch-north', 'branch-south', 'branch-east', 'branch-west'];

/**
 * A multi-branch quick-commerce (grocery) archetype based on a production Vendure 3.8 setup:
 * - `__default_channel__` acts as head office (sees all orders, products, customers, and stock locations).
 * - Four physical branch Channels share the same country, currency, language, tax zone, Seller,
 *   full catalog, and CustomerPool, with customers shopping across multiple branches.
 * - Each branch has distinct `product_variant_price` rows, its own dedicated `StockLocation`
 *   (linked to `__default_channel__` + that branch), and its own staff/rider `Role`s.
 * - PaymentMethods, ShippingMethods, Collections, and Promotions are shared across all branches.
 * - Each order belongs to `__default_channel__` + one branch.
 */
export const multiBranch: FixtureDefinition = {
    name: 'multi_branch',
    description:
        'Multi-branch quick-commerce with head-office default Channel, per-branch prices, stock locations, and staff/rider roles',
    channels: [
        { code: 'branch-north', products: ALL_PRODUCTS, priceFactor: 1.05 },
        { code: 'branch-south', products: ALL_PRODUCTS, priceFactor: 1.1 },
        { code: 'branch-east', products: ALL_PRODUCTS, priceFactor: 1.15 },
        { code: 'branch-west', products: ALL_PRODUCTS, priceFactor: 1.2 },
    ],
    stockLocations: [
        { name: 'North Branch Stock', channels: ['branch-north'] },
        { name: 'South Branch Stock', channels: ['branch-south'] },
        { name: 'East Branch Stock', channels: ['branch-east'] },
        { name: 'West Branch Stock', channels: ['branch-west'] },
    ],
    admins: [
        { name: 'head-office', permissions: orderAdmin, channels: [DEFAULT] },
        { name: 'catalog-hq', permissions: catalogAdmin, channels: [DEFAULT] },
        { name: 'north-staff', permissions: orderAdmin, channels: ['branch-north'] },
        { name: 'north-rider', permissions: [Permission.ReadOrder], channels: ['branch-north'] },
        { name: 'south-staff', permissions: orderAdmin, channels: ['branch-south'] },
        { name: 'east-staff', permissions: orderAdmin, channels: ['branch-east'] },
        { name: 'west-staff', permissions: orderAdmin, channels: ['branch-west'] },
        { name: 'area-manager', permissions: orderAdmin, channels: ['branch-north', 'branch-south'] },
    ],
    apiKeys: [{ name: 'pos-north', permissions: catalogAndOrderReader, channels: ['branch-north'] }],
    customers: [
        { emailAddress: 'ann@example.com', channel: 'branch-north' },
        { emailAddress: 'ben@example.com', channel: 'branch-east' },
        { emailAddress: 'cara@example.com', channel: 'branch-south' },
    ],
    collections: [{ name: 'groceries', channels: BRANCHES }],
    promotions: [{ name: 'free-delivery', channels: BRANCHES }],
    shippingMethods: [
        { code: 'express-delivery', channels: BRANCHES },
        { code: 'branch-pickup', channels: BRANCHES },
    ],
    paymentMethods: [
        { code: 'card-online', channels: BRANCHES },
        { code: 'cash-on-delivery', channels: BRANCHES },
    ],
    orders: [
        {
            channel: 'branch-north',
            emailAddress: 'ann@example.com',
            products: ['mug', 'tshirt'],
            shippingMethods: ['express-delivery'],
            paymentMethod: 'card-online',
        },
        {
            channel: 'branch-south',
            emailAddress: 'ann@example.com',
            products: ['poster'],
            shippingMethods: ['branch-pickup'],
            paymentMethod: 'cash-on-delivery',
        },
        {
            channel: 'branch-south',
            emailAddress: 'cara@example.com',
            products: ['mug'],
            shippingMethods: ['express-delivery'],
            paymentMethod: 'card-online',
        },
        {
            channel: 'branch-east',
            emailAddress: 'ben@example.com',
            products: ['lamp'],
            shippingMethods: ['express-delivery'],
            paymentMethod: 'cash-on-delivery',
        },
        {
            channel: 'branch-east',
            emailAddress: 'cara@example.com',
            products: ['tshirt'],
            shippingMethods: ['branch-pickup'],
            paymentMethod: 'card-online',
        },
        {
            channel: 'branch-west',
            emailAddress: 'ben@example.com',
            products: ['mug', 'lamp'],
            shippingMethods: ['express-delivery'],
            paymentMethod: 'card-online',
        },
    ],
};
