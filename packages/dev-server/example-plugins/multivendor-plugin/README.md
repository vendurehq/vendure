# Example multi-vendor marketplace plugin

This is an example plugin which demonstrates how to build a multi-vendor marketplace with Vendure, on Sellers and their
Listings.

The parts of the plugin are documented with explanations, and the overall guide can be found in the [Multi-vendor marketplace](https://docs.vendure.io/guides/how-to/multi-vendor-marketplaces/) section of the Vendure docs.

## Setup

Add this plugin to your VendureConfig:

```ts
import { MultivendorPlugin } from './plugins/multivendor-plugin/multivendor.plugin';

plugins: [
    MultivendorPlugin.init({
        platformFeePercent: 10,
        platformFeeSKU: 'FEE',
    }),
    // ...
];
```

## Create a Seller

Now you can create new sellers with the following mutation in the Shop API. The Store of the
request is the marketplace, in which the Seller sells:

```graphql
mutation RegisterSeller {
    registerNewSeller(
        input: {
            shopName: "Bob's Parts"
            seller: {
                firstName: "Bob"
                lastName: "Dobalina"
                emailAddress: "bob@bobs-parts.com"
                password: "test"
            }
            productVariantIds: ["1", "2"]
        }
    ) {
        id
        name
    }
}
```

This mutation will:

- Create a new Seller representing the shop "Bob's Parts"
- Create a StockLocation owned by Bob's Seller, from which his lines are allocated
- Create a base price list owned by Bob's Seller, which prices his offers
- Create a ShippingMethod owned by Bob's Seller, which ships only his lines
- Create Bob's offers on the given variants: a `PENDING` Listing of each in the marketplace
  Store, which a Store admin then approves (see "Listings" below)
- Create a Role & Administrator for Bob to access his shop admin account. The Role is granted
  on Bob's Seller, so Bob works on the rows of his Seller, such as its seller Orders, in every
  Store he sells in.

The returned Seller id is what the storefront passes to `addItemToOrder` to buy Bob's offer.

Repeat this process for more Sellers.

## Listings

A Seller sells a variant in a Store through a Listing, which goes on sale once the Store
approves it. `registerNewSeller` creates the Listings `PENDING`, and an admin of the Store
approves each with the `setListingStatus` mutation of the Admin API (it needs the `ApproveListing`
permission). `registerNewSeller` is a public mutation, so a real marketplace must never let it
approve offers. A Seller can offer more variants later:

```graphql
mutation {
    createListing(input: { productVariantId: "42", storeId: "1", sellerId: "2" }) {
        id
    }
}
mutation {
    setListingStatus(id: "1", status: APPROVED) {
        id
    }
}
```

The Seller's offer is priced from the Seller's own price lists. When a Store approves a Listing,
the plugin copies the shop's price of the variant into the Seller's base list, unless the Seller
already priced it there. The Seller can change its prices with `savePriceListEntryChanges`, and its
stock is held at its own StockLocation.

## Storefront

To create a multivendor Order, use the marketplace Store in the storefront and add variants to an
Order from various Sellers, passing the Seller of each. The `defaultOffer` of a ProductVariant
gives the Seller of the buy box; without a `sellerId` the line is the shop's own offer:

```graphql
mutation {
    addItemToOrder(productVariantId: "42", quantity: 1, sellerId: "2") {
        ... on Order {
            id
        }
    }
}
```

### Shipping

When it comes to setting the shipping method, the `eligibleShippingMethods` query returns the
shipping methods of the Sellers from which the OrderLines come, read from `OrderLine.sellerId`. So
assuming the Order contains items from 3 different Sellers, there should be at least 3 eligible
ShippingMethods (plus the Store's own ones, if the Order has lines of the shop's own offer).

Core's default ShippingLineAssignmentStrategy gives each selected method the lines it ships.

You should now select the IDs of all the Seller-specific ShippingMethods:

```graphql
mutation {
    setOrderShippingMethod(shippingMethods: [{ shippingMethodId: "3" }, { shippingMethodId: "4" }]) {
        ... on Order {
            id
        }
    }
}
```

### Payment

This plugin automatically creates a "connected payment method" when the server starts, if there is
only one Store (with several Stores, create it in each Store), which is a simple simulation
of something like Stripe Connect.

```graphql
mutation {
    addPaymentToOrder(input: { method: "connected-payment-method", metadata: {} }) {
        ... on Order {
            id
        }
        ... on ErrorResult {
            errorCode
            message
        }
        ... on PaymentFailedError {
            paymentErrorMessage
        }
    }
}
```

After that, you should be able to see that the Order has been split into an "aggregate" order
and one "seller" order for each Seller from which the customer bought items, all in the
marketplace Store. Core splits the Order by the Seller of each line.
