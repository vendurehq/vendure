# Vendure

Vendure models commerce configuration and operational data shared by its Admin and Shop APIs.

## Language

**Library Asset**:
An Asset discoverable through ordinary Asset queries and available for catalog relationships.

**System Asset**:
An Asset used by an internal feature and omitted from ordinary Asset queries. A System Asset is managed through the operation which owns it. This classification does not control access to the underlying storage URL.

**Shipping Option**:
One priced choice offered by a ShippingMethod, such as a carrier service. A ShippingCalculator that returns a single result offers one Shipping Option, whose code is null unless the calculator gives it one. The chosen Shipping Option is identified by its code, which is stored on the ShippingLine.

**Store**:
A brand's or tenant's order book, team and merchandising. A Store sells into one or more Markets, through one or more Sales Channels, and its Customers come from one Customer Pool. Orders, administrators, payment methods and shipping methods belong to a Store; products and collections are global or owned by a Store.
_Avoid_: using "channel" for a Store. In v4 "channel" means a v3 Channel (upgrade code only) or a Sales Channel.

**Market**:
A region which a Store sells into, with exactly one currency. It holds the languages, tax settings and default tax and shipping zones of that region. Selling into one region in two currencies takes two Markets. A Market holds the commercial terms of a sale (currency, tax, price basis, countries, languages). It can also narrow what the Store offers (products, stock locations, payment methods), in the same shape as a Sales Channel: an empty list inherits the Store's. Today a Market has an exclusion list and a Sales Channel an assortment mode and list; both will share one model.
_Avoid_: "Market" for a language or a country alone, and "region" for the unit of sale (a region in two currencies is two Markets).

**Sales Channel**:
Where a sale happens, such as a web storefront, an app or a point of sale. It belongs to one Store, carries the public token that storefront requests send, has a default Market, and can offer only part of the Store's catalog (its assortment). It is the surface of a sale, where a Market is its commercial terms. A Sales Channel never owns data. Always written "Sales Channel" or `salesChannel`.
_Avoid_: "channel" alone.

**Seller**:
The person or organization that sells goods in a Store. A Seller offers a Product Variant through a Listing, which the Store approves, and can own entities and price lists. A default installation has one default Seller.

**Customer Pool**:
The set of Customer accounts which one or more Stores share. Every Store references exactly one pool. A pool can change only while its Store has no Customers or Orders.

**Owner**:
Who may edit an entity's base data: global (a global administrator), one Store, or one Seller. An entity has an owner through the owner columns, `ownerStoreId` and `ownerSellerId`, never both a Store and a Seller. In code an owner is an `EntityOwner`: `{ kind: 'global' }`, `{ kind: 'store', storeId }` or `{ kind: 'seller', sellerId }`. The Admin API returns it as an `Owner`, whose kind is the `OwnerKind` enum, the one enum for "global, a Store or a Seller".
_Avoid_: using "owner" for the Customer or User who placed an Order.

**Scope**:
The reach of a Role Assignment, of a permission check or of a request: global, one Store, or one Seller, written as an `EntityOwner` like an Owner. A global Role Assignment covers every Store and Seller; a Store or Seller assignment covers only its own. A permission check takes `(ctx, permissions, target)`, and without a target checks the scope of the request: its Seller in a Seller context, global in a global context, and otherwise its Store. A permission definition lists the scopes at which it can be granted as owner kinds (`'global'`, `'store'`, `'seller'`); the Admin API returns them as `OwnerKind` values. A Dashboard page can also work in a local scope of its own, the Store, Seller and Market that its requests send.
_Avoid_: "scope" for a Settings Store key's isolation (call that its scope key), and for `CustomFieldScope` (call that where a custom field's value lives: per entity or per Store).

**Read Scope**:
What a read in a request sees. A global context on the Admin API reads every Store, owner and pool. A Seller context reads only its Seller's rows. Any other context reads the global entities and those of its Store, and its Store's pool. The owners and the Store come from `getReadScope(ctx)`, which both the SQL filters and the in-memory checks use, so a list and a single read agree. The pool comes from `getReadPoolId()`, as it can need a query.

**Listing**:
The offer of a Product Variant in a Store: one row for each variant, Store and Seller. A Listing with no Seller is the shop's own offer. Its status says whether the variant is on sale in the Store. "Listing" is the one word for "a Store sells this". The shop's own offer and a Seller's offer use one set of status words (listed, paused, pending approval); the entity's current words will be renamed to match.
_Avoid_: "listing" for a page of search results or a list of items; say "list".

**Price List**:
A list of prices for Product Variants in one currency, owned globally, by a Store or by a Seller. Each Store has a base list for each currency it sells in. Other lists, such as a sale or a customer group's contract prices, apply on top by priority, validity, status and targets.

**Role Assignment**:
The grant of a Role to a User at a Scope: global, in one Store, or for one Seller. The Role defines the permissions; the Role Assignment supplies the Scope, so one global Role can be granted to many Users, each at their own Scope.

