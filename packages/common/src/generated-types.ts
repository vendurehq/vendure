/* eslint-disable */
export type Maybe<T> = T;
export type InputMaybe<T> = T;
export type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
export type MakeOptional<T, K extends keyof T> = Omit<T, K> & { [SubKey in K]?: Maybe<T[SubKey]> };
export type MakeMaybe<T, K extends keyof T> = Omit<T, K> & { [SubKey in K]: Maybe<T[SubKey]> };
export type MakeEmpty<T extends { [key: string]: unknown }, K extends keyof T> = { [_ in K]?: never };
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string | number; output: string | number; }
  String: { input: string; output: string; }
  Boolean: { input: boolean; output: boolean; }
  Int: { input: number; output: number; }
  Float: { input: number; output: number; }
  DateTime: { input: any; output: any; }
  JSON: { input: any; output: any; }
  Money: { input: number; output: number; }
  Upload: { input: any; output: any; }
};

export type AcceptAdministratorInviteResult = AdministratorInviteTokenExpiredError | AdministratorInviteTokenInvalidError | CurrentUser | NativeAuthStrategyError | PasswordValidationError;

/**
 * The scope of an Admin API request. A Seller context has a Seller, and a Store too when the
 * request names one. A global scope has no Store.
 *
 * Since 4.0.0
 */
export type ActiveScope = {
  __typename?: 'ActiveScope';
  /** True when the request is in no Store and no Seller */
  isGlobal: Scalars['Boolean']['output'];
  /** The Market of the request: the one its Market header names, or the Store's default */
  market?: Maybe<Market>;
  /**
   * The SalesChannel of the request: the Store's default SalesChannel in the Admin API. Needs
   * ReadSettings or ReadSalesChannel in its Store, since a SalesChannel carries its token.
   */
  salesChannel?: Maybe<SalesChannel>;
  seller?: Maybe<Seller>;
  store?: Maybe<Store>;
};

export type AddFulfillmentToOrderResult = CreateFulfillmentError | EmptyOrderLineSelectionError | Fulfillment | FulfillmentStateTransitionError | InsufficientStockOnHandError | InvalidFulfillmentHandlerError | ItemsAlreadyFulfilledError;

export type AddItemInput = {
  productVariantId: Scalars['ID']['input'];
  quantity: Scalars['Int']['input'];
  /** The Seller whose offer to buy, which needs its LISTED Listing of the variant in the Store. Leave it out for the shop's own offer. Since 4.0.0 */
  sellerId?: InputMaybe<Scalars['ID']['input']>;
};

export type AddItemToDraftOrderInput = {
  productVariantId: Scalars['ID']['input'];
  quantity: Scalars['Int']['input'];
  /** The Seller whose offer to buy, which needs its LISTED Listing of the variant in the Store. Leave it out for the shop's own offer. Since 4.0.0 */
  sellerId?: InputMaybe<Scalars['ID']['input']>;
};

export type AddManualPaymentToOrderResult = ManualPaymentStateError | Order;

export type AddNoteToCustomerInput = {
  id: Scalars['ID']['input'];
  isPublic: Scalars['Boolean']['input'];
  note: Scalars['String']['input'];
};

export type AddNoteToOrderInput = {
  id: Scalars['ID']['input'];
  isPublic: Scalars['Boolean']['input'];
  note: Scalars['String']['input'];
};

export type Address = Node & {
  __typename?: 'Address';
  city?: Maybe<Scalars['String']['output']>;
  company?: Maybe<Scalars['String']['output']>;
  country: Country;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  defaultBillingAddress?: Maybe<Scalars['Boolean']['output']>;
  defaultShippingAddress?: Maybe<Scalars['Boolean']['output']>;
  fullName?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  phoneNumber?: Maybe<Scalars['String']['output']>;
  postalCode?: Maybe<Scalars['String']['output']>;
  province?: Maybe<Scalars['String']['output']>;
  streetLine1: Scalars['String']['output'];
  streetLine2?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['DateTime']['output'];
};

export type AdjustDraftOrderLineInput = {
  orderLineId: Scalars['ID']['input'];
  quantity: Scalars['Int']['input'];
};

export type Adjustment = {
  __typename?: 'Adjustment';
  adjustmentSource: Scalars['String']['output'];
  amount: Scalars['Money']['output'];
  data?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  /**
   * Who funds the discount: the Store or Seller which owns its Promotion. Null for an adjustment
   * which is not a Promotion's, and for one recorded before 4.0. Since 4.0.0
   */
  funder?: Maybe<Owner>;
  type: AdjustmentType;
};

export enum AdjustmentType {
  DISTRIBUTED_ORDER_PROMOTION = 'DISTRIBUTED_ORDER_PROMOTION',
  OTHER = 'OTHER',
  PROMOTION = 'PROMOTION'
}

/** An AuthenticationStrategy configured for the Admin API. */
export type AdminAuthenticationStrategy = {
  __typename?: 'AdminAuthenticationStrategy';
  /** Whether the strategy implements `inviteAdministrator`, so that Administrators can be created without a password. */
  canInviteAdministrators: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
};

export type Administrator = Node & {
  __typename?: 'Administrator';
  avatar?: Maybe<Asset>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  emailAddress: Scalars['String']['output'];
  firstName: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  /** The pending invite, or null once the Administrator has accepted it or if they were created with a password. */
  invite?: Maybe<AdministratorInvite>;
  lastName: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
  user: User;
};

export type AdministratorFilterParameter = {
  _and?: InputMaybe<Array<AdministratorFilterParameter>>;
  _or?: InputMaybe<Array<AdministratorFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  emailAddress?: InputMaybe<StringOperators>;
  firstName?: InputMaybe<StringOperators>;
  id?: InputMaybe<IdOperators>;
  lastName?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type AdministratorInvite = {
  __typename?: 'AdministratorInvite';
  /** When the latest invite link stops working, based on the `verificationTokenDuration` auth option. */
  expiresAt: Scalars['DateTime']['output'];
  /** When the latest invite was sent. */
  invitedAt: Scalars['DateTime']['output'];
  /** The Administrator who sent the latest invite, or null if they are deleted or not visible to the active user. */
  invitedBy?: Maybe<Administrator>;
  status: AdministratorInviteStatus;
};

export type AdministratorInviteResult = AdministratorInviteTokenExpiredError | AdministratorInviteTokenInvalidError | InvitedAdministrator;

export enum AdministratorInviteStatus {
  /** The invite link has expired. Resend the invite to send a new one. */
  EXPIRED = 'EXPIRED',
  /** The invite link still works. */
  PENDING = 'PENDING'
}

/**
 * Returned if the token of an Administrator invite is valid, but has expired according to the
 * `verificationTokenDuration` setting in the AuthOptions.
 */
export type AdministratorInviteTokenExpiredError = ErrorResult & {
  __typename?: 'AdministratorInviteTokenExpiredError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/**
 * Returned if the token of an Administrator invite does not match a pending invite. The invite may
 * have been accepted, resent or revoked.
 */
export type AdministratorInviteTokenInvalidError = ErrorResult & {
  __typename?: 'AdministratorInviteTokenInvalidError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type AdministratorList = PaginatedList & {
  __typename?: 'AdministratorList';
  items: Array<Administrator>;
  totalItems: Scalars['Int']['output'];
};

export type AdministratorListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<AdministratorFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<AdministratorSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type AdministratorPaymentInput = {
  metadata?: InputMaybe<Scalars['JSON']['input']>;
  paymentMethod?: InputMaybe<Scalars['String']['input']>;
};

export type AdministratorRefundInput = {
  /**
   * The amount to be refunded to this particular Payment. If no refund of the modification
   * has an amount, the whole difference in the order total is refunded to the first one.
   */
  amount?: InputMaybe<Scalars['Money']['input']>;
  paymentId: Scalars['ID']['input'];
  reason?: InputMaybe<Scalars['String']['input']>;
};

export type AdministratorSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  emailAddress?: InputMaybe<SortOrder>;
  firstName?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  lastName?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type Allocation = Node & StockMovement & {
  __typename?: 'Allocation';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  orderLine: OrderLine;
  productVariant: ProductVariant;
  quantity: Scalars['Int']['output'];
  type: StockMovementType;
  updatedAt: Scalars['DateTime']['output'];
};

/** Returned if an attempting to refund an OrderItem which has already been refunded */
export type AlreadyRefundedError = ErrorResult & {
  __typename?: 'AlreadyRefundedError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  refundId: Scalars['ID']['output'];
};

export type ApiKey = Node & {
  __typename?: 'ApiKey';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  /** Helps you identify unused keys */
  lastUsedAt?: Maybe<Scalars['DateTime']['output']>;
  /**
   * ID by which we can look up the API-Key.
   * Also helps you identify keys without leaking the underlying secret API-Key.
   */
  lookupId: Scalars['String']['output'];
  /** A descriptive name so you can remind yourself where the API-Key gets used */
  name: Scalars['String']['output'];
  /**
   * Usually the user who created the ApiKey but could also be used as the basis for
   * restricting resolvers to `Permission.Owner` queries for customers for example.
   */
  owner: User;
  translations: Array<ApiKeyTranslation>;
  updatedAt: Scalars['DateTime']['output'];
  /** This is the underlying User which determines the kind of permissions for this API-Key. */
  user: User;
};

export type ApiKeyFilterParameter = {
  _and?: InputMaybe<Array<ApiKeyFilterParameter>>;
  _or?: InputMaybe<Array<ApiKeyFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  /** Helps you identify unused keys */
  lastUsedAt?: InputMaybe<DateOperators>;
  /**
   * ID by which we can look up the API-Key.
   * Also helps you identify keys without leaking the underlying secret API-Key.
   */
  lookupId?: InputMaybe<StringOperators>;
  /** A descriptive name so you can remind yourself where the API-Key gets used */
  name?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type ApiKeyList = PaginatedList & {
  __typename?: 'ApiKeyList';
  items: Array<ApiKey>;
  totalItems: Scalars['Int']['output'];
};

export type ApiKeyListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<ApiKeyFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<ApiKeySortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type ApiKeySortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  /** Helps you identify unused keys */
  lastUsedAt?: InputMaybe<SortOrder>;
  /**
   * ID by which we can look up the API-Key.
   * Also helps you identify keys without leaking the underlying secret API-Key.
   */
  lookupId?: InputMaybe<SortOrder>;
  /** A descriptive name so you can remind yourself where the API-Key gets used */
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type ApiKeyTranslation = Node & {
  __typename?: 'ApiKeyTranslation';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  /** A descriptive name so you can remind yourself where the API-Key gets used */
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

/** The PriceList that a price comes from, by its ID and code. The list may have been deleted since. */
export type AppliedPriceList = {
  __typename?: 'AppliedPriceList';
  code: Scalars['String']['output'];
  id: Scalars['ID']['output'];
};

export type ApplyCouponCodeResult = CouponCodeExpiredError | CouponCodeInvalidError | CouponCodeLimitError | Order | OrderModificationError;

export type Asset = Node & {
  __typename?: 'Asset';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  fileSize: Scalars['Int']['output'];
  focalPoint?: Maybe<Coordinate>;
  height: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  mimeType: Scalars['String']['output'];
  name: Scalars['String']['output'];
  /** The owner of the Asset, who may edit it. Since 4.0.0 */
  owner?: Maybe<Owner>;
  preview: Scalars['String']['output'];
  source: Scalars['String']['output'];
  tags: Array<Tag>;
  translations: Array<AssetTranslation>;
  type: AssetType;
  updatedAt: Scalars['DateTime']['output'];
  width: Scalars['Int']['output'];
};

export type AssetFilterParameter = {
  _and?: InputMaybe<Array<AssetFilterParameter>>;
  _or?: InputMaybe<Array<AssetFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  fileSize?: InputMaybe<NumberOperators>;
  height?: InputMaybe<NumberOperators>;
  id?: InputMaybe<IdOperators>;
  languageCode?: InputMaybe<StringOperators>;
  mimeType?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  ownerSellerId?: InputMaybe<IdOperators>;
  ownerStoreId?: InputMaybe<IdOperators>;
  preview?: InputMaybe<StringOperators>;
  source?: InputMaybe<StringOperators>;
  type?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
  width?: InputMaybe<NumberOperators>;
};

export type AssetList = PaginatedList & {
  __typename?: 'AssetList';
  items: Array<Asset>;
  totalItems: Scalars['Int']['output'];
};

export type AssetListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<AssetFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<AssetSortParameter>;
  tags?: InputMaybe<Array<Scalars['String']['input']>>;
  tagsOperator?: InputMaybe<LogicalOperator>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type AssetSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  fileSize?: InputMaybe<SortOrder>;
  height?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  mimeType?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  preview?: InputMaybe<SortOrder>;
  source?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
  width?: InputMaybe<SortOrder>;
};

export type AssetTranslation = {
  __typename?: 'AssetTranslation';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type AssetTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

export enum AssetType {
  BINARY = 'BINARY',
  IMAGE = 'IMAGE',
  VIDEO = 'VIDEO'
}

export type AssignRolesToUserInput = {
  assignments: Array<RoleAssignmentInput>;
  userId: Scalars['ID']['input'];
};

/**
 * Which items of the level above a scope offers: a Store's global Products and Collections
 * (`Store.globalCatalog`), or the Store's catalog for a Market or a SalesChannel (`assortment`).
 *
 * @since 4.0.0
 */
export enum AssortmentMode {
  /** Everything the level above offers, except the items on the scope's list. New items appear at once */
  ALL_EXCEPT = 'ALL_EXCEPT',
  /** Only the items on the scope's list. A new item waits until it is added */
  ONLY = 'ONLY'
}

export type AuthenticationInput = {
  native?: InputMaybe<NativeAuthInput>;
};

export type AuthenticationMethod = Node & {
  __typename?: 'AuthenticationMethod';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  strategy: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type AuthenticationResult = CurrentUser | InvalidCredentialsError;

export type BooleanCustomFieldConfig = CustomField & {
  __typename?: 'BooleanCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

/** Operators for filtering on a list of Boolean fields */
export type BooleanListOperators = {
  inList: Scalars['Boolean']['input'];
};

/** Operators for filtering on a Boolean field */
export type BooleanOperators = {
  eq?: InputMaybe<Scalars['Boolean']['input']>;
  isNull?: InputMaybe<Scalars['Boolean']['input']>;
};

export type BooleanStructFieldConfig = StructField & {
  __typename?: 'BooleanStructFieldConfig';
  description?: Maybe<Array<LocalizedString>>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

/** The unit price of a ProductVariant for the active Customer */
export type BuyerPrice = {
  __typename?: 'BuyerPrice';
  /** The price of a single unit, excluding tax */
  price: Scalars['Money']['output'];
  /** The price of a single unit, including tax */
  priceWithTax: Scalars['Money']['output'];
  /** The id of the ProductVariant that the price is for */
  productVariantId: Scalars['ID']['output'];
};

export type BuyerPricePreview = {
  __typename?: 'BuyerPricePreview';
  currencyCode: CurrencyCode;
  current: BuyerPricePreviewResult;
  destinationCountryCode?: Maybe<Scalars['String']['output']>;
  marketId: Scalars['ID']['output'];
  productVariantId: Scalars['ID']['output'];
  /** Null when the request contains no changes. */
  proposed?: Maybe<BuyerPricePreviewResult>;
  quantity: Scalars['Int']['output'];
  salesChannelId: Scalars['ID']['output'];
  sellerId?: Maybe<Scalars['ID']['output']>;
  storeId: Scalars['ID']['output'];
};

/**
 * One to 100 selections, including repeats, in at most 10 distinct contexts and at most 20
 * distinct quantities. Up to 50 changes apply together. Each entry can change only once.
 * All selections and changes must be accessible to the administrator. The preview ignores the
 * `expected` entry of each change.
 */
export type BuyerPricePreviewInput = {
  newMarketPrices?: InputMaybe<Array<BuyerPricePreviewMarketPriceInput>>;
  removals?: InputMaybe<Array<PriceListEntryRemovalChangeInput>>;
  selections: Array<BuyerPricePreviewSelectionInput>;
  upserts?: InputMaybe<Array<PriceListEntryUpsertChangeInput>>;
};

/**
 * A fixed price at quantity one on a new enabled, public Store list for just this Market and
 * its currency. The list has priority 1 and no validity dates. No list is created.
 */
export type BuyerPricePreviewMarketPriceInput = {
  marketId: Scalars['ID']['input'];
  price: Scalars['Money']['input'];
  pricesIncludeTax: Scalars['Boolean']['input'];
  productVariantId: Scalars['ID']['input'];
  storeId: Scalars['ID']['input'];
};

export type BuyerPricePreviewResult = {
  __typename?: 'BuyerPricePreviewResult';
  /** The resolved unit amount before the configured tax calculation. */
  amount?: Maybe<Scalars['Money']['output']>;
  applicableTaxRate?: Maybe<Scalars['Float']['output']>;
  estimatedPriceWithTax?: Maybe<Scalars['Money']['output']>;
  includedTaxRate?: Maybe<Scalars['Float']['output']>;
  /** The winning entry's tier, or null for a list-wide adjustment or unknown source. */
  minQuantity?: Maybe<Scalars['Int']['output']>;
  /** Net buyer unit price, when known. */
  price?: Maybe<Scalars['Money']['output']>;
  priceListId?: Maybe<Scalars['ID']['output']>;
  /** Whether the resolved amount includes tax, taking the Market default into account. */
  pricesIncludeTax?: Maybe<Scalars['Boolean']['output']>;
  /** Why the buyer cannot buy the ProductVariant. Null when the status is PRICED or UNKNOWN. */
  reason?: Maybe<NotPurchasableCause>;
  source: BuyerPricePreviewSource;
  status: BuyerPricePreviewStatus;
  /** The country used to look up the applicable tax rate, if any. */
  taxCountryCode?: Maybe<Scalars['String']['output']>;
  taxStatus: BuyerPricePreviewTaxStatus;
  taxZoneId?: Maybe<Scalars['ID']['output']>;
};

export type BuyerPricePreviewSelectionInput = {
  /**
   * Omit for a buyer without a Customer. Provide companyId only when a configured company
   * buyer target can independently list that Customer's memberships in a sessionless Shop
   * context without the claimed Company. An unverified Company rejects the whole request.
   */
  buyer?: InputMaybe<PurchasableBuyerInput>;
  /** Shipping country for tax estimation. Omit to use the Market defaults. */
  destinationCountryCode?: InputMaybe<Scalars['String']['input']>;
  marketId: Scalars['ID']['input'];
  productVariantId: Scalars['ID']['input'];
  quantity?: Scalars['Int']['input'];
  salesChannelId: Scalars['ID']['input'];
  /** Omit for the shop's own offer. */
  sellerId?: InputMaybe<Scalars['ID']['input']>;
  storeId: Scalars['ID']['input'];
};

export enum BuyerPricePreviewSource {
  NEW_MARKET_PRICE = 'NEW_MARKET_PRICE',
  PRICE_LIST_ADJUSTMENT = 'PRICE_LIST_ADJUSTMENT',
  PRICE_LIST_ENTRY = 'PRICE_LIST_ENTRY',
  UNKNOWN = 'UNKNOWN'
}

export enum BuyerPricePreviewStatus {
  /** The ProductVariant has no price in the currency: reason is PRICE_MISSING. */
  MISSING = 'MISSING',
  /** The buyer can buy the ProductVariant at the price. */
  PRICED = 'PRICED',
  /** The buyer cannot buy the ProductVariant: reason says why. */
  UNAVAILABLE = 'UNAVAILABLE',
  /** The configured calculation could not be simulated reliably. */
  UNKNOWN = 'UNKNOWN'
}

export enum BuyerPricePreviewTaxStatus {
  /** estimatedPriceWithTax applies the tax rate of taxCountryCode. The tax of an Order can differ. */
  ESTIMATE = 'ESTIMATE',
  /** The tax could not be worked out, so the result has no price with tax. */
  UNKNOWN = 'UNKNOWN'
}

/** Returned if an attempting to cancel lines from an Order which is still active */
export type CancelActiveOrderError = ErrorResult & {
  __typename?: 'CancelActiveOrderError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  orderState: Scalars['String']['output'];
};

export type CancelOrderInput = {
  /** Specify whether the shipping charges should also be cancelled. Defaults to false */
  cancelShipping?: InputMaybe<Scalars['Boolean']['input']>;
  /** Optionally specify which OrderLines to cancel. If not provided, all OrderLines will be cancelled */
  lines?: InputMaybe<Array<OrderLineInput>>;
  /** The id of the order to be cancelled */
  orderId: Scalars['ID']['input'];
  reason?: InputMaybe<Scalars['String']['input']>;
};

export type CancelOrderResult = CancelActiveOrderError | CancellationWouldIncreaseTotalError | EmptyOrderLineSelectionError | MultipleOrderError | Order | OrderStateTransitionError | QuantityTooGreatError;

/** Returned if the Payment cancellation fails */
export type CancelPaymentError = ErrorResult & {
  __typename?: 'CancelPaymentError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  paymentErrorMessage: Scalars['String']['output'];
};

export type CancelPaymentResult = CancelPaymentError | Payment | PaymentStateTransitionError;

export type Cancellation = Node & StockMovement & {
  __typename?: 'Cancellation';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  orderLine: OrderLine;
  productVariant: ProductVariant;
  quantity: Scalars['Int']['output'];
  type: StockMovementType;
  updatedAt: Scalars['DateTime']['output'];
};

/**
 * Returned if a cancellation would raise the Order's totalWithTax or the value of one of its
 * OrderLines, for example when an OrderPricingStrategy prices the remaining units at a worse
 * price break. Nothing is cancelled. A cancellation of every unit of the line brings it to 0, so it
 * can't raise its value. When the Order has other lines with units, cancel the whole line, then add
 * the units the customer keeps with an Order modification, which prices them as new. This does not
 * work for the Order's last line with units, because cancelling that line cancels the Order.
 */
export type CancellationWouldIncreaseTotalError = ErrorResult & {
  __typename?: 'CancellationWouldIncreaseTotalError';
  /** The value the cancellation would give it. */
  after: Scalars['Money']['output'];
  /** The value before the cancellation: the OrderLine's proratedLinePriceWithTax or the Order's totalWithTax. */
  before: Scalars['Money']['output'];
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  /** The OrderLine whose value would rise. Null when the Order's totalWithTax would rise. */
  orderLineId?: Maybe<Scalars['ID']['output']>;
};

/**
 * A positive amount on an OrderLine that is not part of its price, such as a
 * deposit or an eco fee. It counts towards the prorated price of the line.
 */
export type Charge = PriceAdjustment & {
  __typename?: 'Charge';
  adjustmentSource: Scalars['String']['output'];
  amount: Scalars['Money']['output'];
  amountWithTax: Scalars['Money']['output'];
  description: Scalars['String']['output'];
  /** The tax of the charge, when it is taxed apart from its line */
  taxLines?: Maybe<Array<TaxLine>>;
};

export type Collection = Node & {
  __typename?: 'Collection';
  assets: Array<Asset>;
  breadcrumbs: Array<CollectionBreadcrumb>;
  children?: Maybe<Array<Collection>>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  featuredAsset?: Maybe<Asset>;
  filters: Array<ConfigurableOperation>;
  id: Scalars['ID']['output'];
  inheritFilters: Scalars['Boolean']['output'];
  isPrivate: Scalars['Boolean']['output'];
  languageCode?: Maybe<LanguageCode>;
  name: Scalars['String']['output'];
  /** The owner of the Collection, who may edit it. Since 4.0.0 */
  owner?: Maybe<Owner>;
  parent?: Maybe<Collection>;
  parentId: Scalars['ID']['output'];
  position: Scalars['Int']['output'];
  productVariantCount: Scalars['Int']['output'];
  productVariants: ProductVariantList;
  slug: Scalars['String']['output'];
  /**
   * How the active Store lists the Collection: set with setCollectionsStoreListing. A `PAUSED`
   * Collection stays in the Store, hidden from the Shop API. Null in a context without a Store.
   * Since 4.0.0
   */
  storeListingStatus?: Maybe<StoreListingStatus>;
  translations: Array<CollectionTranslation>;
  updatedAt: Scalars['DateTime']['output'];
};


export type CollectionProductVariantsArgs = {
  options?: InputMaybe<ProductVariantListOptions>;
};

export type CollectionBreadcrumb = {
  __typename?: 'CollectionBreadcrumb';
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  slug: Scalars['String']['output'];
};

export type CollectionFilterParameter = {
  _and?: InputMaybe<Array<CollectionFilterParameter>>;
  _or?: InputMaybe<Array<CollectionFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  description?: InputMaybe<StringOperators>;
  id?: InputMaybe<IdOperators>;
  inheritFilters?: InputMaybe<BooleanOperators>;
  isPrivate?: InputMaybe<BooleanOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  ownerSellerId?: InputMaybe<IdOperators>;
  ownerStoreId?: InputMaybe<IdOperators>;
  parentId?: InputMaybe<IdOperators>;
  position?: InputMaybe<NumberOperators>;
  productVariantCount?: InputMaybe<NumberOperators>;
  slug?: InputMaybe<StringOperators>;
  /**
   * How the active Store lists the Collection: set with setCollectionsStoreListing. A `PAUSED`
   * Collection stays in the Store, hidden from the Shop API. Null in a context without a Store.
   * Since 4.0.0
   */
  storeListingStatus?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type CollectionList = PaginatedList & {
  __typename?: 'CollectionList';
  items: Array<Collection>;
  totalItems: Scalars['Int']['output'];
};

export type CollectionListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<CollectionFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<CollectionSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
  topLevelOnly?: InputMaybe<Scalars['Boolean']['input']>;
};

/**
 * Which Collections are present in the products returned
 * by the search, and in what quantity.
 */
export type CollectionResult = {
  __typename?: 'CollectionResult';
  collection: Collection;
  count: Scalars['Int']['output'];
};

export type CollectionSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  description?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  inheritFilters?: InputMaybe<SortOrder>;
  isPrivate?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  parentId?: InputMaybe<SortOrder>;
  position?: InputMaybe<SortOrder>;
  productVariantCount?: InputMaybe<SortOrder>;
  slug?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type CollectionTranslation = {
  __typename?: 'CollectionTranslation';
  createdAt: Scalars['DateTime']['output'];
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  slug: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type ConfigArg = {
  __typename?: 'ConfigArg';
  name: Scalars['String']['output'];
  value: Scalars['String']['output'];
};

export type ConfigArgDefinition = {
  __typename?: 'ConfigArgDefinition';
  defaultValue?: Maybe<Scalars['JSON']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  label?: Maybe<Scalars['String']['output']>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  required: Scalars['Boolean']['output'];
  secret?: Maybe<Scalars['Boolean']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type ConfigArgInput = {
  name: Scalars['String']['input'];
  /** A JSON stringified representation of the actual value */
  value: Scalars['String']['input'];
};

export type ConfigurableOperation = {
  __typename?: 'ConfigurableOperation';
  args: Array<ConfigArg>;
  code: Scalars['String']['output'];
};

export type ConfigurableOperationDefinition = {
  __typename?: 'ConfigurableOperationDefinition';
  args: Array<ConfigArgDefinition>;
  code: Scalars['String']['output'];
  description: Scalars['String']['output'];
};

export type ConfigurableOperationInput = {
  arguments: Array<ConfigArgInput>;
  code: Scalars['String']['input'];
};

export type Coordinate = {
  __typename?: 'Coordinate';
  x: Scalars['Float']['output'];
  y: Scalars['Float']['output'];
};

export type CoordinateInput = {
  x: Scalars['Float']['input'];
  y: Scalars['Float']['input'];
};

/**
 * A Country of the world which your shop operates in.
 *
 * The `code` field is typically a 2-character ISO code such as "GB", "US", "DE" etc. This code is used in certain inputs such as
 * `UpdateAddressInput` and `CreateAddressInput` to specify the country.
 */
export type Country = Node & Region & {
  __typename?: 'Country';
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  enabled: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  parent?: Maybe<Region>;
  parentId?: Maybe<Scalars['ID']['output']>;
  translations: Array<RegionTranslation>;
  type: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type CountryFilterParameter = {
  _and?: InputMaybe<Array<CountryFilterParameter>>;
  _or?: InputMaybe<Array<CountryFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  enabled?: InputMaybe<BooleanOperators>;
  id?: InputMaybe<IdOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  parentId?: InputMaybe<IdOperators>;
  type?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type CountryList = PaginatedList & {
  __typename?: 'CountryList';
  items: Array<Country>;
  totalItems: Scalars['Int']['output'];
};

export type CountryListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<CountryFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<CountrySortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type CountrySortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  enabled?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  parentId?: InputMaybe<SortOrder>;
  type?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type CountryTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

/** Returned if the provided coupon code is invalid */
export type CouponCodeExpiredError = ErrorResult & {
  __typename?: 'CouponCodeExpiredError';
  couponCode: Scalars['String']['output'];
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned if the provided coupon code is invalid */
export type CouponCodeInvalidError = ErrorResult & {
  __typename?: 'CouponCodeInvalidError';
  couponCode: Scalars['String']['output'];
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned if the provided coupon code is invalid */
export type CouponCodeLimitError = ErrorResult & {
  __typename?: 'CouponCodeLimitError';
  couponCode: Scalars['String']['output'];
  errorCode: ErrorCode;
  limit: Scalars['Int']['output'];
  message: Scalars['String']['output'];
};

/**
 * Input used to create an Address.
 *
 * The countryCode must correspond to a `code` property of a Country that has been defined in the
 * Vendure server. The `code` property is typically a 2-character ISO code such as "GB", "US", "DE" etc.
 * If an invalid code is passed, the mutation will fail.
 */
export type CreateAddressInput = {
  city?: InputMaybe<Scalars['String']['input']>;
  company?: InputMaybe<Scalars['String']['input']>;
  countryCode: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  defaultBillingAddress?: InputMaybe<Scalars['Boolean']['input']>;
  defaultShippingAddress?: InputMaybe<Scalars['Boolean']['input']>;
  fullName?: InputMaybe<Scalars['String']['input']>;
  phoneNumber?: InputMaybe<Scalars['String']['input']>;
  postalCode?: InputMaybe<Scalars['String']['input']>;
  province?: InputMaybe<Scalars['String']['input']>;
  streetLine1: Scalars['String']['input'];
  streetLine2?: InputMaybe<Scalars['String']['input']>;
};

export type CreateAdministratorInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  emailAddress: Scalars['String']['input'];
  firstName: Scalars['String']['input'];
  lastName: Scalars['String']['input'];
  /** Leave out to invite the Administrator instead of setting their password. */
  password?: InputMaybe<Scalars['String']['input']>;
  /** The RoleAssignments to create for the new Administrator's User. */
  roleAssignments?: InputMaybe<Array<RoleAssignmentInput>>;
};

/**
 * There is no User ID because you can only create API-Keys for yourself,
 * which gets determined by the User who does the request.
 */
export type CreateApiKeyInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  /**
   * Which roles to attach to this ApiKey, each at a scope: global, in a Store or for a Seller. The
   * key belongs to no Store, so its scope comes only from these assignments. It cannot hold
   * SuperAdmin.
   * You may only grant roles which you, yourself have at those scopes.
   */
  roleAssignments?: InputMaybe<Array<RoleAssignmentInput>>;
  translations: Array<CreateApiKeyTranslationInput>;
};

export type CreateApiKeyResult = {
  __typename?: 'CreateApiKeyResult';
  /** The generated API-Key. API-Keys cannot be viewed again after creation! */
  apiKey: Scalars['String']['output'];
  /** ID of the created ApiKey-Entity */
  entityId: Scalars['ID']['output'];
};

export type CreateApiKeyTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  languageCode: LanguageCode;
  /** A descriptive name so you can remind yourself where the API-Key gets used */
  name: Scalars['String']['input'];
};

export type CreateAssetInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  file: Scalars['Upload']['input'];
  tags?: InputMaybe<Array<Scalars['String']['input']>>;
  translations?: InputMaybe<Array<AssetTranslationInput>>;
};

export type CreateAssetResult = Asset | MimeTypeError;

export type CreateCollectionInput = {
  assetIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  featuredAssetId?: InputMaybe<Scalars['ID']['input']>;
  filters: Array<ConfigurableOperationInput>;
  inheritFilters?: InputMaybe<Scalars['Boolean']['input']>;
  isPrivate?: InputMaybe<Scalars['Boolean']['input']>;
  parentId?: InputMaybe<Scalars['ID']['input']>;
  translations: Array<CreateCollectionTranslationInput>;
};

export type CreateCollectionTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description: Scalars['String']['input'];
  languageCode: LanguageCode;
  name: Scalars['String']['input'];
  slug: Scalars['String']['input'];
};

export type CreateCountryInput = {
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled: Scalars['Boolean']['input'];
  translations: Array<CountryTranslationInput>;
};

export type CreateCustomerGroupInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  customerIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  name: Scalars['String']['input'];
  /** The CustomerPool of the group. Defaults to the pool of the active Store. Only a global context may name another pool. Since 4.0.0 */
  poolId?: InputMaybe<Scalars['ID']['input']>;
};

export type CreateCustomerImpersonationCodeResult = CustomerHasNoUserError | CustomerImpersonationCode;

export type CreateCustomerInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  emailAddress: Scalars['String']['input'];
  firstName: Scalars['String']['input'];
  lastName: Scalars['String']['input'];
  phoneNumber?: InputMaybe<Scalars['String']['input']>;
  title?: InputMaybe<Scalars['String']['input']>;
};

export type CreateCustomerPoolInput = {
  code: Scalars['String']['input'];
};

export type CreateCustomerResult = Customer | EmailAddressConflictError | PasswordValidationError;

export type CreateFacetInput = {
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  isPrivate: Scalars['Boolean']['input'];
  translations: Array<FacetTranslationInput>;
  values?: InputMaybe<Array<CreateFacetValueWithFacetInput>>;
};

export type CreateFacetValueInput = {
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  facetId: Scalars['ID']['input'];
  translations: Array<FacetValueTranslationInput>;
};

export type CreateFacetValueWithFacetInput = {
  code: Scalars['String']['input'];
  translations: Array<FacetValueTranslationInput>;
};

/** Returned if an error is thrown in a FulfillmentHandler's createFulfillment method */
export type CreateFulfillmentError = ErrorResult & {
  __typename?: 'CreateFulfillmentError';
  errorCode: ErrorCode;
  fulfillmentHandlerError: Scalars['String']['output'];
  message: Scalars['String']['output'];
};

export type CreateGroupOptionInput = {
  code: Scalars['String']['input'];
  translations: Array<ProductOptionGroupTranslationInput>;
};

export type CreateListingInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  productVariantId: Scalars['ID']['input'];
  sellerId: Scalars['ID']['input'];
  /** The Store of the Listing. Defaults to the context's Store, or to the only Store */
  storeId?: InputMaybe<Scalars['ID']['input']>;
};

export type CreateMarketInput = {
  availableLanguageCodes?: InputMaybe<Array<LanguageCode>>;
  code: Scalars['String']['input'];
  countryIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  currencyCode: CurrencyCode;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  defaultLanguageCode: LanguageCode;
  defaultShippingZoneId?: InputMaybe<Scalars['ID']['input']>;
  defaultTaxZoneId?: InputMaybe<Scalars['ID']['input']>;
  pricesIncludeTax: Scalars['Boolean']['input'];
  stockLocationIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  /** The Store of the Market, in a global context. Defaults to the context's Store */
  storeId?: InputMaybe<Scalars['ID']['input']>;
  taxCountryCode?: InputMaybe<Scalars['String']['input']>;
};

export type CreatePaymentMethodInput = {
  checker?: InputMaybe<ConfigurableOperationInput>;
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled: Scalars['Boolean']['input'];
  handler: ConfigurableOperationInput;
  /** The Markets of the active Store to restrict the method to. Empty means all of them. Since 4.0.0 */
  marketIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  /** The SalesChannels of the active Store to restrict the method to. Empty means all of them. Since 4.0.0 */
  salesChannelIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  translations: Array<PaymentMethodTranslationInput>;
};

/**
 * An entry of a PriceList, which a PriceListEntryUpsertChangeInput writes.
 *
 * Since 4.0.0
 */
export type CreatePriceListEntryInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  /** Defaults to 1 */
  minQuantity?: InputMaybe<Scalars['Int']['input']>;
  /** Required for a PERCENTAGE_DISCOUNT entry */
  percentage?: InputMaybe<Scalars['Float']['input']>;
  /** Required for a FIXED_PRICE entry */
  price?: InputMaybe<Scalars['Money']['input']>;
  productVariantId: Scalars['ID']['input'];
  type: PriceListEntryType;
};

export type CreatePriceListInput = {
  code: Scalars['String']['input'];
  currencyCode: CurrencyCode;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  /**
   * Makes the list its Seller's base list in its currency, which prices the Seller's offers in every
   * Store the Seller sells in. Only a list owned by a Seller may set it, once per currency: a Store's
   * base lists are created with the Store, and global lists have none. Defaults to false.
   * Since 4.0.0
   */
  isBase?: InputMaybe<Scalars['Boolean']['input']>;
  marketIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  name: Scalars['String']['input'];
  /** The owner of the list. Defaults to the context: global in a global context, and the active Store otherwise. */
  owner?: InputMaybe<OwnerInput>;
  percentageAdjustment?: InputMaybe<Scalars['Float']['input']>;
  pricesIncludeTax?: InputMaybe<Scalars['Boolean']['input']>;
  priority?: InputMaybe<Scalars['Int']['input']>;
  /** Defaults to the public target */
  targets?: InputMaybe<Array<PriceListTargetInput>>;
  validFrom?: InputMaybe<Scalars['DateTime']['input']>;
  validUntil?: InputMaybe<Scalars['DateTime']['input']>;
};

export type CreateProductInput = {
  assetIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  facetValueIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  featuredAssetId?: InputMaybe<Scalars['ID']['input']>;
  /** The owner of the Product. Defaults to the context: global in a global context, and the active Store otherwise. Since 4.0.0 */
  owner?: InputMaybe<OwnerInput>;
  translations: Array<ProductTranslationInput>;
};

export type CreateProductOptionGroupInput = {
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  options?: InputMaybe<Array<CreateGroupOptionInput>>;
  /** The owner of the ProductOptionGroup. Defaults to the context: global in a global context, and the active Store otherwise. Since 4.0.0 */
  owner?: InputMaybe<OwnerInput>;
  translations: Array<ProductOptionGroupTranslationInput>;
};

export type CreateProductOptionInput = {
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  productOptionGroupId: Scalars['ID']['input'];
  translations: Array<ProductOptionGroupTranslationInput>;
};

export type CreateProductVariantInput = {
  assetIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  /**
   * By default, listing the new variant in the Stores of its Product also copies prices to
   * their base lists. Set this to `false` to write only the supplied `price` or `prices` and
   * keep the same Store listings. Omitting it or passing `null` keeps the default behaviour.
   */
  copyPricesToListedStores?: InputMaybe<Scalars['Boolean']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  facetValueIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  featuredAssetId?: InputMaybe<Scalars['ID']['input']>;
  optionIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  outOfStockThreshold?: InputMaybe<Scalars['Int']['input']>;
  /**
   * The price in the active Market's currency. In a global context without a Store, it is in the
   * currency of the default Market of the Store which owns the Product, and it is refused for a
   * global Product: pass it in `prices` with its currency.
   */
  price?: InputMaybe<Scalars['Money']['input']>;
  prices?: InputMaybe<Array<InputMaybe<CreateProductVariantPriceInput>>>;
  productId: Scalars['ID']['input'];
  sku: Scalars['String']['input'];
  stockLevels?: InputMaybe<Array<StockLevelInput>>;
  /**
   * The stock on hand in the default StockLocation of the active Store. In a global context without
   * a Store, that of the Store which owns the Product; for a global Product only 0 is accepted:
   * pass `stockLevels`.
   */
  stockOnHand?: InputMaybe<Scalars['Int']['input']>;
  taxCategoryId?: InputMaybe<Scalars['ID']['input']>;
  trackInventory?: InputMaybe<GlobalFlag>;
  translations: Array<ProductVariantTranslationInput>;
  useStoreOutOfStockThreshold?: InputMaybe<Scalars['Boolean']['input']>;
};

export type CreateProductVariantOptionInput = {
  code: Scalars['String']['input'];
  optionGroupId: Scalars['ID']['input'];
  translations: Array<ProductOptionTranslationInput>;
};

export type CreateProductVariantPriceInput = {
  currencyCode: CurrencyCode;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  price: Scalars['Money']['input'];
};

export type CreatePromotionInput = {
  actions: Array<ConfigurableOperationInput>;
  conditions: Array<ConfigurableOperationInput>;
  couponCode?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled: Scalars['Boolean']['input'];
  endsAt?: InputMaybe<Scalars['DateTime']['input']>;
  /** The Store or Seller which owns it. Defaults to the active Store. Since 4.0.0 */
  owner?: InputMaybe<OwnerInput>;
  perCustomerUsageLimit?: InputMaybe<Scalars['Int']['input']>;
  startsAt?: InputMaybe<Scalars['DateTime']['input']>;
  translations: Array<PromotionTranslationInput>;
  usageLimit?: InputMaybe<Scalars['Int']['input']>;
};

export type CreatePromotionResult = DuplicateCouponCodeError | MissingConditionsError | Promotion;

export type CreateProvinceInput = {
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled: Scalars['Boolean']['input'];
  translations: Array<ProvinceTranslationInput>;
};

export type CreateRoleInput = {
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description: Scalars['String']['input'];
  permissions: Array<Permission>;
};

export type CreateSalesChannelInput = {
  /** Markets of the Store. Empty or not given means every Market of the Store */
  allowedMarketIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  /** Defaults to ALL_EXCEPT */
  assortment?: InputMaybe<AssortmentMode>;
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  /**
   * One of the allowed Markets. Defaults to the Store's default Market if it is allowed, and
   * otherwise to the first allowed Market
   */
  defaultMarketId?: InputMaybe<Scalars['ID']['input']>;
  /** Stock locations of the Store. Empty or not given means all of the Store's */
  stockLocationIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  /** The Store of the SalesChannel, in a global context. Defaults to the context's Store */
  storeId?: InputMaybe<Scalars['ID']['input']>;
  /** A random token is generated when none is given */
  token?: InputMaybe<Scalars['String']['input']>;
};

export type CreateSellerInput = {
  /** Since 4.0.0 */
  countryCode?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  name: Scalars['String']['input'];
  /** Since 4.0.0 */
  taxOrigins?: InputMaybe<Array<SellerTaxOriginInput>>;
  translations?: InputMaybe<Array<SellerTranslationInput>>;
};

export type CreateShippingMethodInput = {
  /** Whether a Store-owned method also ships the lines of Sellers; rejected for a Seller-owned method. Since 4.0.0 */
  availableToSellers?: InputMaybe<Scalars['Boolean']['input']>;
  calculator: ConfigurableOperationInput;
  checker: ConfigurableOperationInput;
  code: Scalars['String']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  fulfillmentHandler: Scalars['String']['input'];
  /** The Store or Seller which owns it. Defaults to the active Store. Since 4.0.0 */
  owner?: InputMaybe<OwnerInput>;
  translations: Array<ShippingMethodTranslationInput>;
};

export type CreateStockLocationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  name: Scalars['String']['input'];
  /**
   * The owner of the location: a Store or a Seller. Defaults to the context's Store. A location is
   * assigned to its owner Store; a Seller's location is assigned to no Store and serves only the
   * Seller's offers. A Seller owner needs a global context. Since 4.0.0
   */
  owner?: InputMaybe<OwnerInput>;
};

export type CreateStoreInput = {
  /** The languages of the Store's default Market. Defaults to the default language */
  availableLanguageCodes?: InputMaybe<Array<LanguageCode>>;
  /** Also the code of the Store's default Market and SalesChannel */
  code: Scalars['String']['input'];
  /** The currency of the Store's default Market */
  currencyCode: CurrencyCode;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  defaultLanguageCode: LanguageCode;
  defaultShippingZoneId: Scalars['ID']['input'];
  defaultTaxZoneId: Scalars['ID']['input'];
  /** Defaults to ONLY */
  globalCatalog?: InputMaybe<AssortmentMode>;
  /** Defaults to 0 */
  outOfStockThreshold?: InputMaybe<Scalars['Int']['input']>;
  /** Defaults to the default CustomerPool */
  poolId?: InputMaybe<Scalars['ID']['input']>;
  pricesIncludeTax: Scalars['Boolean']['input'];
  /** The code of the country whose tax rate the default Market's tax-inclusive prices include */
  taxCountryCode?: InputMaybe<Scalars['String']['input']>;
  /** The token of the Store's default SalesChannel */
  token: Scalars['String']['input'];
  /** Defaults to true */
  trackInventory?: InputMaybe<Scalars['Boolean']['input']>;
};

export type CreateTagInput = {
  value: Scalars['String']['input'];
};

export type CreateTaxCategoryInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  isDefault?: InputMaybe<Scalars['Boolean']['input']>;
  name: Scalars['String']['input'];
};

export type CreateTaxRateInput = {
  categoryId: Scalars['ID']['input'];
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  customerGroupId?: InputMaybe<Scalars['ID']['input']>;
  enabled: Scalars['Boolean']['input'];
  name: Scalars['String']['input'];
  /** The owner of the TaxRate. Defaults to the context: global in a global context, and the active Store otherwise. Since 4.0.0 */
  owner?: InputMaybe<OwnerInput>;
  /** The Country the rate applies to. Exactly one of zoneId and regionId must be set. */
  regionId?: InputMaybe<Scalars['ID']['input']>;
  value: Scalars['Float']['input'];
  /** The Zone the rate applies to. Exactly one of zoneId and regionId must be set. */
  zoneId?: InputMaybe<Scalars['ID']['input']>;
};

export type CreateZoneInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  memberIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  name: Scalars['String']['input'];
  /** The owner of the Zone. Defaults to the context: global in a global context, and the active Store otherwise. Since 4.0.0 */
  owner?: InputMaybe<OwnerInput>;
};

/**
 * @description
 * ISO 4217 currency code
 *
 * @docsCategory common
 */
export enum CurrencyCode {
  /** United Arab Emirates dirham */
  AED = 'AED',
  /** Afghan afghani */
  AFN = 'AFN',
  /** Albanian lek */
  ALL = 'ALL',
  /** Armenian dram */
  AMD = 'AMD',
  /** Netherlands Antillean guilder */
  ANG = 'ANG',
  /** Angolan kwanza */
  AOA = 'AOA',
  /** Argentine peso */
  ARS = 'ARS',
  /** Australian dollar */
  AUD = 'AUD',
  /** Aruban florin */
  AWG = 'AWG',
  /** Azerbaijani manat */
  AZN = 'AZN',
  /** Bosnia and Herzegovina convertible mark */
  BAM = 'BAM',
  /** Barbados dollar */
  BBD = 'BBD',
  /** Bangladeshi taka */
  BDT = 'BDT',
  /** Bulgarian lev */
  BGN = 'BGN',
  /** Bahraini dinar */
  BHD = 'BHD',
  /** Burundian franc */
  BIF = 'BIF',
  /** Bermudian dollar */
  BMD = 'BMD',
  /** Brunei dollar */
  BND = 'BND',
  /** Boliviano */
  BOB = 'BOB',
  /** Brazilian real */
  BRL = 'BRL',
  /** Bahamian dollar */
  BSD = 'BSD',
  /** Bhutanese ngultrum */
  BTN = 'BTN',
  /** Botswana pula */
  BWP = 'BWP',
  /** Belarusian ruble */
  BYN = 'BYN',
  /** Belize dollar */
  BZD = 'BZD',
  /** Canadian dollar */
  CAD = 'CAD',
  /** Congolese franc */
  CDF = 'CDF',
  /** Swiss franc */
  CHF = 'CHF',
  /** Chilean peso */
  CLP = 'CLP',
  /** Renminbi (Chinese) yuan */
  CNY = 'CNY',
  /** Colombian peso */
  COP = 'COP',
  /** Costa Rican colon */
  CRC = 'CRC',
  /** Cuban convertible peso */
  CUC = 'CUC',
  /** Cuban peso */
  CUP = 'CUP',
  /** Cape Verde escudo */
  CVE = 'CVE',
  /** Czech koruna */
  CZK = 'CZK',
  /** Djiboutian franc */
  DJF = 'DJF',
  /** Danish krone */
  DKK = 'DKK',
  /** Dominican peso */
  DOP = 'DOP',
  /** Algerian dinar */
  DZD = 'DZD',
  /** Egyptian pound */
  EGP = 'EGP',
  /** Eritrean nakfa */
  ERN = 'ERN',
  /** Ethiopian birr */
  ETB = 'ETB',
  /** Euro */
  EUR = 'EUR',
  /** Fiji dollar */
  FJD = 'FJD',
  /** Falkland Islands pound */
  FKP = 'FKP',
  /** Pound sterling */
  GBP = 'GBP',
  /** Georgian lari */
  GEL = 'GEL',
  /** Ghanaian cedi */
  GHS = 'GHS',
  /** Gibraltar pound */
  GIP = 'GIP',
  /** Gambian dalasi */
  GMD = 'GMD',
  /** Guinean franc */
  GNF = 'GNF',
  /** Guatemalan quetzal */
  GTQ = 'GTQ',
  /** Guyanese dollar */
  GYD = 'GYD',
  /** Hong Kong dollar */
  HKD = 'HKD',
  /** Honduran lempira */
  HNL = 'HNL',
  /** Croatian kuna */
  HRK = 'HRK',
  /** Haitian gourde */
  HTG = 'HTG',
  /** Hungarian forint */
  HUF = 'HUF',
  /** Indonesian rupiah */
  IDR = 'IDR',
  /** Israeli new shekel */
  ILS = 'ILS',
  /** Indian rupee */
  INR = 'INR',
  /** Iraqi dinar */
  IQD = 'IQD',
  /** Iranian rial */
  IRR = 'IRR',
  /** Icelandic króna */
  ISK = 'ISK',
  /** Jamaican dollar */
  JMD = 'JMD',
  /** Jordanian dinar */
  JOD = 'JOD',
  /** Japanese yen */
  JPY = 'JPY',
  /** Kenyan shilling */
  KES = 'KES',
  /** Kyrgyzstani som */
  KGS = 'KGS',
  /** Cambodian riel */
  KHR = 'KHR',
  /** Comoro franc */
  KMF = 'KMF',
  /** North Korean won */
  KPW = 'KPW',
  /** South Korean won */
  KRW = 'KRW',
  /** Kuwaiti dinar */
  KWD = 'KWD',
  /** Cayman Islands dollar */
  KYD = 'KYD',
  /** Kazakhstani tenge */
  KZT = 'KZT',
  /** Lao kip */
  LAK = 'LAK',
  /** Lebanese pound */
  LBP = 'LBP',
  /** Sri Lankan rupee */
  LKR = 'LKR',
  /** Liberian dollar */
  LRD = 'LRD',
  /** Lesotho loti */
  LSL = 'LSL',
  /** Libyan dinar */
  LYD = 'LYD',
  /** Moroccan dirham */
  MAD = 'MAD',
  /** Moldovan leu */
  MDL = 'MDL',
  /** Malagasy ariary */
  MGA = 'MGA',
  /** Macedonian denar */
  MKD = 'MKD',
  /** Myanmar kyat */
  MMK = 'MMK',
  /** Mongolian tögrög */
  MNT = 'MNT',
  /** Macanese pataca */
  MOP = 'MOP',
  /** Mauritanian ouguiya */
  MRU = 'MRU',
  /** Mauritian rupee */
  MUR = 'MUR',
  /** Maldivian rufiyaa */
  MVR = 'MVR',
  /** Malawian kwacha */
  MWK = 'MWK',
  /** Mexican peso */
  MXN = 'MXN',
  /** Malaysian ringgit */
  MYR = 'MYR',
  /** Mozambican metical */
  MZN = 'MZN',
  /** Namibian dollar */
  NAD = 'NAD',
  /** Nigerian naira */
  NGN = 'NGN',
  /** Nicaraguan córdoba */
  NIO = 'NIO',
  /** Norwegian krone */
  NOK = 'NOK',
  /** Nepalese rupee */
  NPR = 'NPR',
  /** New Zealand dollar */
  NZD = 'NZD',
  /** Omani rial */
  OMR = 'OMR',
  /** Panamanian balboa */
  PAB = 'PAB',
  /** Peruvian sol */
  PEN = 'PEN',
  /** Papua New Guinean kina */
  PGK = 'PGK',
  /** Philippine peso */
  PHP = 'PHP',
  /** Pakistani rupee */
  PKR = 'PKR',
  /** Polish złoty */
  PLN = 'PLN',
  /** Paraguayan guaraní */
  PYG = 'PYG',
  /** Qatari riyal */
  QAR = 'QAR',
  /** Romanian leu */
  RON = 'RON',
  /** Serbian dinar */
  RSD = 'RSD',
  /** Russian ruble */
  RUB = 'RUB',
  /** Rwandan franc */
  RWF = 'RWF',
  /** Saudi riyal */
  SAR = 'SAR',
  /** Solomon Islands dollar */
  SBD = 'SBD',
  /** Seychelles rupee */
  SCR = 'SCR',
  /** Sudanese pound */
  SDG = 'SDG',
  /** Swedish krona/kronor */
  SEK = 'SEK',
  /** Singapore dollar */
  SGD = 'SGD',
  /** Saint Helena pound */
  SHP = 'SHP',
  /** Sierra Leonean leone */
  SLL = 'SLL',
  /** Somali shilling */
  SOS = 'SOS',
  /** Surinamese dollar */
  SRD = 'SRD',
  /** South Sudanese pound */
  SSP = 'SSP',
  /** São Tomé and Príncipe dobra */
  STN = 'STN',
  /** Salvadoran colón */
  SVC = 'SVC',
  /** Syrian pound */
  SYP = 'SYP',
  /** Swazi lilangeni */
  SZL = 'SZL',
  /** Thai baht */
  THB = 'THB',
  /** Tajikistani somoni */
  TJS = 'TJS',
  /** Turkmenistan manat */
  TMT = 'TMT',
  /** Tunisian dinar */
  TND = 'TND',
  /** Tongan paʻanga */
  TOP = 'TOP',
  /** Turkish lira */
  TRY = 'TRY',
  /** Trinidad and Tobago dollar */
  TTD = 'TTD',
  /** New Taiwan dollar */
  TWD = 'TWD',
  /** Tanzanian shilling */
  TZS = 'TZS',
  /** Ukrainian hryvnia */
  UAH = 'UAH',
  /** Ugandan shilling */
  UGX = 'UGX',
  /** United States dollar */
  USD = 'USD',
  /** Uruguayan peso */
  UYU = 'UYU',
  /** Uzbekistan som */
  UZS = 'UZS',
  /** Venezuelan bolívar soberano */
  VES = 'VES',
  /** Vietnamese đồng */
  VND = 'VND',
  /** Vanuatu vatu */
  VUV = 'VUV',
  /** Samoan tala */
  WST = 'WST',
  /** CFA franc BEAC */
  XAF = 'XAF',
  /** East Caribbean dollar */
  XCD = 'XCD',
  /** CFA franc BCEAO */
  XOF = 'XOF',
  /** CFP franc (franc Pacifique) */
  XPF = 'XPF',
  /** Yemeni rial */
  YER = 'YER',
  /** South African rand */
  ZAR = 'ZAR',
  /** Zambian kwacha */
  ZMW = 'ZMW',
  /** Zimbabwean dollar */
  ZWL = 'ZWL'
}

export type CurrentUser = {
  __typename?: 'CurrentUser';
  id: Scalars['ID']['output'];
  identifier: Scalars['String']['output'];
  /** The permissions the user holds globally, per Store and per Seller. */
  scopes: CurrentUserScopes;
};

/** The permissions of a user, grouped by the scope of the role assignments which grant them. */
export type CurrentUserScopes = {
  __typename?: 'CurrentUserScopes';
  /** The permissions the user holds globally: in every Store and for every Seller, including those created later. */
  global: Array<Permission>;
  /** The permissions the user holds for single Sellers, in addition to the global ones. Only the permissions which apply for a Seller are listed. */
  sellers: Array<CurrentUserSellerPermissions>;
  /** The permissions the user holds in single Stores, in addition to the global ones. Only the permissions which apply in a Store are listed. */
  stores: Array<CurrentUserStorePermissions>;
};

export type CurrentUserSellerPermissions = {
  __typename?: 'CurrentUserSellerPermissions';
  permissions: Array<Permission>;
  sellerId: Scalars['ID']['output'];
};

export type CurrentUserStorePermissions = {
  __typename?: 'CurrentUserStorePermissions';
  permissions: Array<Permission>;
  storeId: Scalars['ID']['output'];
};

export type CustomField = {
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type CustomFieldConfig = BooleanCustomFieldConfig | DateTimeCustomFieldConfig | FloatCustomFieldConfig | IntCustomFieldConfig | LocaleStringCustomFieldConfig | LocaleTextCustomFieldConfig | RelationCustomFieldConfig | StringCustomFieldConfig | StructCustomFieldConfig | TextCustomFieldConfig;

/** Where the value of a custom field lives: one value for the entity, or a separate value per Store. */
export enum CustomFieldScope {
  GLOBAL = 'GLOBAL',
  STORE = 'STORE'
}

/**
 * This type is deprecated in v2.2 in favor of the EntityCustomFields type,
 * which allows custom fields to be defined on user-supplied entities.
 */
export type CustomFields = {
  __typename?: 'CustomFields';
  Address: Array<CustomFieldConfig>;
  Administrator: Array<CustomFieldConfig>;
  ApiKey: Array<CustomFieldConfig>;
  Asset: Array<CustomFieldConfig>;
  Channel: Array<CustomFieldConfig>;
  Collection: Array<CustomFieldConfig>;
  Customer: Array<CustomFieldConfig>;
  CustomerGroup: Array<CustomFieldConfig>;
  Facet: Array<CustomFieldConfig>;
  FacetValue: Array<CustomFieldConfig>;
  Fulfillment: Array<CustomFieldConfig>;
  GlobalSettings: Array<CustomFieldConfig>;
  HistoryEntry: Array<CustomFieldConfig>;
  Listing: Array<CustomFieldConfig>;
  Market: Array<CustomFieldConfig>;
  Order: Array<CustomFieldConfig>;
  OrderLine: Array<CustomFieldConfig>;
  Payment: Array<CustomFieldConfig>;
  PaymentMethod: Array<CustomFieldConfig>;
  PriceList: Array<CustomFieldConfig>;
  PriceListEntry: Array<CustomFieldConfig>;
  Product: Array<CustomFieldConfig>;
  ProductOption: Array<CustomFieldConfig>;
  ProductOptionGroup: Array<CustomFieldConfig>;
  ProductVariant: Array<CustomFieldConfig>;
  Promotion: Array<CustomFieldConfig>;
  Refund: Array<CustomFieldConfig>;
  Region: Array<CustomFieldConfig>;
  Role: Array<CustomFieldConfig>;
  SalesChannel: Array<CustomFieldConfig>;
  Seller: Array<CustomFieldConfig>;
  Session: Array<CustomFieldConfig>;
  ShippingLine: Array<CustomFieldConfig>;
  ShippingMethod: Array<CustomFieldConfig>;
  StockLevel: Array<CustomFieldConfig>;
  StockLocation: Array<CustomFieldConfig>;
  StockMovement: Array<CustomFieldConfig>;
  Store: Array<CustomFieldConfig>;
  TaxCategory: Array<CustomFieldConfig>;
  TaxRate: Array<CustomFieldConfig>;
  User: Array<CustomFieldConfig>;
  Zone: Array<CustomFieldConfig>;
};

export type Customer = Node & {
  __typename?: 'Customer';
  addresses?: Maybe<Array<Address>>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  emailAddress: Scalars['String']['output'];
  firstName: Scalars['String']['output'];
  groups: Array<CustomerGroup>;
  history: HistoryEntryList;
  id: Scalars['ID']['output'];
  lastName: Scalars['String']['output'];
  orders: OrderList;
  phoneNumber?: Maybe<Scalars['String']['output']>;
  /** The CustomerPool this Customer belongs to. An email address identifies one Customer per pool. Since 4.0.0 */
  pool: CustomerPool;
  title?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['DateTime']['output'];
  user?: Maybe<User>;
};


export type CustomerHistoryArgs = {
  options?: InputMaybe<HistoryEntryListOptions>;
};


export type CustomerOrdersArgs = {
  options?: InputMaybe<OrderListOptions>;
};

export type CustomerFilterParameter = {
  _and?: InputMaybe<Array<CustomerFilterParameter>>;
  _or?: InputMaybe<Array<CustomerFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  emailAddress?: InputMaybe<StringOperators>;
  firstName?: InputMaybe<StringOperators>;
  id?: InputMaybe<IdOperators>;
  lastName?: InputMaybe<StringOperators>;
  phoneNumber?: InputMaybe<StringOperators>;
  postalCode?: InputMaybe<StringOperators>;
  title?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type CustomerGroup = Node & {
  __typename?: 'CustomerGroup';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  customers: CustomerList;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  /** The CustomerPool of the group. Only Customers of this pool can be added to it. Since 4.0.0 */
  pool: CustomerPool;
  updatedAt: Scalars['DateTime']['output'];
};


export type CustomerGroupCustomersArgs = {
  options?: InputMaybe<CustomerListOptions>;
};

export type CustomerGroupFilterParameter = {
  _and?: InputMaybe<Array<CustomerGroupFilterParameter>>;
  _or?: InputMaybe<Array<CustomerGroupFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  name?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type CustomerGroupList = PaginatedList & {
  __typename?: 'CustomerGroupList';
  items: Array<CustomerGroup>;
  totalItems: Scalars['Int']['output'];
};

export type CustomerGroupListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<CustomerGroupFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<CustomerGroupSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type CustomerGroupSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

/** Returned when the Customer has no User, i.e. is a guest Customer. */
export type CustomerHasNoUserError = ErrorResult & {
  __typename?: 'CustomerHasNoUserError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type CustomerImpersonationCode = {
  __typename?: 'CustomerImpersonationCode';
  /** The one-time code. It cannot be read again. */
  code: Scalars['String']['output'];
  expiresAt: Scalars['DateTime']['output'];
  /**
   * The storefront URL which exchanges the code, from `getStorefrontUrl()` of the configured
   * `CustomerImpersonationStrategy`. Null if the strategy returns no URL.
   */
  storefrontUrl?: Maybe<Scalars['String']['output']>;
};

export type CustomerImpersonationSession = Node & {
  __typename?: 'CustomerImpersonationSession';
  administrator: Administrator;
  createdAt: Scalars['DateTime']['output'];
  customer: Customer;
  expiresAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type CustomerImpersonationSessionFilterParameter = {
  _and?: InputMaybe<Array<CustomerImpersonationSessionFilterParameter>>;
  _or?: InputMaybe<Array<CustomerImpersonationSessionFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  expiresAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type CustomerImpersonationSessionList = PaginatedList & {
  __typename?: 'CustomerImpersonationSessionList';
  items: Array<CustomerImpersonationSession>;
  totalItems: Scalars['Int']['output'];
};

export type CustomerImpersonationSessionListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<CustomerImpersonationSessionFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<CustomerImpersonationSessionSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type CustomerImpersonationSessionSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  expiresAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type CustomerList = PaginatedList & {
  __typename?: 'CustomerList';
  items: Array<Customer>;
  totalItems: Scalars['Int']['output'];
};

export type CustomerListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<CustomerFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<CustomerSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

/** The customer accounts which one or more Stores share. Since 4.0.0 */
export type CustomerPool = Node & {
  __typename?: 'CustomerPool';
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type CustomerPoolFilterParameter = {
  _and?: InputMaybe<Array<CustomerPoolFilterParameter>>;
  _or?: InputMaybe<Array<CustomerPoolFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type CustomerPoolList = PaginatedList & {
  __typename?: 'CustomerPoolList';
  items: Array<CustomerPool>;
  totalItems: Scalars['Int']['output'];
};

export type CustomerPoolListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<CustomerPoolFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<CustomerPoolSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type CustomerPoolSortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type CustomerSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  emailAddress?: InputMaybe<SortOrder>;
  firstName?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  lastName?: InputMaybe<SortOrder>;
  phoneNumber?: InputMaybe<SortOrder>;
  title?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

/** Operators for filtering on a list of Date fields */
export type DateListOperators = {
  inList: Scalars['DateTime']['input'];
};

/** Operators for filtering on a DateTime field */
export type DateOperators = {
  after?: InputMaybe<Scalars['DateTime']['input']>;
  before?: InputMaybe<Scalars['DateTime']['input']>;
  between?: InputMaybe<DateRange>;
  eq?: InputMaybe<Scalars['DateTime']['input']>;
  isNull?: InputMaybe<Scalars['Boolean']['input']>;
};

export type DateRange = {
  end: Scalars['DateTime']['input'];
  start: Scalars['DateTime']['input'];
};

/**
 * Expects the same validation formats as the `<input type="datetime-local">` HTML element.
 * See https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/datetime-local#Additional_attributes
 */
export type DateTimeCustomFieldConfig = CustomField & {
  __typename?: 'DateTimeCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  max?: Maybe<Scalars['String']['output']>;
  min?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  step?: Maybe<Scalars['Int']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

/**
 * Expects the same validation formats as the `<input type="datetime-local">` HTML element.
 * See https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/datetime-local#Additional_attributes
 */
export type DateTimeStructFieldConfig = StructField & {
  __typename?: 'DateTimeStructFieldConfig';
  description?: Maybe<Array<LocalizedString>>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  max?: Maybe<Scalars['String']['output']>;
  min?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  step?: Maybe<Scalars['Int']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type DeleteAssetInput = {
  assetId: Scalars['ID']['input'];
  force?: InputMaybe<Scalars['Boolean']['input']>;
};

export type DeleteAssetsInput = {
  assetIds: Array<Scalars['ID']['input']>;
  force?: InputMaybe<Scalars['Boolean']['input']>;
};

export type DeleteStockLocationInput = {
  id: Scalars['ID']['input'];
  transferToLocationId?: InputMaybe<Scalars['ID']['input']>;
};

export type DeletionResponse = {
  __typename?: 'DeletionResponse';
  message?: Maybe<Scalars['String']['output']>;
  result: DeletionResult;
};

export enum DeletionResult {
  /** The entity was successfully deleted */
  DELETED = 'DELETED',
  /** Deletion did not take place, reason given in message */
  NOT_DELETED = 'NOT_DELETED'
}

export type Discount = PriceAdjustment & {
  __typename?: 'Discount';
  adjustmentSource: Scalars['String']['output'];
  amount: Scalars['Money']['output'];
  amountWithTax: Scalars['Money']['output'];
  description: Scalars['String']['output'];
  /**
   * Who funds the discount: the Store or Seller which owns its Promotion. A Store's Promotion
   * funds its discounts on the Sellers' lines too. Null for a discount which is not a Promotion's,
   * and for one recorded before 4.0. Since 4.0.0
   */
  funder?: Maybe<Owner>;
  type: AdjustmentType;
};

/**
 * Returned if another Promotion of the same Store already has the coupon code. The coupon codes of a
 * Store are those of its own Promotions and of the Promotions of the Sellers with a LISTED Listing
 * in it. Codes which differ only in case are the same. Since 4.0.0
 */
export type DuplicateCouponCodeError = ErrorResult & {
  __typename?: 'DuplicateCouponCodeError';
  couponCode: Scalars['String']['output'];
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type DuplicateEntityError = ErrorResult & {
  __typename?: 'DuplicateEntityError';
  duplicationError: Scalars['String']['output'];
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type DuplicateEntityInput = {
  duplicatorInput: ConfigurableOperationInput;
  entityId: Scalars['ID']['input'];
  entityName: Scalars['String']['input'];
};

export type DuplicateEntityResult = DuplicateEntityError | DuplicateEntitySuccess;

export type DuplicateEntitySuccess = {
  __typename?: 'DuplicateEntitySuccess';
  newEntityId: Scalars['ID']['output'];
};

/** Returned when attempting to create a Customer with an email address already registered to an existing User. */
export type EmailAddressConflictError = ErrorResult & {
  __typename?: 'EmailAddressConflictError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned if no OrderLines have been specified for the operation */
export type EmptyOrderLineSelectionError = ErrorResult & {
  __typename?: 'EmptyOrderLineSelectionError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type EntityCustomFields = {
  __typename?: 'EntityCustomFields';
  customFields: Array<CustomFieldConfig>;
  entityName: Scalars['String']['output'];
};

export type EntityDuplicatorDefinition = {
  __typename?: 'EntityDuplicatorDefinition';
  args: Array<ConfigArgDefinition>;
  code: Scalars['String']['output'];
  description: Scalars['String']['output'];
  forEntities: Array<Scalars['String']['output']>;
  requiresPermission: Array<Permission>;
};

export enum ErrorCode {
  ADMINISTRATOR_INVITE_TOKEN_EXPIRED_ERROR = 'ADMINISTRATOR_INVITE_TOKEN_EXPIRED_ERROR',
  ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR = 'ADMINISTRATOR_INVITE_TOKEN_INVALID_ERROR',
  ALREADY_REFUNDED_ERROR = 'ALREADY_REFUNDED_ERROR',
  CANCELLATION_WOULD_INCREASE_TOTAL_ERROR = 'CANCELLATION_WOULD_INCREASE_TOTAL_ERROR',
  CANCEL_ACTIVE_ORDER_ERROR = 'CANCEL_ACTIVE_ORDER_ERROR',
  CANCEL_PAYMENT_ERROR = 'CANCEL_PAYMENT_ERROR',
  COUPON_CODE_EXPIRED_ERROR = 'COUPON_CODE_EXPIRED_ERROR',
  COUPON_CODE_INVALID_ERROR = 'COUPON_CODE_INVALID_ERROR',
  COUPON_CODE_LIMIT_ERROR = 'COUPON_CODE_LIMIT_ERROR',
  CREATE_FULFILLMENT_ERROR = 'CREATE_FULFILLMENT_ERROR',
  CUSTOMER_HAS_NO_USER_ERROR = 'CUSTOMER_HAS_NO_USER_ERROR',
  DUPLICATE_COUPON_CODE_ERROR = 'DUPLICATE_COUPON_CODE_ERROR',
  DUPLICATE_ENTITY_ERROR = 'DUPLICATE_ENTITY_ERROR',
  EMAIL_ADDRESS_CONFLICT_ERROR = 'EMAIL_ADDRESS_CONFLICT_ERROR',
  EMPTY_ORDER_LINE_SELECTION_ERROR = 'EMPTY_ORDER_LINE_SELECTION_ERROR',
  FULFILLMENT_STATE_TRANSITION_ERROR = 'FULFILLMENT_STATE_TRANSITION_ERROR',
  GUEST_CHECKOUT_ERROR = 'GUEST_CHECKOUT_ERROR',
  INELIGIBLE_SHIPPING_METHOD_ERROR = 'INELIGIBLE_SHIPPING_METHOD_ERROR',
  INSUFFICIENT_STOCK_ERROR = 'INSUFFICIENT_STOCK_ERROR',
  INSUFFICIENT_STOCK_ON_HAND_ERROR = 'INSUFFICIENT_STOCK_ON_HAND_ERROR',
  INVALID_CREDENTIALS_ERROR = 'INVALID_CREDENTIALS_ERROR',
  INVALID_FULFILLMENT_HANDLER_ERROR = 'INVALID_FULFILLMENT_HANDLER_ERROR',
  ITEMS_ALREADY_FULFILLED_ERROR = 'ITEMS_ALREADY_FULFILLED_ERROR',
  MANUAL_PAYMENT_STATE_ERROR = 'MANUAL_PAYMENT_STATE_ERROR',
  MIME_TYPE_ERROR = 'MIME_TYPE_ERROR',
  MISSING_CONDITIONS_ERROR = 'MISSING_CONDITIONS_ERROR',
  MISSING_PASSWORD_ERROR = 'MISSING_PASSWORD_ERROR',
  MULTIPLE_ORDER_ERROR = 'MULTIPLE_ORDER_ERROR',
  NATIVE_AUTH_STRATEGY_ERROR = 'NATIVE_AUTH_STRATEGY_ERROR',
  NEGATIVE_QUANTITY_ERROR = 'NEGATIVE_QUANTITY_ERROR',
  NOTHING_TO_REFUND_ERROR = 'NOTHING_TO_REFUND_ERROR',
  NO_ACTIVE_ORDER_ERROR = 'NO_ACTIVE_ORDER_ERROR',
  NO_CHANGES_SPECIFIED_ERROR = 'NO_CHANGES_SPECIFIED_ERROR',
  ORDER_INTERCEPTOR_ERROR = 'ORDER_INTERCEPTOR_ERROR',
  ORDER_LIMIT_ERROR = 'ORDER_LIMIT_ERROR',
  ORDER_LINES_NOT_PURCHASABLE_ERROR = 'ORDER_LINES_NOT_PURCHASABLE_ERROR',
  ORDER_LINE_CHANGE_NOT_ALLOWED_ERROR = 'ORDER_LINE_CHANGE_NOT_ALLOWED_ERROR',
  ORDER_MODIFICATION_ERROR = 'ORDER_MODIFICATION_ERROR',
  ORDER_MODIFICATION_STATE_ERROR = 'ORDER_MODIFICATION_STATE_ERROR',
  ORDER_PRICING_ESTIMATE_ERROR = 'ORDER_PRICING_ESTIMATE_ERROR',
  ORDER_STATE_TRANSITION_ERROR = 'ORDER_STATE_TRANSITION_ERROR',
  ORDER_TOTAL_WOULD_BE_NEGATIVE_ERROR = 'ORDER_TOTAL_WOULD_BE_NEGATIVE_ERROR',
  PASSWORD_ALREADY_SET_ERROR = 'PASSWORD_ALREADY_SET_ERROR',
  PASSWORD_RESET_TOKEN_EXPIRED_ERROR = 'PASSWORD_RESET_TOKEN_EXPIRED_ERROR',
  PASSWORD_RESET_TOKEN_INVALID_ERROR = 'PASSWORD_RESET_TOKEN_INVALID_ERROR',
  PASSWORD_VALIDATION_ERROR = 'PASSWORD_VALIDATION_ERROR',
  PAYMENT_METHOD_MISSING_ERROR = 'PAYMENT_METHOD_MISSING_ERROR',
  PAYMENT_ORDER_MISMATCH_ERROR = 'PAYMENT_ORDER_MISMATCH_ERROR',
  PAYMENT_STATE_TRANSITION_ERROR = 'PAYMENT_STATE_TRANSITION_ERROR',
  PRODUCT_OPTION_IN_USE_ERROR = 'PRODUCT_OPTION_IN_USE_ERROR',
  QUANTITY_TOO_GREAT_ERROR = 'QUANTITY_TOO_GREAT_ERROR',
  REFUND_AMOUNT_ERROR = 'REFUND_AMOUNT_ERROR',
  REFUND_DESTINATION_ERROR = 'REFUND_DESTINATION_ERROR',
  REFUND_INCOMPLETE_ERROR = 'REFUND_INCOMPLETE_ERROR',
  REFUND_ORDER_STATE_ERROR = 'REFUND_ORDER_STATE_ERROR',
  REFUND_PAYMENT_ID_MISSING_ERROR = 'REFUND_PAYMENT_ID_MISSING_ERROR',
  REFUND_STATE_TRANSITION_ERROR = 'REFUND_STATE_TRANSITION_ERROR',
  SETTLE_PAYMENT_ERROR = 'SETTLE_PAYMENT_ERROR',
  SHIPPING_COUNTRY_NOT_IN_MARKET_ERROR = 'SHIPPING_COUNTRY_NOT_IN_MARKET_ERROR',
  UNKNOWN_ERROR = 'UNKNOWN_ERROR',
  VARIANT_NOT_PURCHASABLE_ERROR = 'VARIANT_NOT_PURCHASABLE_ERROR'
}

export type ErrorResult = {
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type Facet = Node & {
  __typename?: 'Facet';
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  isPrivate: Scalars['Boolean']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  /** The owner of the Facet, who may edit it. Since 4.0.0 */
  owner?: Maybe<Owner>;
  translations: Array<FacetTranslation>;
  updatedAt: Scalars['DateTime']['output'];
  /** Returns a paginated, sortable, filterable list of the Facet's values. Added in v2.1.0. */
  valueList: FacetValueList;
  values: Array<FacetValue>;
};


export type FacetValueListArgs = {
  options?: InputMaybe<FacetValueListOptions>;
};

export type FacetFilterParameter = {
  _and?: InputMaybe<Array<FacetFilterParameter>>;
  _or?: InputMaybe<Array<FacetFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  isPrivate?: InputMaybe<BooleanOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  ownerSellerId?: InputMaybe<IdOperators>;
  ownerStoreId?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type FacetList = PaginatedList & {
  __typename?: 'FacetList';
  items: Array<Facet>;
  totalItems: Scalars['Int']['output'];
};

export type FacetListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<FacetFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<FacetSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type FacetSortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  isPrivate?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type FacetTranslation = {
  __typename?: 'FacetTranslation';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type FacetTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

export type FacetValue = Node & {
  __typename?: 'FacetValue';
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  facet: Facet;
  facetId: Scalars['ID']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  translations: Array<FacetValueTranslation>;
  updatedAt: Scalars['DateTime']['output'];
};

/**
 * Used to construct boolean expressions for filtering search results
 * by FacetValue ID. Examples:
 *
 * * ID=1 OR ID=2: `{ facetValueFilters: [{ or: [1,2] }] }`
 * * ID=1 AND ID=2: `{ facetValueFilters: [{ and: 1 }, { and: 2 }] }`
 * * ID=1 AND (ID=2 OR ID=3): `{ facetValueFilters: [{ and: 1 }, { or: [2,3] }] }`
 */
export type FacetValueFilterInput = {
  and?: InputMaybe<Scalars['ID']['input']>;
  or?: InputMaybe<Array<Scalars['ID']['input']>>;
};

export type FacetValueFilterParameter = {
  _and?: InputMaybe<Array<FacetValueFilterParameter>>;
  _or?: InputMaybe<Array<FacetValueFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  facetId?: InputMaybe<IdOperators>;
  id?: InputMaybe<IdOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type FacetValueList = PaginatedList & {
  __typename?: 'FacetValueList';
  items: Array<FacetValue>;
  totalItems: Scalars['Int']['output'];
};

export type FacetValueListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<FacetValueFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<FacetValueSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

/**
 * Which FacetValues are present in the products returned
 * by the search, and in what quantity.
 */
export type FacetValueResult = {
  __typename?: 'FacetValueResult';
  count: Scalars['Int']['output'];
  facetValue: FacetValue;
};

export type FacetValueSortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  facetId?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type FacetValueTranslation = {
  __typename?: 'FacetValueTranslation';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type FacetValueTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

export type FloatCustomFieldConfig = CustomField & {
  __typename?: 'FloatCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  max?: Maybe<Scalars['Float']['output']>;
  min?: Maybe<Scalars['Float']['output']>;
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  step?: Maybe<Scalars['Float']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type FloatStructFieldConfig = StructField & {
  __typename?: 'FloatStructFieldConfig';
  description?: Maybe<Array<LocalizedString>>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  max?: Maybe<Scalars['Float']['output']>;
  min?: Maybe<Scalars['Float']['output']>;
  name: Scalars['String']['output'];
  step?: Maybe<Scalars['Float']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type FulfillOrderInput = {
  handler: ConfigurableOperationInput;
  lines: Array<OrderLineInput>;
};

export type Fulfillment = Node & {
  __typename?: 'Fulfillment';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  lines: Array<FulfillmentLine>;
  method: Scalars['String']['output'];
  nextStates: Array<Scalars['String']['output']>;
  state: Scalars['String']['output'];
  trackingCode?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['DateTime']['output'];
};

export type FulfillmentLine = {
  __typename?: 'FulfillmentLine';
  fulfillment: Fulfillment;
  fulfillmentId: Scalars['ID']['output'];
  orderLine: OrderLine;
  orderLineId: Scalars['ID']['output'];
  quantity: Scalars['Int']['output'];
};

/** Returned when there is an error in transitioning the Fulfillment state */
export type FulfillmentStateTransitionError = ErrorResult & {
  __typename?: 'FulfillmentStateTransitionError';
  errorCode: ErrorCode;
  fromState: Scalars['String']['output'];
  message: Scalars['String']['output'];
  toState: Scalars['String']['output'];
  transitionError: Scalars['String']['output'];
};

export enum GlobalFlag {
  FALSE = 'FALSE',
  /** Take the value from the Store. */
  INHERIT = 'INHERIT',
  TRUE = 'TRUE'
}

export type GlobalSettings = {
  __typename?: 'GlobalSettings';
  availableLanguages: Array<LanguageCode>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  serverConfig: ServerConfig;
  updatedAt: Scalars['DateTime']['output'];
};

/** Returned when attempting to set the Customer on a guest checkout when the configured GuestCheckoutStrategy does not allow it. */
export type GuestCheckoutError = ErrorResult & {
  __typename?: 'GuestCheckoutError';
  errorCode: ErrorCode;
  errorDetail: Scalars['String']['output'];
  message: Scalars['String']['output'];
};

export type HistoryEntry = Node & {
  __typename?: 'HistoryEntry';
  administrator?: Maybe<Administrator>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  data: Scalars['JSON']['output'];
  id: Scalars['ID']['output'];
  isPublic: Scalars['Boolean']['output'];
  type: HistoryEntryType;
  updatedAt: Scalars['DateTime']['output'];
};

export type HistoryEntryFilterParameter = {
  _and?: InputMaybe<Array<HistoryEntryFilterParameter>>;
  _or?: InputMaybe<Array<HistoryEntryFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  isPublic?: InputMaybe<BooleanOperators>;
  type?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type HistoryEntryList = PaginatedList & {
  __typename?: 'HistoryEntryList';
  items: Array<HistoryEntry>;
  totalItems: Scalars['Int']['output'];
};

export type HistoryEntryListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<HistoryEntryFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<HistoryEntrySortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type HistoryEntrySortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  isPublic?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export enum HistoryEntryType {
  CUSTOMER_ADDED_TO_GROUP = 'CUSTOMER_ADDED_TO_GROUP',
  CUSTOMER_ADDRESS_CREATED = 'CUSTOMER_ADDRESS_CREATED',
  CUSTOMER_ADDRESS_DELETED = 'CUSTOMER_ADDRESS_DELETED',
  CUSTOMER_ADDRESS_UPDATED = 'CUSTOMER_ADDRESS_UPDATED',
  CUSTOMER_DETAIL_UPDATED = 'CUSTOMER_DETAIL_UPDATED',
  CUSTOMER_EMAIL_UPDATE_REQUESTED = 'CUSTOMER_EMAIL_UPDATE_REQUESTED',
  CUSTOMER_EMAIL_UPDATE_VERIFIED = 'CUSTOMER_EMAIL_UPDATE_VERIFIED',
  CUSTOMER_NOTE = 'CUSTOMER_NOTE',
  CUSTOMER_PASSWORD_RESET_REQUESTED = 'CUSTOMER_PASSWORD_RESET_REQUESTED',
  CUSTOMER_PASSWORD_RESET_VERIFIED = 'CUSTOMER_PASSWORD_RESET_VERIFIED',
  CUSTOMER_PASSWORD_UPDATED = 'CUSTOMER_PASSWORD_UPDATED',
  CUSTOMER_REGISTERED = 'CUSTOMER_REGISTERED',
  CUSTOMER_REMOVED_FROM_GROUP = 'CUSTOMER_REMOVED_FROM_GROUP',
  CUSTOMER_VERIFIED = 'CUSTOMER_VERIFIED',
  ORDER_CANCELLATION = 'ORDER_CANCELLATION',
  ORDER_COUPON_APPLIED = 'ORDER_COUPON_APPLIED',
  ORDER_COUPON_REMOVED = 'ORDER_COUPON_REMOVED',
  ORDER_CURRENCY_UPDATED = 'ORDER_CURRENCY_UPDATED',
  ORDER_CUSTOMER_UPDATED = 'ORDER_CUSTOMER_UPDATED',
  ORDER_FULFILLMENT = 'ORDER_FULFILLMENT',
  ORDER_FULFILLMENT_TRANSITION = 'ORDER_FULFILLMENT_TRANSITION',
  ORDER_MODIFIED = 'ORDER_MODIFIED',
  ORDER_NOTE = 'ORDER_NOTE',
  ORDER_PAYMENT_TRANSITION = 'ORDER_PAYMENT_TRANSITION',
  ORDER_PLACED_ON_BEHALF = 'ORDER_PLACED_ON_BEHALF',
  ORDER_REFUND_TRANSITION = 'ORDER_REFUND_TRANSITION',
  ORDER_SALES_CHANNEL_UPDATED = 'ORDER_SALES_CHANNEL_UPDATED',
  ORDER_STATE_TRANSITION = 'ORDER_STATE_TRANSITION'
}

/** Operators for filtering on a list of ID fields */
export type IdListOperators = {
  inList: Scalars['ID']['input'];
};

/** Operators for filtering on an ID field */
export type IdOperators = {
  eq?: InputMaybe<Scalars['String']['input']>;
  in?: InputMaybe<Array<Scalars['String']['input']>>;
  isNull?: InputMaybe<Scalars['Boolean']['input']>;
  notEq?: InputMaybe<Scalars['String']['input']>;
  notIn?: InputMaybe<Array<Scalars['String']['input']>>;
};

export type ImportInfo = {
  __typename?: 'ImportInfo';
  errors?: Maybe<Array<Scalars['String']['output']>>;
  imported: Scalars['Int']['output'];
  processed: Scalars['Int']['output'];
};

/** Returned when attempting to set a ShippingMethod for which the Order is not eligible */
export type IneligibleShippingMethodError = ErrorResult & {
  __typename?: 'IneligibleShippingMethodError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned when attempting to add more items to the Order than are available */
export type InsufficientStockError = ErrorResult & {
  __typename?: 'InsufficientStockError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  order: Order;
  quantityAvailable: Scalars['Int']['output'];
};

/**
 * Returned if attempting to create a Fulfillment when there is insufficient
 * stockOnHand of a ProductVariant to satisfy the requested quantity.
 */
export type InsufficientStockOnHandError = ErrorResult & {
  __typename?: 'InsufficientStockOnHandError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  productVariantId: Scalars['ID']['output'];
  productVariantName: Scalars['String']['output'];
  stockOnHand: Scalars['Int']['output'];
};

export type IntCustomFieldConfig = CustomField & {
  __typename?: 'IntCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  max?: Maybe<Scalars['Int']['output']>;
  min?: Maybe<Scalars['Int']['output']>;
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  step?: Maybe<Scalars['Int']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type IntStructFieldConfig = StructField & {
  __typename?: 'IntStructFieldConfig';
  description?: Maybe<Array<LocalizedString>>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  max?: Maybe<Scalars['Int']['output']>;
  min?: Maybe<Scalars['Int']['output']>;
  name: Scalars['String']['output'];
  step?: Maybe<Scalars['Int']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

/** Returned if the user authentication credentials are not valid */
export type InvalidCredentialsError = ErrorResult & {
  __typename?: 'InvalidCredentialsError';
  authenticationError: Scalars['String']['output'];
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned if the specified FulfillmentHandler code is not valid */
export type InvalidFulfillmentHandlerError = ErrorResult & {
  __typename?: 'InvalidFulfillmentHandlerError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** The Administrator a pending invite is for. */
export type InvitedAdministrator = {
  __typename?: 'InvitedAdministrator';
  emailAddress: Scalars['String']['output'];
  firstName: Scalars['String']['output'];
  lastName: Scalars['String']['output'];
};

/** Returned if the specified items are already part of a Fulfillment */
export type ItemsAlreadyFulfilledError = ErrorResult & {
  __typename?: 'ItemsAlreadyFulfilledError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type Job = Node & {
  __typename?: 'Job';
  attempts: Scalars['Int']['output'];
  createdAt: Scalars['DateTime']['output'];
  data?: Maybe<Scalars['JSON']['output']>;
  duration: Scalars['Int']['output'];
  error?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  isSettled: Scalars['Boolean']['output'];
  progress: Scalars['Float']['output'];
  queueName: Scalars['String']['output'];
  result?: Maybe<Scalars['JSON']['output']>;
  retries: Scalars['Int']['output'];
  settledAt?: Maybe<Scalars['DateTime']['output']>;
  startedAt?: Maybe<Scalars['DateTime']['output']>;
  state: JobState;
};

export type JobBufferSize = {
  __typename?: 'JobBufferSize';
  bufferId: Scalars['String']['output'];
  size: Scalars['Int']['output'];
};

export type JobFilterParameter = {
  _and?: InputMaybe<Array<JobFilterParameter>>;
  _or?: InputMaybe<Array<JobFilterParameter>>;
  attempts?: InputMaybe<NumberOperators>;
  createdAt?: InputMaybe<DateOperators>;
  duration?: InputMaybe<NumberOperators>;
  id?: InputMaybe<IdOperators>;
  isSettled?: InputMaybe<BooleanOperators>;
  progress?: InputMaybe<NumberOperators>;
  queueName?: InputMaybe<StringOperators>;
  retries?: InputMaybe<NumberOperators>;
  settledAt?: InputMaybe<DateOperators>;
  startedAt?: InputMaybe<DateOperators>;
  state?: InputMaybe<StringOperators>;
};

export type JobList = PaginatedList & {
  __typename?: 'JobList';
  items: Array<Job>;
  totalItems: Scalars['Int']['output'];
};

export type JobListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<JobFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<JobSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type JobQueue = {
  __typename?: 'JobQueue';
  name: Scalars['String']['output'];
  running: Scalars['Boolean']['output'];
};

export type JobSortParameter = {
  attempts?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  duration?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  isSettled?: InputMaybe<SortOrder>;
  progress?: InputMaybe<SortOrder>;
  queueName?: InputMaybe<SortOrder>;
  retries?: InputMaybe<SortOrder>;
  settledAt?: InputMaybe<SortOrder>;
  startedAt?: InputMaybe<SortOrder>;
};

/**
 * @description
 * The state of a Job in the JobQueue
 *
 * @docsCategory common
 */
export enum JobState {
  CANCELLED = 'CANCELLED',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  PENDING = 'PENDING',
  RETRYING = 'RETRYING',
  RUNNING = 'RUNNING'
}

/**
 * @description
 * Languages in the form of a ISO 639-1 language code with optional
 * region or script modifier (e.g. de_AT). The selection available is based
 * on the [Unicode CLDR summary list](https://unicode-org.github.io/cldr-staging/charts/37/summary/root.html)
 * and includes the major spoken languages of the world and any widely-used variants.
 *
 * @docsCategory common
 */
export enum LanguageCode {
  /** Afrikaans */
  af = 'af',
  /** Akan */
  ak = 'ak',
  /** Amharic */
  am = 'am',
  /** Arabic */
  ar = 'ar',
  /** Assamese */
  as = 'as',
  /** Azerbaijani */
  az = 'az',
  /** Belarusian */
  be = 'be',
  /** Bulgarian */
  bg = 'bg',
  /** Bambara */
  bm = 'bm',
  /** Bangla */
  bn = 'bn',
  /** Tibetan */
  bo = 'bo',
  /** Breton */
  br = 'br',
  /** Bosnian */
  bs = 'bs',
  /** Catalan */
  ca = 'ca',
  /** Chechen */
  ce = 'ce',
  /** Corsican */
  co = 'co',
  /** Czech */
  cs = 'cs',
  /** Church Slavic */
  cu = 'cu',
  /** Welsh */
  cy = 'cy',
  /** Danish */
  da = 'da',
  /** German */
  de = 'de',
  /** Austrian German */
  de_AT = 'de_AT',
  /** Swiss High German */
  de_CH = 'de_CH',
  /** Dzongkha */
  dz = 'dz',
  /** Ewe */
  ee = 'ee',
  /** Greek */
  el = 'el',
  /** English */
  en = 'en',
  /** Australian English */
  en_AU = 'en_AU',
  /** Canadian English */
  en_CA = 'en_CA',
  /** British English */
  en_GB = 'en_GB',
  /** American English */
  en_US = 'en_US',
  /** Esperanto */
  eo = 'eo',
  /** Spanish */
  es = 'es',
  /** European Spanish */
  es_ES = 'es_ES',
  /** Mexican Spanish */
  es_MX = 'es_MX',
  /** Estonian */
  et = 'et',
  /** Basque */
  eu = 'eu',
  /** Persian */
  fa = 'fa',
  /** Dari */
  fa_AF = 'fa_AF',
  /** Fulah */
  ff = 'ff',
  /** Finnish */
  fi = 'fi',
  /** Faroese */
  fo = 'fo',
  /** French */
  fr = 'fr',
  /** Canadian French */
  fr_CA = 'fr_CA',
  /** Swiss French */
  fr_CH = 'fr_CH',
  /** Western Frisian */
  fy = 'fy',
  /** Irish */
  ga = 'ga',
  /** Scottish Gaelic */
  gd = 'gd',
  /** Galician */
  gl = 'gl',
  /** Gujarati */
  gu = 'gu',
  /** Manx */
  gv = 'gv',
  /** Hausa */
  ha = 'ha',
  /** Hebrew */
  he = 'he',
  /** Hindi */
  hi = 'hi',
  /** Croatian */
  hr = 'hr',
  /** Haitian Creole */
  ht = 'ht',
  /** Hungarian */
  hu = 'hu',
  /** Armenian */
  hy = 'hy',
  /** Interlingua */
  ia = 'ia',
  /** Indonesian */
  id = 'id',
  /** Igbo */
  ig = 'ig',
  /** Sichuan Yi */
  ii = 'ii',
  /** Icelandic */
  is = 'is',
  /** Italian */
  it = 'it',
  /** Japanese */
  ja = 'ja',
  /** Javanese */
  jv = 'jv',
  /** Georgian */
  ka = 'ka',
  /** Kikuyu */
  ki = 'ki',
  /** Kazakh */
  kk = 'kk',
  /** Kalaallisut */
  kl = 'kl',
  /** Khmer */
  km = 'km',
  /** Kannada */
  kn = 'kn',
  /** Korean */
  ko = 'ko',
  /** Kashmiri */
  ks = 'ks',
  /** Kurdish */
  ku = 'ku',
  /** Cornish */
  kw = 'kw',
  /** Kyrgyz */
  ky = 'ky',
  /** Latin */
  la = 'la',
  /** Luxembourgish */
  lb = 'lb',
  /** Ganda */
  lg = 'lg',
  /** Lingala */
  ln = 'ln',
  /** Lao */
  lo = 'lo',
  /** Lithuanian */
  lt = 'lt',
  /** Luba-Katanga */
  lu = 'lu',
  /** Latvian */
  lv = 'lv',
  /** Malagasy */
  mg = 'mg',
  /** Maori */
  mi = 'mi',
  /** Macedonian */
  mk = 'mk',
  /** Malayalam */
  ml = 'ml',
  /** Mongolian */
  mn = 'mn',
  /** Marathi */
  mr = 'mr',
  /** Malay */
  ms = 'ms',
  /** Maltese */
  mt = 'mt',
  /** Burmese */
  my = 'my',
  /** Norwegian Bokmål */
  nb = 'nb',
  /** North Ndebele */
  nd = 'nd',
  /** Nepali */
  ne = 'ne',
  /** Dutch */
  nl = 'nl',
  /** Flemish */
  nl_BE = 'nl_BE',
  /** Norwegian Nynorsk */
  nn = 'nn',
  /** Nyanja */
  ny = 'ny',
  /** Oromo */
  om = 'om',
  /** Odia */
  or = 'or',
  /** Ossetic */
  os = 'os',
  /** Punjabi */
  pa = 'pa',
  /** Polish */
  pl = 'pl',
  /** Pashto */
  ps = 'ps',
  /** Portuguese */
  pt = 'pt',
  /** Brazilian Portuguese */
  pt_BR = 'pt_BR',
  /** European Portuguese */
  pt_PT = 'pt_PT',
  /** Quechua */
  qu = 'qu',
  /** Romansh */
  rm = 'rm',
  /** Rundi */
  rn = 'rn',
  /** Romanian */
  ro = 'ro',
  /** Moldavian */
  ro_MD = 'ro_MD',
  /** Russian */
  ru = 'ru',
  /** Kinyarwanda */
  rw = 'rw',
  /** Sanskrit */
  sa = 'sa',
  /** Sindhi */
  sd = 'sd',
  /** Northern Sami */
  se = 'se',
  /** Sango */
  sg = 'sg',
  /** Sinhala */
  si = 'si',
  /** Slovak */
  sk = 'sk',
  /** Slovenian */
  sl = 'sl',
  /** Samoan */
  sm = 'sm',
  /** Shona */
  sn = 'sn',
  /** Somali */
  so = 'so',
  /** Albanian */
  sq = 'sq',
  /** Serbian */
  sr = 'sr',
  /** Southern Sotho */
  st = 'st',
  /** Sundanese */
  su = 'su',
  /** Swedish */
  sv = 'sv',
  /** Swahili */
  sw = 'sw',
  /** Congo Swahili */
  sw_CD = 'sw_CD',
  /** Tamil */
  ta = 'ta',
  /** Telugu */
  te = 'te',
  /** Tajik */
  tg = 'tg',
  /** Thai */
  th = 'th',
  /** Tigrinya */
  ti = 'ti',
  /** Turkmen */
  tk = 'tk',
  /** Tongan */
  to = 'to',
  /** Turkish */
  tr = 'tr',
  /** Tatar */
  tt = 'tt',
  /** Uyghur */
  ug = 'ug',
  /** Ukrainian */
  uk = 'uk',
  /** Urdu */
  ur = 'ur',
  /** Uzbek */
  uz = 'uz',
  /** Vietnamese */
  vi = 'vi',
  /** Volapük */
  vo = 'vo',
  /** Wolof */
  wo = 'wo',
  /** Xhosa */
  xh = 'xh',
  /** Yiddish */
  yi = 'yi',
  /** Yoruba */
  yo = 'yo',
  /** Chinese */
  zh = 'zh',
  /** Simplified Chinese */
  zh_Hans = 'zh_Hans',
  /** Traditional Chinese */
  zh_Hant = 'zh_Hant',
  /** Zulu */
  zu = 'zu'
}

/**
 * An offer of a ProductVariant in a Store: the shop's own, or a Seller's. See the Listing entity.
 *
 * Since 4.0.0
 */
export type Listing = Node & {
  __typename?: 'Listing';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  productVariant?: Maybe<ProductVariant>;
  productVariantId: Scalars['ID']['output'];
  seller?: Maybe<Seller>;
  /** The Seller of the offer. Null for the shop's own offer */
  sellerId?: Maybe<Scalars['ID']['output']>;
  status: ListingStatus;
  /**
   * The stock of the offer, at the StockLocations of its Seller. Null for the shop's own offer: see
   * `ProductVariant.stockLevels`.
   */
  stockLevels?: Maybe<Array<StockLevel>>;
  store: Store;
  storeId: Scalars['ID']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type ListingFilterParameter = {
  _and?: InputMaybe<Array<ListingFilterParameter>>;
  _or?: InputMaybe<Array<ListingFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  productVariantId?: InputMaybe<IdOperators>;
  /** The Seller of the offer. Null for the shop's own offer */
  sellerId?: InputMaybe<IdOperators>;
  status?: InputMaybe<StringOperators>;
  storeId?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type ListingList = PaginatedList & {
  __typename?: 'ListingList';
  items: Array<Listing>;
  totalItems: Scalars['Int']['output'];
};

export type ListingListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<ListingFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<ListingSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type ListingSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  productVariantId?: InputMaybe<SortOrder>;
  /** The Seller of the offer. Null for the shop's own offer */
  sellerId?: InputMaybe<SortOrder>;
  storeId?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

/**
 * The status of a Listing.
 *
 * Since 4.0.0
 */
export enum ListingStatus {
  /** On sale in the Store, if the variant is enabled too */
  LISTED = 'LISTED',
  /** Taken off sale in the Store */
  PAUSED = 'PAUSED',
  /** Waiting for the Store's approval. Not on sale */
  PENDING = 'PENDING'
}

export type LocaleStringCustomFieldConfig = CustomField & {
  __typename?: 'LocaleStringCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  length?: Maybe<Scalars['Int']['output']>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  pattern?: Maybe<Scalars['String']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type LocaleTextCustomFieldConfig = CustomField & {
  __typename?: 'LocaleTextCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type LocalizedString = {
  __typename?: 'LocalizedString';
  languageCode: LanguageCode;
  value: Scalars['String']['output'];
};

export enum LogicalOperator {
  AND = 'AND',
  OR = 'OR'
}

export type ManualPaymentInput = {
  metadata?: InputMaybe<Scalars['JSON']['input']>;
  method: Scalars['String']['input'];
  orderId: Scalars['ID']['input'];
  transactionId?: InputMaybe<Scalars['String']['input']>;
};

/**
 * Returned when a call to addManualPaymentToOrder is made but the Order
 * is not in the required state.
 */
export type ManualPaymentStateError = ErrorResult & {
  __typename?: 'ManualPaymentStateError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/**
 * The commercial terms which a Store sells under: one currency, prices, languages, tax settings and
 * countries. Usually one per region and currency. See the Market entity.
 *
 * Since 4.0.0
 */
export type Market = Node & {
  __typename?: 'Market';
  /**
   * Which of the Store's products the Market sells. Always ALL_EXCEPT: everything the Store sells
   * except the items of its assortment list
   */
  assortment: AssortmentMode;
  /** The Products of the assortment list, with all their variants: those not sold in the Market */
  assortmentProductIds: Array<Scalars['ID']['output']>;
  /** The ProductVariants of the assortment list */
  assortmentVariantIds: Array<Scalars['ID']['output']>;
  availableLanguageCodes: Array<LanguageCode>;
  /** Identifies the Market within its Store, for example in the Market header of a request */
  code: Scalars['String']['output'];
  /** The countries the Market sells into. Empty means every country */
  countries: Array<Country>;
  createdAt: Scalars['DateTime']['output'];
  currencyCode: CurrencyCode;
  customFields?: Maybe<Scalars['JSON']['output']>;
  defaultLanguageCode: LanguageCode;
  defaultShippingZone?: Maybe<Zone>;
  defaultTaxZone?: Maybe<Zone>;
  id: Scalars['ID']['output'];
  /** True for the Store's default Market, the Market of requests which name none */
  isDefault: Scalars['Boolean']['output'];
  pricesIncludeTax: Scalars['Boolean']['output'];
  /** The stock locations the Market is narrowed to. Empty means all of the Store's */
  stockLocations: Array<StockLocation>;
  store: Store;
  storeId: Scalars['ID']['output'];
  /** The code of the country whose tax rate the Market's tax-inclusive prices include */
  taxCountryCode?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['DateTime']['output'];
};

export type MarketAssortmentInput = {
  marketId: Scalars['ID']['input'];
  /** Products of the Store's catalog, with all their variants */
  productIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  productVariantIds?: InputMaybe<Array<Scalars['ID']['input']>>;
};

export type MarketFilterParameter = {
  _and?: InputMaybe<Array<MarketFilterParameter>>;
  _or?: InputMaybe<Array<MarketFilterParameter>>;
  /**
   * Which of the Store's products the Market sells. Always ALL_EXCEPT: everything the Store sells
   * except the items of its assortment list
   */
  assortment?: InputMaybe<StringOperators>;
  /** Identifies the Market within its Store, for example in the Market header of a request */
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  currencyCode?: InputMaybe<StringOperators>;
  defaultLanguageCode?: InputMaybe<StringOperators>;
  id?: InputMaybe<IdOperators>;
  /** True for the Store's default Market, the Market of requests which name none */
  isDefault?: InputMaybe<BooleanOperators>;
  pricesIncludeTax?: InputMaybe<BooleanOperators>;
  storeId?: InputMaybe<IdOperators>;
  /** The code of the country whose tax rate the Market's tax-inclusive prices include */
  taxCountryCode?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type MarketList = PaginatedList & {
  __typename?: 'MarketList';
  items: Array<Market>;
  totalItems: Scalars['Int']['output'];
};

export type MarketListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<MarketFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<MarketSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type MarketSortParameter = {
  /** Identifies the Market within its Store, for example in the Market header of a request */
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  /** True for the Store's default Market, the Market of requests which name none */
  isDefault?: InputMaybe<SortOrder>;
  pricesIncludeTax?: InputMaybe<SortOrder>;
  storeId?: InputMaybe<SortOrder>;
  /** The code of the country whose tax rate the Market's tax-inclusive prices include */
  taxCountryCode?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type MimeTypeError = ErrorResult & {
  __typename?: 'MimeTypeError';
  errorCode: ErrorCode;
  fileName: Scalars['String']['output'];
  message: Scalars['String']['output'];
  mimeType: Scalars['String']['output'];
};

/** Returned if a PromotionCondition has neither a couponCode nor any conditions set */
export type MissingConditionsError = ErrorResult & {
  __typename?: 'MissingConditionsError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned when attempting to register or verify a customer account without a password, when one is required. */
export type MissingPasswordError = ErrorResult & {
  __typename?: 'MissingPasswordError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type ModifyOrderInput = {
  addItems?: InputMaybe<Array<AddItemInput>>;
  /** Sets the quantity of kits. A lower quantity cancels units of each line of the group. Since 4.0.0 */
  adjustOrderLineGroups?: InputMaybe<Array<OrderLineGroupInput>>;
  adjustOrderLines?: InputMaybe<Array<OrderLineInput>>;
  couponCodes?: InputMaybe<Array<Scalars['String']['input']>>;
  dryRun: Scalars['Boolean']['input'];
  note?: InputMaybe<Scalars['String']['input']>;
  options?: InputMaybe<ModifyOrderOptions>;
  orderId: Scalars['ID']['input'];
  /**
   * Deprecated in v2.2.0. Use `refunds` instead to allow multiple refunds to be
   * applied in the case that multiple payment methods have been used on the order.
   */
  refund?: InputMaybe<AdministratorRefundInput>;
  refunds?: InputMaybe<Array<AdministratorRefundInput>>;
  /** Sets the shipping methods of the Order. Each selection can name one of the options of its ShippingMethod. */
  shippingMethods?: InputMaybe<Array<ShippingMethodSelectionInput>>;
  surcharges?: InputMaybe<Array<SurchargeInput>>;
  updateBillingAddress?: InputMaybe<UpdateOrderAddressInput>;
  updateShippingAddress?: InputMaybe<UpdateOrderAddressInput>;
};

export type ModifyOrderOptions = {
  /**
   * Whether to keep the discounts the Order was paid with. When true, the Promotions on the
   * Order are not re-tested and their discounts stay as they are; the coupon codes cannot be
   * changed. When false, the Promotions are re-tested against the modified Order. When omitted,
   * the configured PromotionFreezeStrategy decides: by default the Promotions are frozen unless
   * the modification changes the OrderLines, the coupon codes or the shipping methods.
   */
  freezePromotions?: InputMaybe<Scalars['Boolean']['input']>;
  recalculateShipping?: InputMaybe<Scalars['Boolean']['input']>;
  /**
   * Asks the TaxLineCalculationStrategy again for the tax of every OrderLine, ShippingLine and
   * Surcharge, replacing the absolute tax amounts that were paid even on items that did not change.
   * Use it after a change of address when the tax may differ, and check the result with `dryRun`
   * first. Defaults to false.
   */
  recalculateTax?: InputMaybe<Scalars['Boolean']['input']>;
};

export type ModifyOrderResult = CouponCodeExpiredError | CouponCodeInvalidError | CouponCodeLimitError | IneligibleShippingMethodError | InsufficientStockError | NegativeQuantityError | NoChangesSpecifiedError | Order | OrderLimitError | OrderModificationStateError | OrderPricingEstimateError | OrderTotalWouldBeNegativeError | PaymentMethodMissingError | RefundPaymentIdMissingError | VariantNotPurchasableError;

export type MoveCollectionInput = {
  collectionId: Scalars['ID']['input'];
  index: Scalars['Int']['input'];
  parentId: Scalars['ID']['input'];
};

/** Returned if an operation has specified OrderLines from multiple Orders */
export type MultipleOrderError = ErrorResult & {
  __typename?: 'MultipleOrderError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type Mutation = {
  __typename?: 'Mutation';
  /**
   * Accepts an Administrator invite with the token from the invite email, and sets the
   * Administrator's password. Upon success, the Administrator is signed in. The token works once.
   */
  acceptAdministratorInvite: AcceptAdministratorInviteResult;
  /** Add Customers to a CustomerGroup */
  addCustomersToGroup: CustomerGroup;
  addFulfillmentToOrder: AddFulfillmentToOrderResult;
  /** Adds an item to the draft Order. */
  addItemToDraftOrder: UpdateOrderItemsResult;
  /**
   * Used to manually create a new Payment against an Order.
   * This can be used by an Administrator when an Order is in the ArrangingPayment state.
   *
   * It is also used when a completed Order
   * has been modified (using `modifyOrder`) and the price has increased. The extra payment
   * can then be manually arranged by the administrator, and the details used to create a new
   * Payment.
   */
  addManualPaymentToOrder: AddManualPaymentToOrderResult;
  /** Add members to a Zone */
  addMembersToZone: Zone;
  addNoteToCustomer: Customer;
  addNoteToOrder: Order;
  /** Add an OptionGroup to a Product */
  addOptionGroupToProduct: Product;
  /**
   * Add Products and ProductVariants of the Store's catalog to the assortment list of a Market,
   * which stops selling them there. Since 4.0.0
   */
  addToMarketAssortment: Market;
  /**
   * Add Products and ProductVariants of the Store's catalog to the assortment list of a SalesChannel:
   * under ALL_EXCEPT it stops offering them, under ONLY it starts. Since 4.0.0
   */
  addToSalesChannelAssortment: SalesChannel;
  /** Adjusts a draft OrderLine. If custom fields are defined on the OrderLine entity, a third argument 'customFields' of type `OrderLineCustomFieldsInput` will be available. */
  adjustDraftOrderLine: UpdateOrderItemsResult;
  /** Sets the quantity of a kit in a draft Order. A quantity of 0 removes the group. Since 4.0.0 */
  adjustDraftOrderLineGroup: UpdateOrderItemsResult;
  /** Applies the given coupon code to the draft Order */
  applyCouponCodeToDraftOrder: ApplyCouponCodeResult;
  /**
   * Grants the User each Role at the given scope: global, a Store or a Seller. The active user
   * must hold every permission of the Role at that scope, be able to grant every assignment the
   * User already holds, and have UpdateAdministrator (UpdateApiKey for an ApiKey's User) at each
   * scope involved. The SuperAdmin Role can only be granted globally. Since 4.0.0
   */
  assignRolesToUser: User;
  /** Assigns StockLocations to Stores, named by id. Needs UpdateStockLocation in each Store. Since 4.0.0 */
  assignStockLocationsToStores: Array<StockLocation>;
  /** Authenticates the user using a named authentication strategy */
  authenticate: AuthenticationResult;
  cancelJob: Job;
  cancelOrder: CancelOrderResult;
  cancelPayment: CancelPaymentResult;
  /**
   * Create a new Administrator.
   *
   * Without a `password`, the Administrator is invited instead: the first configured admin
   * AuthenticationStrategy which can invite them does so. With the NativeAuthenticationStrategy,
   * that means an `AdministratorInvitedEvent` whose token the EmailPlugin sends as an invite link.
   */
  createAdministrator: Administrator;
  /**
   * Generates a new API-Key and attaches it to an Administrator.
   * Returns the generated API-Key.
   * API-Keys cannot be viewed again after creation.
   */
  createApiKey: CreateApiKeyResult;
  /** Create a new Asset */
  createAssets: Array<CreateAssetResult>;
  /** Create a new Collection */
  createCollection: Collection;
  /** Create a new Country */
  createCountry: Country;
  /**
   * Create a new Customer, or link an existing Customer from the active Store's CustomerPool.
   *
   * - For a new email address in the pool, creates the Customer with a linked User (immediately
   *   verified if a `password` is provided; otherwise unverified until verified via email).
   * - If a Customer with that email already exists and is already linked to the active Store,
   *   returns `EmailAddressConflictAdminError`.
   * - If a Customer with that email exists in the active Store's CustomerPool with a linked User
   *   and is not yet linked to this Store: links and returns that Customer without creating a new
   *   User or overwriting its profile when the administrator has `ReadPoolCustomers` permission;
   *   otherwise returns `EmailAddressConflictAdminError`.
   * - If an existing Customer in the pool has no linked User (e.g. a guest Customer), or a User
   *   with that email already exists without a corresponding Customer in the pool, returns
   *   `EmailAddressConflictAdminError`.
   */
  createCustomer: CreateCustomerResult;
  /** Create a new Address and associate it with the Customer specified by customerId */
  createCustomerAddress: Address;
  /** Create a new CustomerGroup */
  createCustomerGroup: CustomerGroup;
  /**
   * Creates a one-time code with which the storefront logs in as the Customer. The code is valid
   * for 60 seconds and can be exchanged once, with the `startImpersonationSession` mutation of the
   * Shop API. The Customer must have a User: a guest Customer cannot be impersonated. Since 4.0.0
   */
  createCustomerImpersonationCode: CreateCustomerImpersonationCodeResult;
  /** Create a new CustomerPool. Only available in a global context. Since 4.0.0 */
  createCustomerPool: CustomerPool;
  /** Creates a draft Order */
  createDraftOrder: Order;
  /** Create a new Facet */
  createFacet: Facet;
  /** Create a single FacetValue */
  createFacetValue: FacetValue;
  /** Create one or more FacetValues */
  createFacetValues: Array<FacetValue>;
  /**
   * Create the Listing of a Seller for a ProductVariant in a Store. It starts as PENDING, and is on
   * sale once the Store approves it with setListingStatus, unless the ListingApprovalStrategy
   * approves it at once. Needs CreateListing. Since 4.0.0
   */
  createListing: Listing;
  /**
   * Create a Market in a Store: the given Store in a global context, and otherwise the context's
   * Store. Since 4.0.0
   */
  createMarket: Market;
  /** Create existing PaymentMethod */
  createPaymentMethod: PaymentMethod;
  /** Create a PriceList. Since 4.0.0 */
  createPriceList: PriceList;
  /** Create a new Product */
  createProduct: Product;
  /** Create a new ProductOption within a ProductOptionGroup */
  createProductOption: ProductOption;
  /** Create a new ProductOptionGroup */
  createProductOptionGroup: ProductOptionGroup;
  /**
   * Creates ProductVariants for the given Product. Each input must name exactly one option from
   * each OptionGroup assigned to the Product. A create is rejected if another variant of the
   * Product already holds the same combination of options. A Product with no OptionGroups may
   * hold any number of variants.
   */
  createProductVariants: Array<Maybe<ProductVariant>>;
  createPromotion: CreatePromotionResult;
  /** Create a new Province */
  createProvince: Province;
  /** Create a new Role */
  createRole: Role;
  /**
   * Create a SalesChannel in a Store: the given Store in a global context, and otherwise the
   * context's Store. Since 4.0.0
   */
  createSalesChannel: SalesChannel;
  /** Create a new Seller */
  createSeller: Seller;
  /** Create a new ShippingMethod */
  createShippingMethod: ShippingMethod;
  createStockLocation: StockLocation;
  /**
   * Create a Store with its default Market and its default SalesChannel. Only available in a global
   * context. Since 4.0.0
   */
  createStore: Store;
  /** Create a new Tag */
  createTag: Tag;
  /** Create a new TaxCategory */
  createTaxCategory: TaxCategory;
  /** Create a new TaxRate */
  createTaxRate: TaxRate;
  /** Create a new Zone */
  createZone: Zone;
  /** Delete an Administrator */
  deleteAdministrator: DeletionResponse;
  /** Delete multiple Administrators */
  deleteAdministrators: Array<DeletionResponse>;
  /** Deletes API-Keys */
  deleteApiKeys: Array<DeletionResponse>;
  /** Delete an Asset */
  deleteAsset: DeletionResponse;
  /** Delete multiple Assets */
  deleteAssets: DeletionResponse;
  /** Delete a Collection and all of its descendants */
  deleteCollection: DeletionResponse;
  /** Delete multiple Collections and all of their descendants */
  deleteCollections: Array<DeletionResponse>;
  /** Delete multiple Countries */
  deleteCountries: Array<DeletionResponse>;
  /** Delete a Country */
  deleteCountry: DeletionResponse;
  /** Delete a Customer */
  deleteCustomer: DeletionResponse;
  /** Update an existing Address */
  deleteCustomerAddress: Success;
  /** Delete a CustomerGroup */
  deleteCustomerGroup: DeletionResponse;
  /** Delete multiple CustomerGroups */
  deleteCustomerGroups: Array<DeletionResponse>;
  deleteCustomerNote: DeletionResponse;
  /** Delete a CustomerPool which no Store uses. Only available in a global context. Since 4.0.0 */
  deleteCustomerPool: DeletionResponse;
  /** Deletes Customers */
  deleteCustomers: Array<DeletionResponse>;
  /** Deletes a draft Order */
  deleteDraftOrder: DeletionResponse;
  /** Delete an existing Facet */
  deleteFacet: DeletionResponse;
  /** Delete one or more FacetValues */
  deleteFacetValues: Array<DeletionResponse>;
  /** Delete multiple existing Facets */
  deleteFacets: Array<DeletionResponse>;
  /**
   * Delete a Seller's Listing, which takes the Seller's offer out of its Store. Needs DeleteListing
   * in the Listing's Store, or for a Seller its own Listing. The shop's own Listing is set with
   * setProductVariantsStoreListing. Since 4.0.0
   */
  deleteListing: DeletionResponse;
  /** Delete a Market. A Store's default Market can't be deleted. Since 4.0.0 */
  deleteMarket: DeletionResponse;
  deleteOrderNote: DeletionResponse;
  /** Delete a PaymentMethod */
  deletePaymentMethod: DeletionResponse;
  /** Delete multiple PaymentMethods */
  deletePaymentMethods: Array<DeletionResponse>;
  /** Delete a PriceList and its entries. A base list can't be deleted. Since 4.0.0 */
  deletePriceList: DeletionResponse;
  /** Delete PriceLists and their entries. A base list can't be deleted. Since 4.0.0 */
  deletePriceLists: Array<DeletionResponse>;
  /** Delete a Product */
  deleteProduct: DeletionResponse;
  /** Delete a ProductOption */
  deleteProductOption: DeletionResponse;
  /** Delete a ProductOptionGroup */
  deleteProductOptionGroup: DeletionResponse;
  /** Delete multiple ProductOptionGroups */
  deleteProductOptionGroups: Array<DeletionResponse>;
  /** Delete a ProductVariant */
  deleteProductVariant: DeletionResponse;
  /** Delete multiple ProductVariants */
  deleteProductVariants: Array<DeletionResponse>;
  /** Delete multiple Products */
  deleteProducts: Array<DeletionResponse>;
  deletePromotion: DeletionResponse;
  deletePromotions: Array<DeletionResponse>;
  /** Delete a Province */
  deleteProvince: DeletionResponse;
  /** Delete an existing Role */
  deleteRole: DeletionResponse;
  /** Delete multiple Roles */
  deleteRoles: Array<DeletionResponse>;
  /** Delete a SalesChannel. A Store's default SalesChannel can't be deleted. Since 4.0.0 */
  deleteSalesChannel: DeletionResponse;
  /** Delete a Seller */
  deleteSeller: DeletionResponse;
  /** Delete multiple Sellers */
  deleteSellers: Array<DeletionResponse>;
  /** Delete a ShippingMethod */
  deleteShippingMethod: DeletionResponse;
  /** Delete multiple ShippingMethods */
  deleteShippingMethods: Array<DeletionResponse>;
  deleteStockLocation: DeletionResponse;
  deleteStockLocations: Array<DeletionResponse>;
  /**
   * Delete a Store with its Markets and SalesChannels. A Store which still owns entities, or the
   * first Store of the install, can't be deleted. Only available in a global context. Since 4.0.0
   */
  deleteStore: DeletionResponse;
  /** Delete an existing Tag */
  deleteTag: DeletionResponse;
  /** Deletes multiple TaxCategories */
  deleteTaxCategories: Array<DeletionResponse>;
  /** Deletes a TaxCategory */
  deleteTaxCategory: DeletionResponse;
  /** Delete a TaxRate */
  deleteTaxRate: DeletionResponse;
  /** Delete multiple TaxRates */
  deleteTaxRates: Array<DeletionResponse>;
  /** Delete a Zone */
  deleteZone: DeletionResponse;
  /** Delete a Zone */
  deleteZones: Array<DeletionResponse>;
  /**
   * Duplicate an existing entity using a specific EntityDuplicator.
   * Since v2.2.0.
   */
  duplicateEntity: DuplicateEntityResult;
  /** Ends a session in which an Administrator is logged in to the storefront as a Customer. Since 4.0.0 */
  endCustomerImpersonationSession: Success;
  flushBufferedJobs: Success;
  importProducts?: Maybe<ImportInfo>;
  /**
   * Authenticates the user using the native authentication strategy. This mutation is an alias for authenticate({ native: { ... }})
   *
   * The `rememberMe` option applies when using cookie-based sessions, and if `true` it will set the maxAge of the session cookie
   * to 1 year.
   */
  login: NativeAuthenticationResult;
  logout: Success;
  /**
   * Allows an Order to be modified after it has been completed by the Customer. The Order must first
   * be in the `Modifying` state.
   */
  modifyOrder: ModifyOrderResult;
  /** Move a Collection to a different parent or index */
  moveCollection: Collection;
  refundOrder: RefundOrderResult;
  reindex: Job;
  /**
   * Releases a stock reservation. A released reservation of an active Order comes back when the cart
   * changes next, if there is stock. Since 4.0.0
   */
  releaseStockReservation: DeletionResponse;
  /** Removes the given coupon code from the draft Order */
  removeCouponCodeFromDraftOrder?: Maybe<Order>;
  /** Remove Customers from a CustomerGroup */
  removeCustomersFromGroup: CustomerGroup;
  /** Remove an OrderLine from the draft Order. A line of a kit removes the whole OrderLineGroup. */
  removeDraftOrderLine: RemoveOrderItemsResult;
  /**
   * Remove Products and ProductVariants from the assortment list of a Market, which sells them
   * there again. Since 4.0.0
   */
  removeFromMarketAssortment: Market;
  /** Remove Products and ProductVariants from the assortment list of a SalesChannel. Since 4.0.0 */
  removeFromSalesChannelAssortment: SalesChannel;
  /** Remove members from a Zone */
  removeMembersFromZone: Zone;
  /**
   * Remove an OptionGroup from a Product. If the OptionGroup is in use by any ProductVariants
   * the mutation will return a ProductOptionInUseError, and the OptionGroup will not be removed.
   * Setting the `force` argument to `true` will override this and remove the OptionGroup anyway,
   * as well as removing any of the group's options from the Product's ProductVariants.
   */
  removeOptionGroupFromProduct: RemoveOptionGroupFromProductResult;
  /**
   * Revokes each Role at the given scope from the User, under the same rules as
   * assignRolesToUser. The sole SuperAdmin cannot lose the SuperAdmin Role. Since 4.0.0
   */
  removeRolesFromUser: User;
  /** Remove all settled jobs in the given queues older than the given date. Returns the number of jobs deleted. */
  removeSettledJobs: Scalars['Int']['output'];
  /**
   * Removes StockLocations from Stores, named by id. Needs DeleteStockLocation in each Store. A
   * location can't be removed from the Store which owns it: that is an error. Since 4.0.0
   */
  removeStockLocationsFromStores: Array<StockLocation>;
  /**
   * Requests a password reset email to be sent to the Customer, the same as the Customer calling
   * `requestPasswordReset` from the Shop API: it sets a reset token and publishes a
   * `PasswordResetEvent`, which the EmailPlugin uses to send the email. The event carries the
   * administrator's RequestContext, so the email uses the administrator's language.
   *
   * When `authOptions.requireVerification` is on, a Customer who has not verified their account is
   * marked as verified when they complete the reset. No `AccountVerifiedEvent` is published.
   *
   * Throws for a Customer with no User (a guest checkout), and for a User with no native
   * authentication method, since neither has a native credential to reset. Also throws when
   * `authOptions.shopAuthenticationStrategy` has no `NativeAuthenticationStrategy`, since the Shop API
   * then cannot complete the reset.
   */
  requestCustomerPasswordReset: Success;
  /**
   * Requests a password reset email to be sent to the Administrator with the given email address. To
   * prevent leaking information about which email addresses exist, the mutation resolves to `Success`
   * even if no Administrator with that email address was found.
   */
  requestPasswordReset?: Maybe<RequestPasswordResetResult>;
  /**
   * Sends an invited Administrator a new invite. The link in the previous invite stops working.
   * Fails if the Administrator has already accepted their invite or was created with a password.
   */
  resendAdministratorInvite: Administrator;
  /**
   * Resets an Administrator's password based on the provided token, which is obtained via the email
   * sent as a result of the `requestPasswordReset` mutation. Upon success, the Administrator will be
   * signed in.
   */
  resetPassword: ResetPasswordResult;
  /**
   * Deletes an Administrator who has not yet accepted their invite. Fails if the Administrator
   * has accepted it or was created with a password, so that it cannot delete an active Administrator.
   */
  revokeAdministratorInvite: DeletionResponse;
  /**
   * Replaces the old with a new API-Key.
   * This is a convenience method to invalidate an API-Key without
   * deleting the underlying roles and permissions.
   */
  rotateApiKey: RotateApiKeyResult;
  runPendingSearchIndexUpdates: Success;
  runScheduledTask: Success;
  /**
   * Creates, updates and removes entries of one or more PriceLists together: every change, or none.
   * A change may state the entry it is based on, and then nothing is saved if that entry has changed
   * since.
   *
   * A request takes at most 50 changes, counting upserts and removals together. To import or delete
   * more entries, send them in batches of 50.
   *
   * A request can fail for several changes at once, so the failures are a list in the result, with
   * one item per failed change, rather than an ErrorResult. A request which may not be made at all
   * (too many changes, or a list which the administrator may not edit) throws an error.
   * Since 4.0.0
   */
  savePriceListEntryChanges: PriceListEntryChangesResult;
  /** Upload, replace or remove the active Administrator's profile picture */
  setActiveAdministratorAvatar: Administrator;
  /**
   * Lists, pauses or unlists Collections in Stores, named by id, as setProductsStoreListing does for
   * Products. A paused Collection stays in the Store, hidden. Listing and pausing need UpdateCatalog
   * or UpdateCollection in each Store, and unlisting needs DeleteCatalog or DeleteCollection.
   * Since 4.0.0
   */
  setCollectionsStoreListing: Array<Collection>;
  setCustomerForDraftOrder: SetCustomerForDraftOrderResult;
  /** Sets the billing address for a draft Order */
  setDraftOrderBillingAddress: Order;
  /** Allows any custom fields to be set for the active order */
  setDraftOrderCustomFields: Order;
  /**
   * Moves a draft Order to another Market of its Store and prices every line there, in the Market's
   * currency. If some lines can't be bought in the new Market, it returns an
   * `OrderLinesNotPurchasableError` listing them and changes nothing, unless `removeUnpurchasable`
   * is true, which removes them. Since 4.0.0
   */
  setDraftOrderMarket: SetOrderMarketResult;
  /** Sets the shipping address for a draft Order */
  setDraftOrderShippingAddress: Order;
  /**
   * Sets the shipping methods of the draft Order, from those the
   * `eligibleShippingMethodsForDraftOrder` query returns. Each selection can name one of the
   * options of its ShippingMethod. At least one selection must be given.
   */
  setDraftOrderShippingMethod: SetOrderShippingMethodResult;
  /**
   * Set the status of a Seller's Listing. A change to or from PENDING, such as approving it, needs
   * the ApproveListing permission in its Store. Pausing a LISTED Listing and putting it back on
   * sale needs UpdateListing. The shop's own Listing is set with setProductVariantsStoreListing.
   * Since 4.0.0
   */
  setListingStatus: Listing;
  /**
   * Set the stock on hand of a Seller's offer, at a StockLocation of the Seller. The Seller does not
   * need to own the ProductVariant. The offers of the Seller in all Stores sell the same stock, so a
   * Store cannot set it. Needs UpdateListing for the Seller, or global UpdateListing and
   * UpdateStockLocation. Since 4.0.0
   */
  setListingStock: Listing;
  setOrderCustomFields?: Maybe<Order>;
  /** Allows a different Customer to be assigned to an Order. Added in v2.2.0. */
  setOrderCustomer?: Maybe<Order>;
  /**
   * Lists, pauses or unlists the shop's Listing of ProductVariants in Stores, as
   * setProductsStoreListing does for Products. Needs UpdateCatalog in each Store. Since 4.0.0
   */
  setProductVariantsStoreListing: Array<ProductVariantStoreListing>;
  /**
   * Lists, pauses or unlists Products in Stores, named by id, in a global context or in a Store's
   * own. Listing a Product which is not in a Store assigns it, with its variants. Pausing one keeps it
   * in the Store off sale. Unlisting removes it, or pauses it where the Store lists it without a row.
   * Needs UpdateCatalog or UpdateProduct in each Store. A Seller's Listing is set with
   * setListingStatus. Since 4.0.0
   */
  setProductsStoreListing: Array<ProductStoreListing>;
  /** Set a single key-value pair (automatically scoped based on field configuration) */
  setSettingsStoreValue: SetSettingsStoreValueResult;
  /** Set multiple key-value pairs in a transaction (each automatically scoped) */
  setSettingsStoreValues: Array<SetSettingsStoreValueResult>;
  settlePayment: SettlePaymentResult;
  settleRefund: SettleRefundResult;
  transitionFulfillmentToState: TransitionFulfillmentToStateResult;
  transitionOrderToState?: Maybe<TransitionOrderToStateResult>;
  transitionPaymentToState: TransitionPaymentToStateResult;
  /** Unsets the billing address for a draft Order */
  unsetDraftOrderBillingAddress: Order;
  /** Unsets the shipping address for a draft Order */
  unsetDraftOrderShippingAddress: Order;
  /** Update the active (currently logged-in) Administrator */
  updateActiveAdministrator: Administrator;
  /** Update an existing Administrator */
  updateAdministrator: Administrator;
  /** Updates an API-Key */
  updateApiKey: ApiKey;
  /** Update an existing Asset */
  updateAsset: Asset;
  /** Update an existing Collection */
  updateCollection: Collection;
  /** Update an existing Country */
  updateCountry: Country;
  /** Update an existing Customer */
  updateCustomer: UpdateCustomerResult;
  /** Update an existing Address */
  updateCustomerAddress: Address;
  /** Update an existing CustomerGroup */
  updateCustomerGroup: CustomerGroup;
  updateCustomerNote: HistoryEntry;
  /** Update an existing CustomerPool. Only available in a global context. Since 4.0.0 */
  updateCustomerPool: CustomerPool;
  /** Update an existing Facet */
  updateFacet: Facet;
  /** Update a single FacetValue */
  updateFacetValue: FacetValue;
  /** Update one or more FacetValues */
  updateFacetValues: Array<FacetValue>;
  /**
   * Update the GlobalSettings. Fails if `availableLanguages` leaves out the default language of a
   * Store or a Market.
   */
  updateGlobalSettings: GlobalSettings;
  /** Update a Market. The code of a Store's default Market can't be changed. Since 4.0.0 */
  updateMarket: Market;
  updateOrderNote: HistoryEntry;
  /** Update an existing PaymentMethod */
  updatePaymentMethod: PaymentMethod;
  /** Update a PriceList. Since 4.0.0 */
  updatePriceList: PriceList;
  /** Update an existing Product */
  updateProduct: Product;
  /** Create a new ProductOption within a ProductOptionGroup */
  updateProductOption: ProductOption;
  /** Update an existing ProductOptionGroup */
  updateProductOptionGroup: ProductOptionGroup;
  /** Update an existing ProductVariant */
  updateProductVariant: ProductVariant;
  /** Update existing ProductVariants */
  updateProductVariants: Array<Maybe<ProductVariant>>;
  /** Update multiple existing Products */
  updateProducts: Array<Product>;
  updatePromotion: UpdatePromotionResult;
  /** Update an existing Province */
  updateProvince: Province;
  /** Update an existing Role */
  updateRole: Role;
  /** Update a SalesChannel. Since 4.0.0 */
  updateSalesChannel: SalesChannel;
  updateScheduledTask: ScheduledTask;
  /** Update an existing Seller */
  updateSeller: Seller;
  /** Update an existing ShippingMethod */
  updateShippingMethod: ShippingMethod;
  updateStockLocation: StockLocation;
  /**
   * Update a Store. The other settings of its default Market and SalesChannel are updated with
   * updateMarket and updateSalesChannel. Since 4.0.0
   */
  updateStore: Store;
  /** Update an existing Tag */
  updateTag: Tag;
  /** Update an existing TaxCategory */
  updateTaxCategory: TaxCategory;
  /** Update an existing TaxRate */
  updateTaxRate: TaxRate;
  /** Update an existing Zone */
  updateZone: Zone;
  /**
   * Manually mark a Customer's email address as verified, without the Customer having to use a
   * verification email.
   *
   * A Customer with no password set (as created by `createCustomer` without one) cannot log in.
   * Omitting `password` for such a Customer returns a `MissingPasswordError`. Passing one for a
   * Customer who already has a password returns a `PasswordAlreadySetError`.
   *
   * Two failures are outside the result union, because they describe a Customer the caller should
   * not have picked rather than a password they should correct: a Customer with no User at all (a
   * guest checkout), and a User whose only credential is external, which a password cannot be
   * stored on. Both throw.
   */
  verifyCustomerAccount: VerifyCustomerAccountResult;
};


export type MutationAcceptAdministratorInviteArgs = {
  password: Scalars['String']['input'];
  token: Scalars['String']['input'];
};


export type MutationAddCustomersToGroupArgs = {
  customerGroupId: Scalars['ID']['input'];
  customerIds: Array<Scalars['ID']['input']>;
};


export type MutationAddFulfillmentToOrderArgs = {
  input: FulfillOrderInput;
};


export type MutationAddItemToDraftOrderArgs = {
  input: AddItemToDraftOrderInput;
  orderId: Scalars['ID']['input'];
};


export type MutationAddManualPaymentToOrderArgs = {
  input: ManualPaymentInput;
};


export type MutationAddMembersToZoneArgs = {
  memberIds: Array<Scalars['ID']['input']>;
  zoneId: Scalars['ID']['input'];
};


export type MutationAddNoteToCustomerArgs = {
  input: AddNoteToCustomerInput;
};


export type MutationAddNoteToOrderArgs = {
  input: AddNoteToOrderInput;
};


export type MutationAddOptionGroupToProductArgs = {
  optionGroupId: Scalars['ID']['input'];
  productId: Scalars['ID']['input'];
};


export type MutationAddToMarketAssortmentArgs = {
  input: MarketAssortmentInput;
};


export type MutationAddToSalesChannelAssortmentArgs = {
  input: SalesChannelAssortmentInput;
};


export type MutationAdjustDraftOrderLineArgs = {
  input: AdjustDraftOrderLineInput;
  orderId: Scalars['ID']['input'];
};


export type MutationAdjustDraftOrderLineGroupArgs = {
  input: OrderLineGroupInput;
  orderId: Scalars['ID']['input'];
};


export type MutationApplyCouponCodeToDraftOrderArgs = {
  couponCode: Scalars['String']['input'];
  orderId: Scalars['ID']['input'];
};


export type MutationAssignRolesToUserArgs = {
  input: AssignRolesToUserInput;
};


export type MutationAssignStockLocationsToStoresArgs = {
  input: StockLocationsToStoresInput;
};


export type MutationAuthenticateArgs = {
  input: AuthenticationInput;
  rememberMe?: InputMaybe<Scalars['Boolean']['input']>;
};


export type MutationCancelJobArgs = {
  jobId: Scalars['ID']['input'];
};


export type MutationCancelOrderArgs = {
  input: CancelOrderInput;
};


export type MutationCancelPaymentArgs = {
  id: Scalars['ID']['input'];
};


export type MutationCreateAdministratorArgs = {
  input: CreateAdministratorInput;
};


export type MutationCreateApiKeyArgs = {
  input: CreateApiKeyInput;
};


export type MutationCreateAssetsArgs = {
  input: Array<CreateAssetInput>;
};


export type MutationCreateCollectionArgs = {
  input: CreateCollectionInput;
};


export type MutationCreateCountryArgs = {
  input: CreateCountryInput;
};


export type MutationCreateCustomerArgs = {
  input: CreateCustomerInput;
  password?: InputMaybe<Scalars['String']['input']>;
};


export type MutationCreateCustomerAddressArgs = {
  customerId: Scalars['ID']['input'];
  input: CreateAddressInput;
};


export type MutationCreateCustomerGroupArgs = {
  input: CreateCustomerGroupInput;
};


export type MutationCreateCustomerImpersonationCodeArgs = {
  customerId: Scalars['ID']['input'];
};


export type MutationCreateCustomerPoolArgs = {
  input: CreateCustomerPoolInput;
};


export type MutationCreateFacetArgs = {
  input: CreateFacetInput;
};


export type MutationCreateFacetValueArgs = {
  input: CreateFacetValueInput;
};


export type MutationCreateFacetValuesArgs = {
  input: Array<CreateFacetValueInput>;
};


export type MutationCreateListingArgs = {
  input: CreateListingInput;
};


export type MutationCreateMarketArgs = {
  input: CreateMarketInput;
};


export type MutationCreatePaymentMethodArgs = {
  input: CreatePaymentMethodInput;
};


export type MutationCreatePriceListArgs = {
  input: CreatePriceListInput;
};


export type MutationCreateProductArgs = {
  input: CreateProductInput;
};


export type MutationCreateProductOptionArgs = {
  input: CreateProductOptionInput;
};


export type MutationCreateProductOptionGroupArgs = {
  input: CreateProductOptionGroupInput;
};


export type MutationCreateProductVariantsArgs = {
  input: Array<CreateProductVariantInput>;
};


export type MutationCreatePromotionArgs = {
  input: CreatePromotionInput;
};


export type MutationCreateProvinceArgs = {
  input: CreateProvinceInput;
};


export type MutationCreateRoleArgs = {
  input: CreateRoleInput;
};


export type MutationCreateSalesChannelArgs = {
  input: CreateSalesChannelInput;
};


export type MutationCreateSellerArgs = {
  input: CreateSellerInput;
};


export type MutationCreateShippingMethodArgs = {
  input: CreateShippingMethodInput;
};


export type MutationCreateStockLocationArgs = {
  input: CreateStockLocationInput;
};


export type MutationCreateStoreArgs = {
  input: CreateStoreInput;
};


export type MutationCreateTagArgs = {
  input: CreateTagInput;
};


export type MutationCreateTaxCategoryArgs = {
  input: CreateTaxCategoryInput;
};


export type MutationCreateTaxRateArgs = {
  input: CreateTaxRateInput;
};


export type MutationCreateZoneArgs = {
  input: CreateZoneInput;
};


export type MutationDeleteAdministratorArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteAdministratorsArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteApiKeysArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteAssetArgs = {
  input: DeleteAssetInput;
};


export type MutationDeleteAssetsArgs = {
  input: DeleteAssetsInput;
};


export type MutationDeleteCollectionArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCollectionsArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteCountriesArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteCountryArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCustomerArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCustomerAddressArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCustomerGroupArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCustomerGroupsArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteCustomerNoteArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCustomerPoolArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCustomersArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteDraftOrderArgs = {
  orderId: Scalars['ID']['input'];
};


export type MutationDeleteFacetArgs = {
  force?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['ID']['input'];
};


export type MutationDeleteFacetValuesArgs = {
  force?: InputMaybe<Scalars['Boolean']['input']>;
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteFacetsArgs = {
  force?: InputMaybe<Scalars['Boolean']['input']>;
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteListingArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteMarketArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteOrderNoteArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeletePaymentMethodArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeletePaymentMethodsArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeletePriceListArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeletePriceListsArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteProductArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteProductOptionArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteProductOptionGroupArgs = {
  force?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['ID']['input'];
};


export type MutationDeleteProductOptionGroupsArgs = {
  force?: InputMaybe<Scalars['Boolean']['input']>;
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteProductVariantArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteProductVariantsArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteProductsArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeletePromotionArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeletePromotionsArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteProvinceArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteRoleArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteRolesArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteSalesChannelArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteSellerArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteSellersArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteShippingMethodArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteShippingMethodsArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteStockLocationArgs = {
  input: DeleteStockLocationInput;
};


export type MutationDeleteStockLocationsArgs = {
  input: Array<DeleteStockLocationInput>;
};


export type MutationDeleteStoreArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteTagArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteTaxCategoriesArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteTaxCategoryArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteTaxRateArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteTaxRatesArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDeleteZoneArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteZonesArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationDuplicateEntityArgs = {
  input: DuplicateEntityInput;
};


export type MutationEndCustomerImpersonationSessionArgs = {
  id: Scalars['ID']['input'];
};


export type MutationFlushBufferedJobsArgs = {
  bufferIds?: InputMaybe<Array<Scalars['String']['input']>>;
};


export type MutationImportProductsArgs = {
  csvFile: Scalars['Upload']['input'];
};


export type MutationLoginArgs = {
  password: Scalars['String']['input'];
  rememberMe?: InputMaybe<Scalars['Boolean']['input']>;
  username: Scalars['String']['input'];
};


export type MutationModifyOrderArgs = {
  input: ModifyOrderInput;
};


export type MutationMoveCollectionArgs = {
  input: MoveCollectionInput;
};


export type MutationRefundOrderArgs = {
  input: RefundOrderInput;
};


export type MutationReleaseStockReservationArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRemoveCouponCodeFromDraftOrderArgs = {
  couponCode: Scalars['String']['input'];
  orderId: Scalars['ID']['input'];
};


export type MutationRemoveCustomersFromGroupArgs = {
  customerGroupId: Scalars['ID']['input'];
  customerIds: Array<Scalars['ID']['input']>;
};


export type MutationRemoveDraftOrderLineArgs = {
  orderId: Scalars['ID']['input'];
  orderLineId: Scalars['ID']['input'];
};


export type MutationRemoveFromMarketAssortmentArgs = {
  input: MarketAssortmentInput;
};


export type MutationRemoveFromSalesChannelAssortmentArgs = {
  input: SalesChannelAssortmentInput;
};


export type MutationRemoveMembersFromZoneArgs = {
  memberIds: Array<Scalars['ID']['input']>;
  zoneId: Scalars['ID']['input'];
};


export type MutationRemoveOptionGroupFromProductArgs = {
  force?: InputMaybe<Scalars['Boolean']['input']>;
  optionGroupId: Scalars['ID']['input'];
  productId: Scalars['ID']['input'];
};


export type MutationRemoveRolesFromUserArgs = {
  input: RemoveRolesFromUserInput;
};


export type MutationRemoveSettledJobsArgs = {
  olderThan?: InputMaybe<Scalars['DateTime']['input']>;
  queueNames?: InputMaybe<Array<Scalars['String']['input']>>;
};


export type MutationRemoveStockLocationsFromStoresArgs = {
  input: StockLocationsToStoresInput;
};


export type MutationRequestCustomerPasswordResetArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRequestPasswordResetArgs = {
  emailAddress: Scalars['String']['input'];
};


export type MutationResendAdministratorInviteArgs = {
  administratorId: Scalars['ID']['input'];
};


export type MutationResetPasswordArgs = {
  password: Scalars['String']['input'];
  token: Scalars['String']['input'];
};


export type MutationRevokeAdministratorInviteArgs = {
  administratorId: Scalars['ID']['input'];
};


export type MutationRotateApiKeyArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRunScheduledTaskArgs = {
  id: Scalars['String']['input'];
};


export type MutationSavePriceListEntryChangesArgs = {
  input: PriceListEntryChangesInput;
};


export type MutationSetActiveAdministratorAvatarArgs = {
  file?: InputMaybe<Scalars['Upload']['input']>;
};


export type MutationSetCollectionsStoreListingArgs = {
  input: SetCollectionsStoreListingInput;
};


export type MutationSetCustomerForDraftOrderArgs = {
  customerId?: InputMaybe<Scalars['ID']['input']>;
  input?: InputMaybe<CreateCustomerInput>;
  orderId: Scalars['ID']['input'];
};


export type MutationSetDraftOrderBillingAddressArgs = {
  input: CreateAddressInput;
  orderId: Scalars['ID']['input'];
};


export type MutationSetDraftOrderCustomFieldsArgs = {
  input: UpdateOrderInput;
  orderId: Scalars['ID']['input'];
};


export type MutationSetDraftOrderMarketArgs = {
  marketId: Scalars['ID']['input'];
  orderId: Scalars['ID']['input'];
  removeUnpurchasable?: InputMaybe<Scalars['Boolean']['input']>;
};


export type MutationSetDraftOrderShippingAddressArgs = {
  input: CreateAddressInput;
  orderId: Scalars['ID']['input'];
};


export type MutationSetDraftOrderShippingMethodArgs = {
  orderId: Scalars['ID']['input'];
  shippingMethods: Array<ShippingMethodSelectionInput>;
};


export type MutationSetListingStatusArgs = {
  id: Scalars['ID']['input'];
  status: ListingStatus;
};


export type MutationSetListingStockArgs = {
  input: SetListingStockInput;
};


export type MutationSetOrderCustomFieldsArgs = {
  input: UpdateOrderInput;
};


export type MutationSetOrderCustomerArgs = {
  input: SetOrderCustomerInput;
};


export type MutationSetProductVariantsStoreListingArgs = {
  input: SetProductVariantsStoreListingInput;
};


export type MutationSetProductsStoreListingArgs = {
  input: SetProductsStoreListingInput;
};


export type MutationSetSettingsStoreValueArgs = {
  input: SettingsStoreInput;
};


export type MutationSetSettingsStoreValuesArgs = {
  inputs: Array<SettingsStoreInput>;
};


export type MutationSettlePaymentArgs = {
  id: Scalars['ID']['input'];
};


export type MutationSettleRefundArgs = {
  input: SettleRefundInput;
};


export type MutationTransitionFulfillmentToStateArgs = {
  id: Scalars['ID']['input'];
  state: Scalars['String']['input'];
};


export type MutationTransitionOrderToStateArgs = {
  id: Scalars['ID']['input'];
  state: Scalars['String']['input'];
};


export type MutationTransitionPaymentToStateArgs = {
  id: Scalars['ID']['input'];
  state: Scalars['String']['input'];
};


export type MutationUnsetDraftOrderBillingAddressArgs = {
  orderId: Scalars['ID']['input'];
};


export type MutationUnsetDraftOrderShippingAddressArgs = {
  orderId: Scalars['ID']['input'];
};


export type MutationUpdateActiveAdministratorArgs = {
  input: UpdateActiveAdministratorInput;
};


export type MutationUpdateAdministratorArgs = {
  input: UpdateAdministratorInput;
};


export type MutationUpdateApiKeyArgs = {
  input: UpdateApiKeyInput;
};


export type MutationUpdateAssetArgs = {
  input: UpdateAssetInput;
};


export type MutationUpdateCollectionArgs = {
  input: UpdateCollectionInput;
};


export type MutationUpdateCountryArgs = {
  input: UpdateCountryInput;
};


export type MutationUpdateCustomerArgs = {
  input: UpdateCustomerInput;
};


export type MutationUpdateCustomerAddressArgs = {
  input: UpdateAddressInput;
};


export type MutationUpdateCustomerGroupArgs = {
  input: UpdateCustomerGroupInput;
};


export type MutationUpdateCustomerNoteArgs = {
  input: UpdateCustomerNoteInput;
};


export type MutationUpdateCustomerPoolArgs = {
  input: UpdateCustomerPoolInput;
};


export type MutationUpdateFacetArgs = {
  input: UpdateFacetInput;
};


export type MutationUpdateFacetValueArgs = {
  input: UpdateFacetValueInput;
};


export type MutationUpdateFacetValuesArgs = {
  input: Array<UpdateFacetValueInput>;
};


export type MutationUpdateGlobalSettingsArgs = {
  input: UpdateGlobalSettingsInput;
};


export type MutationUpdateMarketArgs = {
  input: UpdateMarketInput;
};


export type MutationUpdateOrderNoteArgs = {
  input: UpdateOrderNoteInput;
};


export type MutationUpdatePaymentMethodArgs = {
  input: UpdatePaymentMethodInput;
};


export type MutationUpdatePriceListArgs = {
  input: UpdatePriceListInput;
};


export type MutationUpdateProductArgs = {
  input: UpdateProductInput;
};


export type MutationUpdateProductOptionArgs = {
  input: UpdateProductOptionInput;
};


export type MutationUpdateProductOptionGroupArgs = {
  input: UpdateProductOptionGroupInput;
};


export type MutationUpdateProductVariantArgs = {
  input: UpdateProductVariantInput;
};


export type MutationUpdateProductVariantsArgs = {
  input: Array<UpdateProductVariantInput>;
};


export type MutationUpdateProductsArgs = {
  input: Array<UpdateProductInput>;
};


export type MutationUpdatePromotionArgs = {
  input: UpdatePromotionInput;
};


export type MutationUpdateProvinceArgs = {
  input: UpdateProvinceInput;
};


export type MutationUpdateRoleArgs = {
  input: UpdateRoleInput;
};


export type MutationUpdateSalesChannelArgs = {
  input: UpdateSalesChannelInput;
};


export type MutationUpdateScheduledTaskArgs = {
  input: UpdateScheduledTaskInput;
};


export type MutationUpdateSellerArgs = {
  input: UpdateSellerInput;
};


export type MutationUpdateShippingMethodArgs = {
  input: UpdateShippingMethodInput;
};


export type MutationUpdateStockLocationArgs = {
  input: UpdateStockLocationInput;
};


export type MutationUpdateStoreArgs = {
  input: UpdateStoreInput;
};


export type MutationUpdateTagArgs = {
  input: UpdateTagInput;
};


export type MutationUpdateTaxCategoryArgs = {
  input: UpdateTaxCategoryInput;
};


export type MutationUpdateTaxRateArgs = {
  input: UpdateTaxRateInput;
};


export type MutationUpdateZoneArgs = {
  input: UpdateZoneInput;
};


export type MutationVerifyCustomerAccountArgs = {
  id: Scalars['ID']['input'];
  password?: InputMaybe<Scalars['String']['input']>;
};

export type NativeAuthInput = {
  password: Scalars['String']['input'];
  username: Scalars['String']['input'];
};

/** Returned when attempting an operation that relies on the NativeAuthStrategy, if that strategy is not configured. */
export type NativeAuthStrategyError = ErrorResult & {
  __typename?: 'NativeAuthStrategyError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type NativeAuthenticationResult = CurrentUser | InvalidCredentialsError | NativeAuthStrategyError;

/** Returned when attempting to set a negative OrderLine quantity. */
export type NegativeQuantityError = ErrorResult & {
  __typename?: 'NegativeQuantityError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/**
 * Returned when invoking a mutation which depends on there being an active Order on the
 * current session.
 */
export type NoActiveOrderError = ErrorResult & {
  __typename?: 'NoActiveOrderError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned when a call to modifyOrder fails to specify any changes */
export type NoChangesSpecifiedError = ErrorResult & {
  __typename?: 'NoChangesSpecifiedError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type Node = {
  id: Scalars['ID']['output'];
};

/**
 * Which check stops a ProductVariant from being bought. The Shop API gives a shopper a
 * NotPurchasableReason instead: only whether the variant is unavailable, has its price on request, or
 * is out of stock. Since 4.0.0
 */
export enum NotPurchasableCause {
  /** The assortment list of the request's Market names the ProductVariant or its Product */
  NOT_IN_MARKET = 'NOT_IN_MARKET',
  /** The assortment of the request's SalesChannel does not offer the ProductVariant */
  NOT_IN_SALES_CHANNEL = 'NOT_IN_SALES_CHANNEL',
  /** The ProductVariant or its Product is not enabled in the active Store, or the ProductVariant has no price in the active Store */
  NOT_LISTED = 'NOT_LISTED',
  /** A BuyerVisibilityStrategy hides the ProductVariant from the buyer. Since 4.0.0 */
  NOT_VISIBLE_TO_BUYER = 'NOT_VISIBLE_TO_BUYER',
  /** The ProductVariant tracks its inventory and has no saleable stock */
  OUT_OF_STOCK = 'OUT_OF_STOCK',
  /** The ProductVariant has a price in the active Store, but not in the active currency */
  PRICE_MISSING = 'PRICE_MISSING',
  /** The ProductVariantBuyerPriceStrategy gives no price for the buyer */
  PRICE_ON_REQUEST = 'PRICE_ON_REQUEST'
}

/** Returned if an attempting to refund an Order but neither items nor shipping refund was specified */
export type NothingToRefundError = ErrorResult & {
  __typename?: 'NothingToRefundError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Operators for filtering on a list of Number fields */
export type NumberListOperators = {
  inList: Scalars['Float']['input'];
};

/** Operators for filtering on a Int or Float field */
export type NumberOperators = {
  between?: InputMaybe<NumberRange>;
  eq?: InputMaybe<Scalars['Float']['input']>;
  gt?: InputMaybe<Scalars['Float']['input']>;
  gte?: InputMaybe<Scalars['Float']['input']>;
  isNull?: InputMaybe<Scalars['Boolean']['input']>;
  lt?: InputMaybe<Scalars['Float']['input']>;
  lte?: InputMaybe<Scalars['Float']['input']>;
};

export type NumberRange = {
  end: Scalars['Float']['input'];
  start: Scalars['Float']['input'];
};

/**
 * An offer of a ProductVariant in the active Store and Market: the shop's own, or a Seller's through
 * a LISTED Listing. Since 4.0.0
 */
export type Offer = {
  __typename?: 'Offer';
  /** The price for the active Customer at a quantity of 1. Null without an active User, and in the Admin API */
  buyerPrice?: Maybe<BuyerPrice>;
  /** The Listing of the offer. Null for a shop offer which the Store lists without a Listing row */
  listingId?: Maybe<Scalars['ID']['output']>;
  /** The catalog price without tax. Null when the offer has no price in the active Market */
  price?: Maybe<Scalars['Money']['output']>;
  /** The catalog price with tax. Null when the offer has no price in the active Market */
  priceWithTax?: Maybe<Scalars['Money']['output']>;
  /** Whether the offer can be bought. Buyer visibility is checked only with a `buyer`. Since 4.0.0 */
  purchasable: PurchasableStatus;
  seller?: Maybe<Seller>;
  /** The Seller of the offer. Null for the shop's own offer */
  sellerId?: Maybe<Scalars['ID']['output']>;
  /** The stock level of the offer's stock locations, as the StockDisplayStrategy gives it */
  stockLevel: Scalars['String']['output'];
};


/**
 * An offer of a ProductVariant in the active Store and Market: the shop's own, or a Seller's through
 * a LISTED Listing. Since 4.0.0
 */
export type OfferPurchasableArgs = {
  buyer?: InputMaybe<PurchasableBuyerInput>;
};

export type Order = Node & {
  __typename?: 'Order';
  /** An order is active as long as the payment process has not been completed */
  active: Scalars['Boolean']['output'];
  aggregateOrder?: Maybe<Order>;
  aggregateOrderId?: Maybe<Scalars['ID']['output']>;
  billingAddress?: Maybe<OrderAddress>;
  /** The charges on the OrderLines, such as deposits or eco fees */
  charges: Array<Charge>;
  /** A unique code for the Order */
  code: Scalars['String']['output'];
  /** An array of all coupon codes applied to the Order */
  couponCodes: Array<Scalars['String']['output']>;
  createdAt: Scalars['DateTime']['output'];
  currencyCode: CurrencyCode;
  customFields?: Maybe<Scalars['JSON']['output']>;
  customer?: Maybe<Customer>;
  discounts: Array<Discount>;
  fulfillments?: Maybe<Array<Fulfillment>>;
  history: HistoryEntryList;
  id: Scalars['ID']['output'];
  /** The kits on the Order. Their components are in `lines`. Since 4.0.0 */
  lineGroups: Array<OrderLineGroup>;
  lines: Array<OrderLine>;
  /**
   * The Market whose prices, currency and taxes the Order has. An Order with lines keeps its Market
   * when a request names another one. Null for an Order from before v4 which got no Market in the
   * upgrade. Since 4.0.0
   */
  market?: Maybe<Market>;
  marketId?: Maybe<Scalars['ID']['output']>;
  modifications: Array<OrderModification>;
  nextStates: Array<Scalars['String']['output']>;
  /**
   * The date & time that the Order was placed, i.e. the Customer
   * completed the checkout and the Order is no longer "active"
   */
  orderPlacedAt?: Maybe<Scalars['DateTime']['output']>;
  payments?: Maybe<Array<Payment>>;
  /**
   * What the last pricing run couldn't price, such as an item an external price service rejected,
   * or a rounding part over the limit. Empty when there were none.
   */
  pricingProblems: Array<OrderPricingProblem>;
  /**
   * `ESTIMATE` while the prices may still change, for example while an external price service is
   * unavailable, and `FINAL` once they are settled.
   */
  pricingStatus: OrderPricingStatus;
  /** Promotions applied to the order. Only gets populated after the payment process has completed. */
  promotions: Array<Promotion>;
  /**
   * The SalesChannel the Order was placed through. Needs ReadSettings or ReadSalesChannel in the
   * Order's Store, since a SalesChannel carries its token. Since 4.0.0
   */
  salesChannel?: Maybe<SalesChannel>;
  salesChannelId?: Maybe<Scalars['ID']['output']>;
  /** The Seller of a seller Order. Null for any other Order. Since 4.0.0 */
  seller?: Maybe<Seller>;
  /** The Seller of a seller Order, which holds the lines of that Seller split from its aggregate Order. Since 4.0.0 */
  sellerId?: Maybe<Scalars['ID']['output']>;
  sellerOrders?: Maybe<Array<Order>>;
  shipping: Scalars['Money']['output'];
  shippingAddress?: Maybe<OrderAddress>;
  shippingLines: Array<ShippingLine>;
  shippingWithTax: Scalars['Money']['output'];
  state: Scalars['String']['output'];
  /** The Store the Order belongs to. Since 4.0.0 */
  store?: Maybe<Store>;
  storeId?: Maybe<Scalars['ID']['output']>;
  /**
   * The subTotal is the total of all OrderLines in the Order. This figure also includes any Order-level
   * discounts which have been prorated (proportionally distributed) amongst the items of each OrderLine.
   * To get a total of all OrderLines which does not account for prorated discounts, use the
   * sum of `OrderLine.discountedLinePrice` values.
   *
   * It does not include the Surcharges: see `surchargeTotal`.
   */
  subTotal: Scalars['Money']['output'];
  /** Same as subTotal, but inclusive of tax */
  subTotalWithTax: Scalars['Money']['output'];
  /** The total of the Surcharges */
  surchargeTotal: Scalars['Money']['output'];
  /** Same as surchargeTotal, but inclusive of tax */
  surchargeTotalWithTax: Scalars['Money']['output'];
  /**
   * Surcharges are arbitrary modifications to the Order total which are neither
   * ProductVariants nor discounts resulting from applied Promotions. For example,
   * one-off discounts based on customer interaction, or surcharges based on payment
   * methods.
   */
  surcharges: Array<Surcharge>;
  /** A summary of the taxes being applied to this Order */
  taxSummary: Array<OrderTaxSummary>;
  /** Equal to subTotal plus surchargeTotal plus shipping */
  total: Scalars['Money']['output'];
  totalQuantity: Scalars['Int']['output'];
  /** The final payable amount. Equal to subTotalWithTax plus surchargeTotalWithTax plus shippingWithTax */
  totalWithTax: Scalars['Money']['output'];
  type: OrderType;
  updatedAt: Scalars['DateTime']['output'];
};


export type OrderHistoryArgs = {
  options?: InputMaybe<HistoryEntryListOptions>;
};

export type OrderAddress = {
  __typename?: 'OrderAddress';
  city?: Maybe<Scalars['String']['output']>;
  company?: Maybe<Scalars['String']['output']>;
  country?: Maybe<Scalars['String']['output']>;
  countryCode?: Maybe<Scalars['String']['output']>;
  customFields?: Maybe<Scalars['JSON']['output']>;
  fullName?: Maybe<Scalars['String']['output']>;
  phoneNumber?: Maybe<Scalars['String']['output']>;
  postalCode?: Maybe<Scalars['String']['output']>;
  province?: Maybe<Scalars['String']['output']>;
  streetLine1?: Maybe<Scalars['String']['output']>;
  streetLine2?: Maybe<Scalars['String']['output']>;
};

export type OrderFilterParameter = {
  _and?: InputMaybe<Array<OrderFilterParameter>>;
  _or?: InputMaybe<Array<OrderFilterParameter>>;
  /** An order is active as long as the payment process has not been completed */
  active?: InputMaybe<BooleanOperators>;
  aggregateOrderId?: InputMaybe<IdOperators>;
  /** A unique code for the Order */
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  currencyCode?: InputMaybe<StringOperators>;
  customerLastName?: InputMaybe<StringOperators>;
  id?: InputMaybe<IdOperators>;
  marketId?: InputMaybe<IdOperators>;
  /**
   * The date & time that the Order was placed, i.e. the Customer
   * completed the checkout and the Order is no longer "active"
   */
  orderPlacedAt?: InputMaybe<DateOperators>;
  /**
   * `ESTIMATE` while the prices may still change, for example while an external price service is
   * unavailable, and `FINAL` once they are settled.
   */
  pricingStatus?: InputMaybe<StringOperators>;
  salesChannelId?: InputMaybe<IdOperators>;
  /** The Seller of a seller Order, which holds the lines of that Seller split from its aggregate Order. Since 4.0.0 */
  sellerId?: InputMaybe<IdOperators>;
  shipping?: InputMaybe<NumberOperators>;
  shippingWithTax?: InputMaybe<NumberOperators>;
  state?: InputMaybe<StringOperators>;
  storeId?: InputMaybe<IdOperators>;
  /**
   * The subTotal is the total of all OrderLines in the Order. This figure also includes any Order-level
   * discounts which have been prorated (proportionally distributed) amongst the items of each OrderLine.
   * To get a total of all OrderLines which does not account for prorated discounts, use the
   * sum of `OrderLine.discountedLinePrice` values.
   *
   * It does not include the Surcharges: see `surchargeTotal`.
   */
  subTotal?: InputMaybe<NumberOperators>;
  /** Same as subTotal, but inclusive of tax */
  subTotalWithTax?: InputMaybe<NumberOperators>;
  /** The total of the Surcharges */
  surchargeTotal?: InputMaybe<NumberOperators>;
  /** Same as surchargeTotal, but inclusive of tax */
  surchargeTotalWithTax?: InputMaybe<NumberOperators>;
  /** Equal to subTotal plus surchargeTotal plus shipping */
  total?: InputMaybe<NumberOperators>;
  totalQuantity?: InputMaybe<NumberOperators>;
  /** The final payable amount. Equal to subTotalWithTax plus surchargeTotalWithTax plus shippingWithTax */
  totalWithTax?: InputMaybe<NumberOperators>;
  transactionId?: InputMaybe<StringOperators>;
  type?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

/** Returned when an order operation is rejected by an OrderInterceptor method. */
export type OrderInterceptorError = ErrorResult & {
  __typename?: 'OrderInterceptorError';
  errorCode: ErrorCode;
  interceptorError: Scalars['String']['output'];
  message: Scalars['String']['output'];
};

/** Returned when the maximum order size limit has been reached. */
export type OrderLimitError = ErrorResult & {
  __typename?: 'OrderLimitError';
  errorCode: ErrorCode;
  maxItems: Scalars['Int']['output'];
  message: Scalars['String']['output'];
};

export type OrderLine = Node & {
  __typename?: 'OrderLine';
  /**
   * The PriceList that the line's price comes from. A quote records the list that it names. Null
   * when the price comes from no list, such as a price that an outer layer replaced without naming
   * a list, or for a line priced before v4.0.
   */
  appliedPriceList?: Maybe<AppliedPriceList>;
  charges: Array<Charge>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  /**
   * Whether the customer may change the quantity of the line. Always true for a line that the
   * customer added.
   */
  customerCanChangeQuantity: Scalars['Boolean']['output'];
  /** Whether the customer may remove the line. Always true for a line that the customer added. */
  customerCanRemove: Scalars['Boolean']['output'];
  /** The price of the line including discounts, excluding tax */
  discountedLinePrice: Scalars['Money']['output'];
  /** The price of the line including discounts and tax */
  discountedLinePriceWithTax: Scalars['Money']['output'];
  /**
   * The price of a single unit including discounts, excluding tax.
   *
   * If Order-level discounts have been applied, this will not be the
   * actual taxable unit price (see `proratedUnitPrice`), but is generally the
   * correct price to display to customers to avoid confusion
   * about the internal handling of distributed Order-level discounts.
   */
  discountedUnitPrice: Scalars['Money']['output'];
  /** The price of a single unit including discounts and tax */
  discountedUnitPriceWithTax: Scalars['Money']['output'];
  discounts: Array<Discount>;
  featuredAsset?: Maybe<Asset>;
  fulfillmentLines?: Maybe<Array<FulfillmentLine>>;
  /** The kit which the line is a component of, or null for a line which is not part of a kit. Since 4.0.0 */
  group?: Maybe<OrderLineGroup>;
  /** For a line of a kit, the units of the component which one unit of the kit contains. Since 4.0.0 */
  groupQuantity?: Maybe<Scalars['Int']['output']>;
  id: Scalars['ID']['output'];
  /** The total price of the line excluding tax and discounts. */
  linePrice: Scalars['Money']['output'];
  /** The total price of the line including tax but excluding discounts. */
  linePriceWithTax: Scalars['Money']['output'];
  /** The total tax on this line */
  lineTax: Scalars['Money']['output'];
  /**
   * Why the line can't be bought, as found by the last check of the line, or null when it can. It is
   * not a live value: a change of stock or prices shows at the next check. A line with a reason stays
   * in the Order until it is removed, and blocks the checkout with an `OrderLinesNotPurchasableError`.
   * Since 4.0.0
   */
  notPurchasableReason?: Maybe<NotPurchasableCause>;
  order: Order;
  /** The quantity at the time the Order was placed */
  orderPlacedQuantity: Scalars['Int']['output'];
  /**
   * Identifies a line that the OrderPricingStrategy owns, such as a free gift. Null for a line that
   * the customer added.
   */
  pricingKey?: Maybe<Scalars['String']['output']>;
  productVariant: ProductVariant;
  /**
   * The actual line price, taking into account both item discounts _and_ prorated (proportionally-distributed)
   * Order-level discounts. This value is the true economic value of the OrderLine, and is used in tax
   * and refund calculations.
   */
  proratedLinePrice: Scalars['Money']['output'];
  /** The proratedLinePrice including tax */
  proratedLinePriceWithTax: Scalars['Money']['output'];
  /**
   * The actual unit price, taking into account both item discounts _and_ prorated (proportionally-distributed)
   * Order-level discounts. This value is the true economic value of the OrderItem, and is used in tax
   * and refund calculations.
   */
  proratedUnitPrice: Scalars['Money']['output'];
  /** The proratedUnitPrice including tax */
  proratedUnitPriceWithTax: Scalars['Money']['output'];
  /** The quantity of items purchased */
  quantity: Scalars['Int']['output'];
  /** The Seller whose offer the line is, or null for the shop's own offer. Since 4.0.0 */
  seller?: Maybe<Seller>;
  /** The ID of the Seller whose offer the line is, or null for the shop's own offer. Since 4.0.0 */
  sellerId?: Maybe<Scalars['ID']['output']>;
  /**
   * When the stock reservation of the line expires, or null when the line holds no active
   * reservation. Each change to the cart restarts the hold. Since 4.0.0
   */
  stockReservationExpiresAt?: Maybe<Scalars['DateTime']['output']>;
  /**
   * The units of the line which an active stock reservation holds. It can be less than the quantity:
   * the StockReservationStrategy may limit what one line reserves. Null when the line holds no active
   * reservation. Since 4.0.0
   */
  stockReservedQuantity?: Maybe<Scalars['Int']['output']>;
  taxLines: Array<TaxLine>;
  taxRate: Scalars['Float']['output'];
  /** The price of a single unit, excluding tax and discounts */
  unitPrice: Scalars['Money']['output'];
  /** Non-zero if the unitPrice has changed since it was initially added to Order */
  unitPriceChangeSinceAdded: Scalars['Money']['output'];
  /** The price of a single unit, including tax but excluding discounts */
  unitPriceWithTax: Scalars['Money']['output'];
  /** Non-zero if the unitPriceWithTax has changed since it was initially added to Order */
  unitPriceWithTaxChangeSinceAdded: Scalars['Money']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

/**
 * Returned when the customer tries to remove an OrderLine, or change its quantity, and the line
 * doesn't allow it. See `OrderLine.customerCanRemove` and `OrderLine.customerCanChangeQuantity`.
 * `removeAllOrderLines` doesn't return it: it keeps the lines that the customer may not remove.
 */
export type OrderLineChangeNotAllowedError = ErrorResult & {
  __typename?: 'OrderLineChangeNotAllowedError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  orderLineId: Scalars['ID']['output'];
};

/**
 * A kit on an Order. Each component of the kit is one OrderLine of the group. The name, sku and
 * featuredAsset are copies of the kit, as it was when the group was created. The prices are the sums
 * of the lines. Since 4.0.0
 */
export type OrderLineGroup = Node & {
  __typename?: 'OrderLineGroup';
  createdAt: Scalars['DateTime']['output'];
  discountedLinePrice: Scalars['Money']['output'];
  discountedLinePriceWithTax: Scalars['Money']['output'];
  featuredAsset?: Maybe<Asset>;
  id: Scalars['ID']['output'];
  linePrice: Scalars['Money']['output'];
  linePriceWithTax: Scalars['Money']['output'];
  lines: Array<OrderLine>;
  name: Scalars['String']['output'];
  productVariant: ProductVariant;
  proratedLinePrice: Scalars['Money']['output'];
  proratedLinePriceWithTax: Scalars['Money']['output'];
  /** The units of the kit */
  quantity: Scalars['Int']['output'];
  /** The Seller whose offer the kit is, or null for the shop's own offer */
  sellerId?: Maybe<Scalars['ID']['output']>;
  sku: Scalars['String']['output'];
  /** The price of one kit, excluding tax and discounts: the line price of each line for the units of one kit, rounded once. A fully cancelled line adds its unit price times its `groupQuantity` */
  unitPrice: Scalars['Money']['output'];
  /** The price of one kit, including tax but excluding discounts */
  unitPriceWithTax: Scalars['Money']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type OrderLineGroupInput = {
  orderLineGroupId: Scalars['ID']['input'];
  quantity: Scalars['Int']['input'];
};

export type OrderLineInput = {
  orderLineId: Scalars['ID']['input'];
  quantity: Scalars['Int']['input'];
};

/**
 * Returned when some lines of an Order can't be bought. `setOrderMarket` returns it for the lines that
 * can't be bought in the new Market, for example because they have no price in its currency, and
 * changes nothing; pass `removeUnpurchasable: true` to remove these lines and move the Order. The
 * transition to ArrangingPayment returns it for the lines that fail the check of the Order's lines
 * (see `OrderLine.notPurchasableReason`); remove them to check out. Since 4.0.0
 */
export type OrderLinesNotPurchasableError = ErrorResult & {
  __typename?: 'OrderLinesNotPurchasableError';
  errorCode: ErrorCode;
  lines: Array<UnpurchasableOrderLine>;
  message: Scalars['String']['output'];
};

export type OrderList = PaginatedList & {
  __typename?: 'OrderList';
  items: Array<Order>;
  totalItems: Scalars['Int']['output'];
};

export type OrderListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<OrderFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<OrderSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type OrderModification = Node & {
  __typename?: 'OrderModification';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  isSettled: Scalars['Boolean']['output'];
  lines: Array<OrderModificationLine>;
  note: Scalars['String']['output'];
  payment?: Maybe<Payment>;
  priceChange: Scalars['Money']['output'];
  refund?: Maybe<Refund>;
  surcharges?: Maybe<Array<Surcharge>>;
  updatedAt: Scalars['DateTime']['output'];
};

/** Returned when attempting to modify the contents of an Order that is not in the `AddingItems` state. */
export type OrderModificationError = ErrorResult & {
  __typename?: 'OrderModificationError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type OrderModificationLine = {
  __typename?: 'OrderModificationLine';
  modification: OrderModification;
  modificationId: Scalars['ID']['output'];
  orderLine: OrderLine;
  orderLineId: Scalars['ID']['output'];
  quantity: Scalars['Int']['output'];
};

/** Returned when attempting to modify the contents of an Order that is not in the `Modifying` state. */
export type OrderModificationStateError = ErrorResult & {
  __typename?: 'OrderModificationStateError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/**
 * Returned when a modification of a placed Order could only be priced as an estimate, for example
 * because an external price service rejected an item. Nothing is changed.
 */
export type OrderPricingEstimateError = ErrorResult & {
  __typename?: 'OrderPricingEstimateError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  /** The pricing problems of the modified Order. */
  problems: Array<OrderPricingProblem>;
};

/** A part of the Order that the last pricing run couldn't price, or a check of its result that failed. */
export type OrderPricingProblem = {
  __typename?: 'OrderPricingProblem';
  /** A machine-readable reason, such as `PRICING_UNAVAILABLE`, `ROUNDING_LIMIT_EXCEEDED` or `LINE_QUANTITY_LIMITED` */
  code: Scalars['String']['output'];
  /** A description of the problem, which may be shown to the customer */
  message: Scalars['String']['output'];
  /** Set when the problem is with one OrderLine */
  orderLineId?: Maybe<Scalars['ID']['output']>;
  /** Set when a chosen shipping option could not be priced */
  shippingLineId?: Maybe<Scalars['ID']['output']>;
};

export enum OrderPricingStatus {
  ESTIMATE = 'ESTIMATE',
  FINAL = 'FINAL'
}

export type OrderProcessState = {
  __typename?: 'OrderProcessState';
  name: Scalars['String']['output'];
  to: Array<Scalars['String']['output']>;
};

export type OrderSortParameter = {
  /** An order is active as long as the payment process has not been completed */
  active?: InputMaybe<SortOrder>;
  aggregateOrderId?: InputMaybe<SortOrder>;
  /** A unique code for the Order */
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  customerLastName?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  marketId?: InputMaybe<SortOrder>;
  /**
   * The date & time that the Order was placed, i.e. the Customer
   * completed the checkout and the Order is no longer "active"
   */
  orderPlacedAt?: InputMaybe<SortOrder>;
  salesChannelId?: InputMaybe<SortOrder>;
  /** The Seller of a seller Order, which holds the lines of that Seller split from its aggregate Order. Since 4.0.0 */
  sellerId?: InputMaybe<SortOrder>;
  shipping?: InputMaybe<SortOrder>;
  shippingWithTax?: InputMaybe<SortOrder>;
  state?: InputMaybe<SortOrder>;
  storeId?: InputMaybe<SortOrder>;
  /**
   * The subTotal is the total of all OrderLines in the Order. This figure also includes any Order-level
   * discounts which have been prorated (proportionally distributed) amongst the items of each OrderLine.
   * To get a total of all OrderLines which does not account for prorated discounts, use the
   * sum of `OrderLine.discountedLinePrice` values.
   *
   * It does not include the Surcharges: see `surchargeTotal`.
   */
  subTotal?: InputMaybe<SortOrder>;
  /** Same as subTotal, but inclusive of tax */
  subTotalWithTax?: InputMaybe<SortOrder>;
  /** The total of the Surcharges */
  surchargeTotal?: InputMaybe<SortOrder>;
  /** Same as surchargeTotal, but inclusive of tax */
  surchargeTotalWithTax?: InputMaybe<SortOrder>;
  /** Equal to subTotal plus surchargeTotal plus shipping */
  total?: InputMaybe<SortOrder>;
  totalQuantity?: InputMaybe<SortOrder>;
  /** The final payable amount. Equal to subTotalWithTax plus surchargeTotalWithTax plus shippingWithTax */
  totalWithTax?: InputMaybe<SortOrder>;
  transactionId?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

/** Returned if there is an error in transitioning the Order state */
export type OrderStateTransitionError = ErrorResult & {
  __typename?: 'OrderStateTransitionError';
  errorCode: ErrorCode;
  fromState: Scalars['String']['output'];
  message: Scalars['String']['output'];
  toState: Scalars['String']['output'];
  transitionError: Scalars['String']['output'];
};

/**
 * A summary of the taxes being applied to this order, grouped
 * by taxRate.
 */
export type OrderTaxSummary = {
  __typename?: 'OrderTaxSummary';
  /** The tax code of an ERP or tax engine, if it sets one */
  code?: Maybe<Scalars['String']['output']>;
  /** A description of this tax */
  description: Scalars['String']['output'];
  /** The total net price of OrderLines to which this taxRate applies */
  taxBase: Scalars['Money']['output'];
  /** The taxRate as a percentage */
  taxRate: Scalars['Float']['output'];
  /** The total tax being applied to the Order at this taxRate */
  taxTotal: Scalars['Money']['output'];
};

/**
 * Returned when a Surcharge that the operation adds would make the Order's total negative, for
 * example a voucher booked as a negative Surcharge that is larger than the Order. Nothing is changed.
 */
export type OrderTotalWouldBeNegativeError = ErrorResult & {
  __typename?: 'OrderTotalWouldBeNegativeError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  /** The totalWithTax that the Order would have with the Surcharge. */
  totalWithTax: Scalars['Money']['output'];
};

export enum OrderType {
  Aggregate = 'Aggregate',
  Regular = 'Regular',
  Seller = 'Seller'
}

/**
 * The owner of an entity.
 *
 * Since 4.0.0
 */
export type Owner = {
  __typename?: 'Owner';
  kind: OwnerKind;
  /** The id of the owning Seller, when `kind` is `SELLER` */
  sellerId?: Maybe<Scalars['ID']['output']>;
  /** The id of the owning Store, when `kind` is `STORE` */
  storeId?: Maybe<Scalars['ID']['output']>;
};

/**
 * The owner of an entity being created. When it is not given, the owner comes from the context:
 * global in a global context, and the active Store otherwise. Any other owner needs a global admin.
 *
 * Since 4.0.0
 */
export type OwnerInput = {
  kind: OwnerKind;
  /** Required when `kind` is `SELLER` */
  sellerId?: InputMaybe<Scalars['ID']['input']>;
  /** Required when `kind` is `STORE` */
  storeId?: InputMaybe<Scalars['ID']['input']>;
};

/**
 * Global, a Store or a Seller: the kind of an owner, a role assignment scope, or a permission scope.
 * The owner of an entity decides who may edit the entity's base data.
 *
 * Since 4.0.0
 */
export enum OwnerKind {
  /** Global. Only a global admin may edit an entity with a global owner. */
  GLOBAL = 'GLOBAL',
  /** A Seller. An admin of the Seller, or a global admin, may edit an entity which the Seller owns. */
  SELLER = 'SELLER',
  /** A Store. An admin of the Store, or a global admin, may edit an entity which the Store owns. */
  STORE = 'STORE'
}

export type PaginatedList = {
  items: Array<Node>;
  totalItems: Scalars['Int']['output'];
};

/** Returned when attempting to verify a customer account with a password, when a password has already been set. */
export type PasswordAlreadySetError = ErrorResult & {
  __typename?: 'PasswordAlreadySetError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/**
 * Returned if the token used to reset an Administrator's password is valid, but has
 * expired according to the `verificationTokenDuration` setting in the AuthOptions.
 */
export type PasswordResetTokenExpiredError = ErrorResult & {
  __typename?: 'PasswordResetTokenExpiredError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/**
 * Returned if the token used to reset an Administrator's password is either
 * invalid or does not match any expected tokens.
 */
export type PasswordResetTokenInvalidError = ErrorResult & {
  __typename?: 'PasswordResetTokenInvalidError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned when attempting to register or verify a customer account where the given password fails password validation. */
export type PasswordValidationError = ErrorResult & {
  __typename?: 'PasswordValidationError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  validationErrorMessage: Scalars['String']['output'];
};

export type Payment = Node & {
  __typename?: 'Payment';
  amount: Scalars['Money']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  errorMessage?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  metadata?: Maybe<Scalars['JSON']['output']>;
  method: Scalars['String']['output'];
  nextStates: Array<Scalars['String']['output']>;
  refunds: Array<Refund>;
  state: Scalars['String']['output'];
  transactionId?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['DateTime']['output'];
};

export type PaymentMethod = Node & {
  __typename?: 'PaymentMethod';
  checker?: Maybe<ConfigurableOperation>;
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  enabled: Scalars['Boolean']['output'];
  handler: ConfigurableOperation;
  id: Scalars['ID']['output'];
  /** The Markets in which the method is offered. Empty means every Market of its Store. Since 4.0.0 */
  markets: Array<Market>;
  name: Scalars['String']['output'];
  /** The Store which owns the PaymentMethod. Since 4.0.0 */
  owner?: Maybe<Owner>;
  /**
   * The SalesChannels through which the method is offered. Empty means every SalesChannel of its
   * Store. Since 4.0.0
   */
  salesChannels: Array<SalesChannel>;
  translations: Array<PaymentMethodTranslation>;
  updatedAt: Scalars['DateTime']['output'];
};

export type PaymentMethodFilterParameter = {
  _and?: InputMaybe<Array<PaymentMethodFilterParameter>>;
  _or?: InputMaybe<Array<PaymentMethodFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  description?: InputMaybe<StringOperators>;
  enabled?: InputMaybe<BooleanOperators>;
  id?: InputMaybe<IdOperators>;
  name?: InputMaybe<StringOperators>;
  ownerSellerId?: InputMaybe<IdOperators>;
  ownerStoreId?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type PaymentMethodList = PaginatedList & {
  __typename?: 'PaymentMethodList';
  items: Array<PaymentMethod>;
  totalItems: Scalars['Int']['output'];
};

export type PaymentMethodListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<PaymentMethodFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<PaymentMethodSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

/**
 * Returned when a call to modifyOrder fails to include a paymentMethod even
 * though the price has increased as a result of the changes.
 */
export type PaymentMethodMissingError = ErrorResult & {
  __typename?: 'PaymentMethodMissingError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type PaymentMethodQuote = {
  __typename?: 'PaymentMethodQuote';
  code: Scalars['String']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  eligibilityMessage?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  isEligible: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
};

export type PaymentMethodSortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  description?: InputMaybe<SortOrder>;
  enabled?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type PaymentMethodTranslation = {
  __typename?: 'PaymentMethodTranslation';
  createdAt: Scalars['DateTime']['output'];
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type PaymentMethodTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

/** Returned if an attempting to refund a Payment against OrderLines from a different Order */
export type PaymentOrderMismatchError = ErrorResult & {
  __typename?: 'PaymentOrderMismatchError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned when there is an error in transitioning the Payment state */
export type PaymentStateTransitionError = ErrorResult & {
  __typename?: 'PaymentStateTransitionError';
  errorCode: ErrorCode;
  fromState: Scalars['String']['output'];
  message: Scalars['String']['output'];
  toState: Scalars['String']['output'];
  transitionError: Scalars['String']['output'];
};

/**
 * @description
 * Permissions for administrators and customers. Used to control access to
 * GraphQL resolvers via the {@link Allow} decorator.
 *
 * ## Understanding Permission.Owner
 *
 * `Permission.Owner` is a special permission which is used in some Vendure resolvers to indicate that that resolver should only
 * be accessible to the "owner" of that resource.
 *
 * For example, the Shop API `activeCustomer` query resolver should only return the Customer object for the "owner" of that Customer, i.e.
 * based on the activeUserId of the current session. As a result, the resolver code looks like this:
 *
 * @example
 * ```TypeScript
 * \@Query()
 * \@Allow(Permission.Owner)
 * async activeCustomer(\@Ctx() ctx: RequestContext): Promise<Customer | undefined> {
 *   const userId = ctx.activeUserId;
 *   if (userId) {
 *     return this.customerService.findOneByUserId(ctx, userId);
 *   }
 * }
 * ```
 *
 * Here we can see that the "ownership" must be enforced by custom logic inside the resolver. Since "ownership" cannot be defined generally
 * nor statically encoded at build-time, any resolvers using `Permission.Owner` **must** include logic to enforce that only the owner
 * of the resource has access. If not, then it is the equivalent of using `Permission.Public`.
 *
 *
 * @docsCategory common
 */
export enum Permission {
  /** Grants permission to approve the Listings of Sellers in a Store */
  ApproveListing = 'ApproveListing',
  /** Authenticated means simply that the user is logged in */
  Authenticated = 'Authenticated',
  /** Grants permission to create Administrator */
  CreateAdministrator = 'CreateAdministrator',
  /** Grants permission to create ApiKey */
  CreateApiKey = 'CreateApiKey',
  /** Grants permission to create Asset */
  CreateAsset = 'CreateAsset',
  /** Grants permission to create Products, Facets, Assets, Collections */
  CreateCatalog = 'CreateCatalog',
  /** Grants permission to create Collection */
  CreateCollection = 'CreateCollection',
  /** Grants permission to create Country */
  CreateCountry = 'CreateCountry',
  /** Grants permission to create Customer */
  CreateCustomer = 'CreateCustomer',
  /** Grants permission to create CustomerGroup */
  CreateCustomerGroup = 'CreateCustomerGroup',
  /** Grants permission to create CustomerPool */
  CreateCustomerPool = 'CreateCustomerPool',
  /** Grants permission to create Facet */
  CreateFacet = 'CreateFacet',
  /** Grants permission to create Listing */
  CreateListing = 'CreateListing',
  /** Grants permission to create Market */
  CreateMarket = 'CreateMarket',
  /** Grants permission to create Order */
  CreateOrder = 'CreateOrder',
  /** Grants permission to create PaymentMethod */
  CreatePaymentMethod = 'CreatePaymentMethod',
  /** Grants permission to create PriceList */
  CreatePriceList = 'CreatePriceList',
  /** Grants permission to create Product */
  CreateProduct = 'CreateProduct',
  /** Grants permission to create Promotion */
  CreatePromotion = 'CreatePromotion',
  /** Grants permission to create Role */
  CreateRole = 'CreateRole',
  /** Grants permission to create SalesChannel */
  CreateSalesChannel = 'CreateSalesChannel',
  /** Grants permission to create Seller */
  CreateSeller = 'CreateSeller',
  /** Grants permission to create PaymentMethods, ShippingMethods, TaxCategories, TaxRates, Zones, Countries, System & GlobalSettings */
  CreateSettings = 'CreateSettings',
  /** Grants permission to create ShippingMethod */
  CreateShippingMethod = 'CreateShippingMethod',
  /** Grants permission to create StockLocation */
  CreateStockLocation = 'CreateStockLocation',
  /** Grants permission to create Store */
  CreateStore = 'CreateStore',
  /** Grants permission to create System */
  CreateSystem = 'CreateSystem',
  /** Grants permission to create Tag */
  CreateTag = 'CreateTag',
  /** Grants permission to create TaxCategory */
  CreateTaxCategory = 'CreateTaxCategory',
  /** Grants permission to create TaxRate */
  CreateTaxRate = 'CreateTaxRate',
  /** Grants permission to create Zone */
  CreateZone = 'CreateZone',
  /** Grants permission to delete Administrator */
  DeleteAdministrator = 'DeleteAdministrator',
  /** Grants permission to delete ApiKey */
  DeleteApiKey = 'DeleteApiKey',
  /** Grants permission to delete Asset */
  DeleteAsset = 'DeleteAsset',
  /** Grants permission to delete Products, Facets, Assets, Collections */
  DeleteCatalog = 'DeleteCatalog',
  /** Grants permission to delete Collection */
  DeleteCollection = 'DeleteCollection',
  /** Grants permission to delete Country */
  DeleteCountry = 'DeleteCountry',
  /** Grants permission to delete Customer */
  DeleteCustomer = 'DeleteCustomer',
  /** Grants permission to delete CustomerGroup */
  DeleteCustomerGroup = 'DeleteCustomerGroup',
  /** Grants permission to delete CustomerPool */
  DeleteCustomerPool = 'DeleteCustomerPool',
  /** Grants permission to delete Facet */
  DeleteFacet = 'DeleteFacet',
  /** Grants permission to delete Listing */
  DeleteListing = 'DeleteListing',
  /** Grants permission to delete Market */
  DeleteMarket = 'DeleteMarket',
  /** Grants permission to delete Order */
  DeleteOrder = 'DeleteOrder',
  /** Grants permission to delete PaymentMethod */
  DeletePaymentMethod = 'DeletePaymentMethod',
  /** Grants permission to delete PriceList */
  DeletePriceList = 'DeletePriceList',
  /** Grants permission to delete Product */
  DeleteProduct = 'DeleteProduct',
  /** Grants permission to delete Promotion */
  DeletePromotion = 'DeletePromotion',
  /** Grants permission to delete Role */
  DeleteRole = 'DeleteRole',
  /** Grants permission to delete SalesChannel */
  DeleteSalesChannel = 'DeleteSalesChannel',
  /** Grants permission to delete Seller */
  DeleteSeller = 'DeleteSeller',
  /** Grants permission to delete PaymentMethods, ShippingMethods, TaxCategories, TaxRates, Zones, Countries, System & GlobalSettings */
  DeleteSettings = 'DeleteSettings',
  /** Grants permission to delete ShippingMethod */
  DeleteShippingMethod = 'DeleteShippingMethod',
  /** Grants permission to delete StockLocation */
  DeleteStockLocation = 'DeleteStockLocation',
  /** Grants permission to delete Store */
  DeleteStore = 'DeleteStore',
  /** Grants permission to delete System */
  DeleteSystem = 'DeleteSystem',
  /** Grants permission to delete Tag */
  DeleteTag = 'DeleteTag',
  /** Grants permission to delete TaxCategory */
  DeleteTaxCategory = 'DeleteTaxCategory',
  /** Grants permission to delete TaxRate */
  DeleteTaxRate = 'DeleteTaxRate',
  /** Grants permission to delete Zone */
  DeleteZone = 'DeleteZone',
  /** Grants permission to log in to the storefront as a Customer, and to list and end those sessions */
  ImpersonateCustomer = 'ImpersonateCustomer',
  /** Owner means the user owns this entity, e.g. a Customer's own Order */
  Owner = 'Owner',
  /** Public means any unauthenticated user may perform the operation */
  Public = 'Public',
  /** Grants permission to read Administrator */
  ReadAdministrator = 'ReadAdministrator',
  /** Grants permission to read ApiKey */
  ReadApiKey = 'ReadApiKey',
  /** Grants permission to read Asset */
  ReadAsset = 'ReadAsset',
  /** Grants permission to read Products, Facets, Assets, Collections */
  ReadCatalog = 'ReadCatalog',
  /** Grants permission to read Collection */
  ReadCollection = 'ReadCollection',
  /** Grants permission to read Country */
  ReadCountry = 'ReadCountry',
  /** Grants permission to read Customer */
  ReadCustomer = 'ReadCustomer',
  /** Grants permission to read CustomerGroup */
  ReadCustomerGroup = 'ReadCustomerGroup',
  /** Grants permission to read CustomerPool */
  ReadCustomerPool = 'ReadCustomerPool',
  /** Grants permission to read Facet */
  ReadFacet = 'ReadFacet',
  /** Grants permission to read Listing */
  ReadListing = 'ReadListing',
  /** Grants permission to read Market */
  ReadMarket = 'ReadMarket',
  /** Grants permission to read Order */
  ReadOrder = 'ReadOrder',
  /** Grants permission to read PaymentMethod */
  ReadPaymentMethod = 'ReadPaymentMethod',
  /** Grants permission to read every Customer of the CustomerPool of the active Store, not only those linked to the Store */
  ReadPoolCustomers = 'ReadPoolCustomers',
  /** Grants permission to read PriceList */
  ReadPriceList = 'ReadPriceList',
  /** Grants permission to read Product */
  ReadProduct = 'ReadProduct',
  /** Grants permission to read Promotion */
  ReadPromotion = 'ReadPromotion',
  /** Grants permission to read Role */
  ReadRole = 'ReadRole',
  /** Grants permission to read SalesChannel */
  ReadSalesChannel = 'ReadSalesChannel',
  /** Grants permission to read the decrypted value of custom fields and config args marked as `secret` */
  ReadSecret = 'ReadSecret',
  /** Grants permission to read Seller */
  ReadSeller = 'ReadSeller',
  /** Grants permission to read PaymentMethods, ShippingMethods, TaxCategories, TaxRates, Zones, Countries, System & GlobalSettings */
  ReadSettings = 'ReadSettings',
  /** Grants permission to read ShippingMethod */
  ReadShippingMethod = 'ReadShippingMethod',
  /** Grants permission to read StockLocation */
  ReadStockLocation = 'ReadStockLocation',
  /** Grants permission to read Store */
  ReadStore = 'ReadStore',
  /** Grants permission to read System */
  ReadSystem = 'ReadSystem',
  /** Grants permission to read Tag */
  ReadTag = 'ReadTag',
  /** Grants permission to read TaxCategory */
  ReadTaxCategory = 'ReadTaxCategory',
  /** Grants permission to read TaxRate */
  ReadTaxRate = 'ReadTaxRate',
  /** Grants permission to read Zone */
  ReadZone = 'ReadZone',
  /** SuperAdmin has unrestricted access to all operations */
  SuperAdmin = 'SuperAdmin',
  /** Grants permission to update Administrator */
  UpdateAdministrator = 'UpdateAdministrator',
  /** Grants permission to update ApiKey */
  UpdateApiKey = 'UpdateApiKey',
  /** Grants permission to update Asset */
  UpdateAsset = 'UpdateAsset',
  /** Grants permission to update Products, Facets, Assets, Collections */
  UpdateCatalog = 'UpdateCatalog',
  /** Grants permission to update Collection */
  UpdateCollection = 'UpdateCollection',
  /** Grants permission to update Country */
  UpdateCountry = 'UpdateCountry',
  /** Grants permission to update Customer */
  UpdateCustomer = 'UpdateCustomer',
  /** Grants permission to update CustomerGroup */
  UpdateCustomerGroup = 'UpdateCustomerGroup',
  /** Grants permission to update CustomerPool */
  UpdateCustomerPool = 'UpdateCustomerPool',
  /** Grants permission to update Facet */
  UpdateFacet = 'UpdateFacet',
  /** Grants permission to update GlobalSettings */
  UpdateGlobalSettings = 'UpdateGlobalSettings',
  /** Grants permission to update Listing */
  UpdateListing = 'UpdateListing',
  /** Grants permission to update Market */
  UpdateMarket = 'UpdateMarket',
  /** Grants permission to update Order */
  UpdateOrder = 'UpdateOrder',
  /** Grants permission to update PaymentMethod */
  UpdatePaymentMethod = 'UpdatePaymentMethod',
  /** Grants permission to change the email address of a Customer who is also linked to another Store of the pool */
  UpdatePoolCustomers = 'UpdatePoolCustomers',
  /** Grants permission to update PriceList */
  UpdatePriceList = 'UpdatePriceList',
  /** Grants permission to update Product */
  UpdateProduct = 'UpdateProduct',
  /** Grants permission to update Promotion */
  UpdatePromotion = 'UpdatePromotion',
  /** Grants permission to update Role */
  UpdateRole = 'UpdateRole',
  /** Grants permission to update SalesChannel */
  UpdateSalesChannel = 'UpdateSalesChannel',
  /** Grants permission to update Seller */
  UpdateSeller = 'UpdateSeller',
  /** Grants permission to update PaymentMethods, ShippingMethods, TaxCategories, TaxRates, Zones, Countries, System & GlobalSettings */
  UpdateSettings = 'UpdateSettings',
  /** Grants permission to update ShippingMethod */
  UpdateShippingMethod = 'UpdateShippingMethod',
  /** Grants permission to update StockLocation */
  UpdateStockLocation = 'UpdateStockLocation',
  /** Grants permission to update Store */
  UpdateStore = 'UpdateStore',
  /** Grants permission to update System */
  UpdateSystem = 'UpdateSystem',
  /** Grants permission to update Tag */
  UpdateTag = 'UpdateTag',
  /** Grants permission to update TaxCategory */
  UpdateTaxCategory = 'UpdateTaxCategory',
  /** Grants permission to update TaxRate */
  UpdateTaxRate = 'UpdateTaxRate',
  /** Grants permission to update Zone */
  UpdateZone = 'UpdateZone'
}

export type PermissionDefinition = {
  __typename?: 'PermissionDefinition';
  assignable: Scalars['Boolean']['output'];
  description: Scalars['String']['output'];
  name: Scalars['String']['output'];
  /**
   * The scopes at which the permission applies. A Store or Seller assignment grants it only
   * if its scope is listed. A global assignment always grants it.
   *
   * Since 4.0.0
   */
  scopes: Array<OwnerKind>;
};

export type PreviewCollectionVariantsInput = {
  filters: Array<ConfigurableOperationInput>;
  inheritFilters: Scalars['Boolean']['input'];
  parentId?: InputMaybe<Scalars['ID']['input']>;
};

/** Money added to or taken off a part of the Order. Discount and Charge implement it. */
export type PriceAdjustment = {
  adjustmentSource: Scalars['String']['output'];
  amount: Scalars['Money']['output'];
  amountWithTax: Scalars['Money']['output'];
  description: Scalars['String']['output'];
};

/**
 * A list of prices for ProductVariants in one currency. See the PriceList entity.
 *
 * Since 4.0.0
 */
export type PriceList = Node & {
  __typename?: 'PriceList';
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  currencyCode: CurrencyCode;
  customFields?: Maybe<Scalars['JSON']['output']>;
  enabled: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  /** True for the base list of its owner and currency */
  isBase: Scalars['Boolean']['output'];
  marketIds: Array<Scalars['ID']['output']>;
  /** The Markets the list applies in. Empty means every Market of its currency within its owner's reach. */
  markets: Array<Market>;
  name: Scalars['String']['output'];
  /** The owner of the list */
  owner?: Maybe<Owner>;
  /** A percentage applied to the base price of every variant without an entry. A positive number is a discount. */
  percentageAdjustment?: Maybe<Scalars['Float']['output']>;
  /** Whether the amounts include tax. Null means the Market's setting applies. */
  pricesIncludeTax?: Maybe<Scalars['Boolean']['output']>;
  priority: Scalars['Int']['output'];
  targets: Array<PriceListTarget>;
  updatedAt: Scalars['DateTime']['output'];
  validFrom?: Maybe<Scalars['DateTime']['output']>;
  validUntil?: Maybe<Scalars['DateTime']['output']>;
};

/** Since 4.0.0 */
export type PriceListEntry = Node & {
  __typename?: 'PriceListEntry';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  minQuantity: Scalars['Int']['output'];
  /** The discount of a PERCENTAGE_DISCOUNT entry: 20 is 20% off the base price */
  percentage?: Maybe<Scalars['Float']['output']>;
  /** The price of a FIXED_PRICE entry */
  price?: Maybe<Scalars['Money']['output']>;
  /** The list of the entry. Since 4.0.0 */
  priceList?: Maybe<PriceList>;
  priceListId: Scalars['ID']['output'];
  productVariant?: Maybe<ProductVariant>;
  productVariantId: Scalars['ID']['output'];
  type: PriceListEntryType;
  updatedAt: Scalars['DateTime']['output'];
};

/**
 * A change which cannot be saved. `index` is the position of the change in `upserts` or `removals`.
 * The changes of a request fail one by one, so a request returns a list of these rather than an
 * ErrorResult.
 *
 * Since 4.0.0
 */
export type PriceListEntryChangeFailure = {
  __typename?: 'PriceListEntryChangeFailure';
  code: PriceListEntryChangeFailureCode;
  index: Scalars['Int']['output'];
  kind: PriceListEntryChangeKind;
  message: Scalars['String']['output'];
  minQuantity: Scalars['Int']['output'];
  priceListId: Scalars['ID']['output'];
  productVariantId: Scalars['ID']['output'];
};

/**
 * Why a change to a PriceListEntry cannot be saved.
 *
 * Since 4.0.0
 */
export enum PriceListEntryChangeFailureCode {
  /** Another change of the request changes the same entry */
  DUPLICATE_CHANGE = 'DUPLICATE_CHANGE',
  /** The entry's updatedAt, type, price or percentage differs from what was read */
  ENTRY_CHANGED = 'ENTRY_CHANGED',
  /**
   * No entry was expected, but the list has one. A change which states no entry gets it only if
   * other saves created the entry twice while this save ran.
   */
  ENTRY_EXISTS = 'ENTRY_EXISTS',
  /** The list has no entry, but the change expected one or removes one */
  ENTRY_MISSING = 'ENTRY_MISSING',
  /** The entry was removed and created again after it was read */
  ENTRY_REPLACED = 'ENTRY_REPLACED',
  /** The entry breaks a rule of its list, or one of its custom fields is invalid */
  INVALID_ENTRY = 'INVALID_ENTRY',
  /** The expectation does not give exactly the fields its `exists` needs, or a removal expects no entry */
  INVALID_EXPECTATION = 'INVALID_EXPECTATION',
  /** The list's owner cannot price the variant */
  VARIANT_NOT_ALLOWED = 'VARIANT_NOT_ALLOWED'
}

/** Since 4.0.0 */
export enum PriceListEntryChangeKind {
  REMOVAL = 'REMOVAL',
  UPSERT = 'UPSERT'
}

/**
 * Changes to the entries of one or more PriceLists. An entry is identified by its list, variant and
 * `minQuantity`, and each entry may be changed once. At most 50 changes in total.
 *
 * Since 4.0.0
 */
export type PriceListEntryChangesInput = {
  removals?: InputMaybe<Array<PriceListEntryRemovalChangeInput>>;
  upserts?: InputMaybe<Array<PriceListEntryUpsertChangeInput>>;
};

/** Since 4.0.0 */
export type PriceListEntryChangesResult = {
  __typename?: 'PriceListEntryChangesResult';
  /** The saved entries, in the order of the upserts. Empty if nothing was saved. */
  entries: Array<PriceListEntry>;
  failures: Array<PriceListEntryChangeFailure>;
  /** True if every change was saved. False if none was, because of the failures. */
  saved: Scalars['Boolean']['output'];
};

/** Since 4.0.0 */
export type PriceListEntryChangesValidation = {
  __typename?: 'PriceListEntryChangesValidation';
  failures: Array<PriceListEntryChangeFailure>;
  /** True if no change fails */
  valid: Scalars['Boolean']['output'];
};

/**
 * The entry which a change is based on, as it was read. `exists` is false if the list had no entry for
 * the variant and `minQuantity`, and the other fields are left out. Otherwise they are those of the
 * entry: `id`, `updatedAt`, `type`, and `price` for a `FIXED_PRICE` entry or `percentage` for a
 * `PERCENTAGE_DISCOUNT` entry.
 *
 * The values are compared too, because some databases store `updatedAt` in whole seconds, so two
 * writes in the same second can leave it unchanged.
 *
 * Since 4.0.0
 */
export type PriceListEntryExpectationInput = {
  exists: Scalars['Boolean']['input'];
  id?: InputMaybe<Scalars['ID']['input']>;
  percentage?: InputMaybe<Scalars['Float']['input']>;
  price?: InputMaybe<Scalars['Money']['input']>;
  type?: InputMaybe<PriceListEntryType>;
  /**
   * Compared in milliseconds. On MySQL, MariaDB and SQLite a write may store it in whole seconds, so
   * a change to custom fields alone in the same second as the read is not detected.
   */
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
};

export type PriceListEntryFilterParameter = {
  _and?: InputMaybe<Array<PriceListEntryFilterParameter>>;
  _or?: InputMaybe<Array<PriceListEntryFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  minQuantity?: InputMaybe<NumberOperators>;
  /** The discount of a PERCENTAGE_DISCOUNT entry: 20 is 20% off the base price */
  percentage?: InputMaybe<NumberOperators>;
  /** The price of a FIXED_PRICE entry */
  price?: InputMaybe<NumberOperators>;
  priceListId?: InputMaybe<IdOperators>;
  productVariantId?: InputMaybe<IdOperators>;
  type?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type PriceListEntryList = PaginatedList & {
  __typename?: 'PriceListEntryList';
  items: Array<PriceListEntry>;
  totalItems: Scalars['Int']['output'];
};

export type PriceListEntryListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<PriceListEntryFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<PriceListEntrySortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

/**
 * Removes an existing entry. It fails with ENTRY_MISSING if the list has none.
 *
 * Since 4.0.0
 */
export type PriceListEntryRemovalChangeInput = {
  /**
   * The entry which the change is based on. Without it, the change removes whichever entry the list
   * has. A buyer price preview ignores it.
   */
  expected?: InputMaybe<PriceListEntryExpectationInput>;
  minQuantity?: Scalars['Int']['input'];
  priceListId: Scalars['ID']['input'];
  productVariantId: Scalars['ID']['input'];
};

export type PriceListEntrySortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  minQuantity?: InputMaybe<SortOrder>;
  /** The discount of a PERCENTAGE_DISCOUNT entry: 20 is 20% off the base price */
  percentage?: InputMaybe<SortOrder>;
  /** The price of a FIXED_PRICE entry */
  price?: InputMaybe<SortOrder>;
  priceListId?: InputMaybe<SortOrder>;
  productVariantId?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

/**
 * The type of a PriceListEntry.
 *
 * Since 4.0.0
 */
export enum PriceListEntryType {
  /** The entry's `price` is the variant's price */
  FIXED_PRICE = 'FIXED_PRICE',
  /** The entry's `percentage` is taken off the variant's base price */
  PERCENTAGE_DISCOUNT = 'PERCENTAGE_DISCOUNT'
}

/**
 * Creates or replaces an entry. Custom fields which the entry leaves out keep their values.
 *
 * Since 4.0.0
 */
export type PriceListEntryUpsertChangeInput = {
  entry: CreatePriceListEntryInput;
  /**
   * The entry which the change is based on. Without it, the change creates the entry or replaces
   * whichever entry the list has. A buyer price preview ignores it.
   */
  expected?: InputMaybe<PriceListEntryExpectationInput>;
  priceListId: Scalars['ID']['input'];
};

export type PriceListFilterParameter = {
  _and?: InputMaybe<Array<PriceListFilterParameter>>;
  _or?: InputMaybe<Array<PriceListFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  currencyCode?: InputMaybe<StringOperators>;
  enabled?: InputMaybe<BooleanOperators>;
  id?: InputMaybe<IdOperators>;
  /** True for the base list of its owner and currency */
  isBase?: InputMaybe<BooleanOperators>;
  name?: InputMaybe<StringOperators>;
  /** A percentage applied to the base price of every variant without an entry. A positive number is a discount. */
  percentageAdjustment?: InputMaybe<NumberOperators>;
  /** Whether the amounts include tax. Null means the Market's setting applies. */
  pricesIncludeTax?: InputMaybe<BooleanOperators>;
  priority?: InputMaybe<NumberOperators>;
  updatedAt?: InputMaybe<DateOperators>;
  validFrom?: InputMaybe<DateOperators>;
  validUntil?: InputMaybe<DateOperators>;
};

export type PriceListList = PaginatedList & {
  __typename?: 'PriceListList';
  items: Array<PriceList>;
  totalItems: Scalars['Int']['output'];
};

export type PriceListListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<PriceListFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<PriceListSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type PriceListSortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  enabled?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  /** True for the base list of its owner and currency */
  isBase?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  /** A percentage applied to the base price of every variant without an entry. A positive number is a discount. */
  percentageAdjustment?: InputMaybe<SortOrder>;
  /** Whether the amounts include tax. Null means the Market's setting applies. */
  pricesIncludeTax?: InputMaybe<SortOrder>;
  priority?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
  validFrom?: InputMaybe<SortOrder>;
  validUntil?: InputMaybe<SortOrder>;
};

/**
 * Who a PriceList is for. `type` is `public`, `customerGroup`, `customer`, `salesChannel` or a type
 * which a plugin registers. `targetId` is the id of the targeted entity, a plugin type's own value, or
 * null for `public`.
 *
 * Since 4.0.0
 */
export type PriceListTarget = {
  __typename?: 'PriceListTarget';
  targetId?: Maybe<Scalars['String']['output']>;
  type: Scalars['String']['output'];
};

/**
 * A target of a PriceList. `targetId` is required for every type but `public`.
 *
 * Since 4.0.0
 */
export type PriceListTargetInput = {
  targetId?: InputMaybe<Scalars['String']['input']>;
  type: Scalars['String']['input'];
};

/** The price range where the result has more than one price */
export type PriceRange = {
  __typename?: 'PriceRange';
  max: Scalars['Money']['output'];
  min: Scalars['Money']['output'];
};

/** A range of prices, both inclusive. Since 4.0.0 */
export type PriceRangeInput = {
  max: Scalars['Money']['input'];
  min: Scalars['Money']['input'];
};

export type Product = Node & {
  __typename?: 'Product';
  assets: Array<Asset>;
  collections: Array<Collection>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  enabled: Scalars['Boolean']['output'];
  facetValues: Array<FacetValue>;
  featuredAsset?: Maybe<Asset>;
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  optionGroups: Array<ProductOptionGroup>;
  /** The owner of the Product, who may edit its base data and its variants. Since 4.0.0 */
  owner?: Maybe<Owner>;
  slug: Scalars['String']['output'];
  /**
   * The ids of the Stores the Product is in, listed or paused: see productStoreListings. In a Store
   * context, only that Store, if the Product is in it. Since 4.0.0
   */
  storeIds: Array<Scalars['ID']['output']>;
  /**
   * How the active Store lists the Product: set with setProductsStoreListing. It is on sale in the
   * Store only if it is `LISTED` there and also enabled globally (`enabled`). Null in a context
   * without a Store. Since 4.0.0
   */
  storeListingStatus?: Maybe<StoreListingStatus>;
  translations: Array<ProductTranslation>;
  updatedAt: Scalars['DateTime']['output'];
  /** Returns a paginated, sortable, filterable list of ProductVariants */
  variantList: ProductVariantList;
  /** Returns all ProductVariants */
  variants: Array<ProductVariant>;
};


export type ProductVariantListArgs = {
  options?: InputMaybe<ProductVariantListOptions>;
};

export type ProductFilterParameter = {
  _and?: InputMaybe<Array<ProductFilterParameter>>;
  _or?: InputMaybe<Array<ProductFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  description?: InputMaybe<StringOperators>;
  enabled?: InputMaybe<BooleanOperators>;
  facetValueId?: InputMaybe<IdOperators>;
  id?: InputMaybe<IdOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  optionGroupId?: InputMaybe<IdOperators>;
  /** Filters by the owning Seller: null for a global or Store-owned Product. Since 4.0.0 */
  ownerSellerId?: InputMaybe<IdOperators>;
  /** Filters by the owning Store: null for a global or Seller-owned Product. Since 4.0.0 */
  ownerStoreId?: InputMaybe<IdOperators>;
  sku?: InputMaybe<StringOperators>;
  slug?: InputMaybe<StringOperators>;
  /**
   * How the active Store lists the Product: set with setProductsStoreListing. It is on sale in the
   * Store only if it is `LISTED` there and also enabled globally (`enabled`). Null in a context
   * without a Store. Since 4.0.0
   */
  storeListingStatus?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type ProductList = PaginatedList & {
  __typename?: 'ProductList';
  items: Array<Product>;
  totalItems: Scalars['Int']['output'];
};

export type ProductListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<ProductFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<ProductSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type ProductOption = Node & {
  __typename?: 'ProductOption';
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  group: ProductOptionGroup;
  groupId: Scalars['ID']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  translations: Array<ProductOptionTranslation>;
  updatedAt: Scalars['DateTime']['output'];
};

export type ProductOptionFilterParameter = {
  _and?: InputMaybe<Array<ProductOptionFilterParameter>>;
  _or?: InputMaybe<Array<ProductOptionFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  groupId?: InputMaybe<IdOperators>;
  id?: InputMaybe<IdOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type ProductOptionGroup = Node & {
  __typename?: 'ProductOptionGroup';
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  options: Array<ProductOption>;
  /** The owner of the ProductOptionGroup, who may edit it and its options. Since 4.0.0 */
  owner?: Maybe<Owner>;
  /** The number of products that use this option group */
  productCount: Scalars['Int']['output'];
  translations: Array<ProductOptionGroupTranslation>;
  updatedAt: Scalars['DateTime']['output'];
};

export type ProductOptionGroupFilterParameter = {
  _and?: InputMaybe<Array<ProductOptionGroupFilterParameter>>;
  _or?: InputMaybe<Array<ProductOptionGroupFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  ownerSellerId?: InputMaybe<IdOperators>;
  ownerStoreId?: InputMaybe<IdOperators>;
  /** The number of products that use this option group */
  productCount?: InputMaybe<NumberOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type ProductOptionGroupList = PaginatedList & {
  __typename?: 'ProductOptionGroupList';
  items: Array<ProductOptionGroup>;
  totalItems: Scalars['Int']['output'];
};

export type ProductOptionGroupListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<ProductOptionGroupFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<ProductOptionGroupSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type ProductOptionGroupSortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  /** The number of products that use this option group */
  productCount?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type ProductOptionGroupTranslation = {
  __typename?: 'ProductOptionGroupTranslation';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type ProductOptionGroupTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

export type ProductOptionInUseError = ErrorResult & {
  __typename?: 'ProductOptionInUseError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  optionGroupCode: Scalars['String']['output'];
  productVariantCount: Scalars['Int']['output'];
};

export type ProductOptionList = PaginatedList & {
  __typename?: 'ProductOptionList';
  items: Array<ProductOption>;
  totalItems: Scalars['Int']['output'];
};

export type ProductOptionListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<ProductOptionFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<ProductOptionSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type ProductOptionSortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  groupId?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type ProductOptionTranslation = {
  __typename?: 'ProductOptionTranslation';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type ProductOptionTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

export type ProductSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  description?: InputMaybe<SortOrder>;
  enabled?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  slug?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

/**
 * The listing of a Product in one Store.
 *
 * Since 4.0.0
 */
export type ProductStoreListing = {
  __typename?: 'ProductStoreListing';
  /**
   * True if the Store lists the Product without a row: it owns the Product, or the Product is global
   * and the Store's globalCatalog is ALL_EXCEPT. Unlisting such a Product pauses it
   */
  implicit: Scalars['Boolean']['output'];
  /** The number of Sellers' Listings of the Product's variants waiting for the Store's approval */
  pendingSellerListings: Scalars['Int']['output'];
  productId: Scalars['ID']['output'];
  status: StoreListingStatus;
  store: Store;
  storeCode: Scalars['String']['output'];
  storeId: Scalars['ID']['output'];
  /** The shop's listing of the Product's variants in the Store */
  variants: StoreListingVariantCounts;
};

export type ProductStoreListingList = {
  __typename?: 'ProductStoreListingList';
  items: Array<ProductStoreListing>;
  totalItems: Scalars['Int']['output'];
};

export type ProductTranslation = {
  __typename?: 'ProductTranslation';
  createdAt: Scalars['DateTime']['output'];
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  slug: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type ProductTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
  slug?: InputMaybe<Scalars['String']['input']>;
};

export type ProductVariant = Node & {
  __typename?: 'ProductVariant';
  assets: Array<Asset>;
  /**
   * The base prices which apply to the ProductVariant, and those which are missing. A global context has
   * the global default prices and the own prices of every Store. A Store context has the prices which
   * the Store sells at, and a Seller context those of the Seller's own base lists. They are ordered by
   * currency, with the global default price before those of the Stores. Since 4.0.0
   */
  basePriceSummaries: Array<VariantBasePriceSummary>;
  createdAt: Scalars['DateTime']['output'];
  /**
   * The currency of `price` and `priceWithTax`: that of the active Market. It is null in a context
   * without a Market, such as a global context with several Stores. Since 4.0.0 it is nullable.
   */
  currencyCode?: Maybe<CurrencyCode>;
  customFields?: Maybe<Scalars['JSON']['output']>;
  /**
   * The offer which the configured OfferSelectionStrategy selects among `offers` (the "buy box"): by
   * default the cheapest offer the buyer can buy, preferring one with stock, and the shop's own on a
   * tie. For a logged-in Customer in the Shop API it compares their buyer prices. Null when there is
   * no offer. Since 4.0.0
   */
  defaultOffer?: Maybe<Offer>;
  enabled: Scalars['Boolean']['output'];
  facetValues: Array<FacetValue>;
  featuredAsset?: Maybe<Asset>;
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  /**
   * The offers of the ProductVariant in the active Store and Market: the shop's own, if the Store
   * sells it, and one for each Seller with a LISTED Listing of it there. Since 4.0.0
   */
  offers: Array<Offer>;
  options: Array<ProductOption>;
  outOfStockThreshold: Scalars['Int']['output'];
  /**
   * The catalog price in the active Store, without tax. It is null when the ProductVariant has no
   * price, and never 0 for a missing price: see `purchasable` for the reason. Since 4.0.0 it is nullable.
   *
   * It is the price of the shop's own offer, which the cart charges, also when a Seller offers the
   * ProductVariant at another price. The Sellers' offers are in `offers` and `defaultOffer`.
   */
  price?: Maybe<Scalars['Money']['output']>;
  /**
   * The entries of the ProductVariant in every PriceList the context can read, with their lists, so
   * its prices can be compared across currencies and Markets. Since 4.0.0
   */
  priceListEntries: PriceListEntryList;
  /**
   * The catalog price in the active Store, with tax. It is null when the ProductVariant has no
   * price. Since 4.0.0 it is nullable. It is the shop's own offer, as for `price`.
   */
  priceWithTax?: Maybe<Scalars['Money']['output']>;
  prices: Array<ProductVariantPrice>;
  product: Product;
  productId: Scalars['ID']['output'];
  /**
   * Whether the ProductVariant can be bought in the active Store and, if not, why. It is the
   * status of the shop's own offer, as for `price`. Buyer visibility is checked only with a `buyer`.
   * Since 4.0.0
   */
  purchasable: PurchasableStatus;
  sku: Scalars['String']['output'];
  /** The total allocated stock, counted in the same way as `stockOnHand`. */
  stockAllocated: Scalars['Int']['output'];
  /** The stock level of the shop's own offer, as for `price` */
  stockLevel: Scalars['String']['output'];
  /**
   * The stock levels in the StockLocations which serve the active Store. A Seller context without a
   * Store has those of the Seller's own locations, and a global context without a Store those of
   * every location.
   */
  stockLevels: Array<StockLevel>;
  stockMovements: StockMovementList;
  /**
   * The total stock on hand, as reported by the configured StockLocationStrategy. By default this
   * is the sum over all StockLevels; the MultiStoreStockLocationStrategy counts only the
   * StockLocations of the active Store. Use `stockLevels` for the per-location values.
   */
  stockOnHand: Scalars['Int']['output'];
  /** The active stock reservations, soonest to expire first. Since 4.0.0 */
  stockReservations: Array<StockReservation>;
  /**
   * The units which active stock reservations hold, of every offer of the ProductVariant: those of
   * the lines of active Orders, and the holds made by plugins. Since 4.0.0
   */
  stockReserved: Scalars['Int']['output'];
  /**
   * The ids of the Stores in which the shop lists the variant, or has paused it: see
   * productVariantStoreListings. In a Store context, only that Store, if the variant is in it.
   * Since 4.0.0
   */
  storeIds: Array<Scalars['ID']['output']>;
  /**
   * How the active Store lists the ProductVariant: set with setProductVariantsStoreListing. It is on sale in the
   * Store only if it is `LISTED` there and also enabled globally (`enabled`). Null in a context
   * without a Store. Since 4.0.0
   */
  storeListingStatus?: Maybe<StoreListingStatus>;
  taxCategory: TaxCategory;
  taxRateApplied: TaxRate;
  trackInventory: GlobalFlag;
  /**
   * Whether stock limits apply to this ProductVariant in the active Store: false when any
   * StockLevel the StockLocationStrategy counts does not track inventory, so the variant can be
   * sold and fulfilled without limit.
   */
  tracksInventory: Scalars['Boolean']['output'];
  translations: Array<ProductVariantTranslation>;
  updatedAt: Scalars['DateTime']['output'];
  /** When true, the `outOfStockThreshold` of the Store is used instead of the variant's own. Since 4.0.0 it comes from the Store, not the GlobalSettings */
  useStoreOutOfStockThreshold: Scalars['Boolean']['output'];
};


export type ProductVariantPriceListEntriesArgs = {
  options?: InputMaybe<PriceListEntryListOptions>;
};


export type ProductVariantPurchasableArgs = {
  buyer?: InputMaybe<PurchasableBuyerInput>;
};


export type ProductVariantStockMovementsArgs = {
  options?: InputMaybe<StockMovementListOptions>;
};

export type ProductVariantFilterParameter = {
  _and?: InputMaybe<Array<ProductVariantFilterParameter>>;
  _or?: InputMaybe<Array<ProductVariantFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  /**
   * The currency of `price` and `priceWithTax`: that of the active Market. It is null in a context
   * without a Market, such as a global context with several Stores. Since 4.0.0 it is nullable.
   */
  currencyCode?: InputMaybe<StringOperators>;
  enabled?: InputMaybe<BooleanOperators>;
  facetValueId?: InputMaybe<IdOperators>;
  id?: InputMaybe<IdOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  outOfStockThreshold?: InputMaybe<NumberOperators>;
  /** Filters by the Seller which owns the variant's Product. Since 4.0.0 */
  ownerSellerId?: InputMaybe<IdOperators>;
  /** Filters by the Store which owns the variant's Product. Since 4.0.0 */
  ownerStoreId?: InputMaybe<IdOperators>;
  /**
   * The catalog price in the active Store, without tax. It is null when the ProductVariant has no
   * price, and never 0 for a missing price: see `purchasable` for the reason. Since 4.0.0 it is nullable.
   *
   * It is the price of the shop's own offer, which the cart charges, also when a Seller offers the
   * ProductVariant at another price. The Sellers' offers are in `offers` and `defaultOffer`.
   */
  price?: InputMaybe<NumberOperators>;
  /**
   * The catalog price in the active Store, with tax. It is null when the ProductVariant has no
   * price. Since 4.0.0 it is nullable. It is the shop's own offer, as for `price`.
   */
  priceWithTax?: InputMaybe<NumberOperators>;
  productId?: InputMaybe<IdOperators>;
  sku?: InputMaybe<StringOperators>;
  /** The total allocated stock, counted in the same way as `stockOnHand`. */
  stockAllocated?: InputMaybe<NumberOperators>;
  /** The stock level of the shop's own offer, as for `price` */
  stockLevel?: InputMaybe<StringOperators>;
  /**
   * The total stock on hand, as reported by the configured StockLocationStrategy. By default this
   * is the sum over all StockLevels; the MultiStoreStockLocationStrategy counts only the
   * StockLocations of the active Store. Use `stockLevels` for the per-location values.
   */
  stockOnHand?: InputMaybe<NumberOperators>;
  /**
   * The units which active stock reservations hold, of every offer of the ProductVariant: those of
   * the lines of active Orders, and the holds made by plugins. Since 4.0.0
   */
  stockReserved?: InputMaybe<NumberOperators>;
  /**
   * How the active Store lists the ProductVariant: set with setProductVariantsStoreListing. It is on sale in the
   * Store only if it is `LISTED` there and also enabled globally (`enabled`). Null in a context
   * without a Store. Since 4.0.0
   */
  storeListingStatus?: InputMaybe<StringOperators>;
  trackInventory?: InputMaybe<StringOperators>;
  /**
   * Whether stock limits apply to this ProductVariant in the active Store: false when any
   * StockLevel the StockLocationStrategy counts does not track inventory, so the variant can be
   * sold and fulfilled without limit.
   */
  tracksInventory?: InputMaybe<BooleanOperators>;
  updatedAt?: InputMaybe<DateOperators>;
  /** When true, the `outOfStockThreshold` of the Store is used instead of the variant's own. Since 4.0.0 it comes from the Store, not the GlobalSettings */
  useStoreOutOfStockThreshold?: InputMaybe<BooleanOperators>;
};

export type ProductVariantList = PaginatedList & {
  __typename?: 'ProductVariantList';
  items: Array<ProductVariant>;
  totalItems: Scalars['Int']['output'];
};

export type ProductVariantListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<ProductVariantFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<ProductVariantSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type ProductVariantPrice = {
  __typename?: 'ProductVariantPrice';
  currencyCode: CurrencyCode;
  customFields?: Maybe<Scalars['JSON']['output']>;
  price: Scalars['Money']['output'];
};

export type ProductVariantSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  enabled?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  outOfStockThreshold?: InputMaybe<SortOrder>;
  /**
   * The catalog price in the active Store, without tax. It is null when the ProductVariant has no
   * price, and never 0 for a missing price: see `purchasable` for the reason. Since 4.0.0 it is nullable.
   *
   * It is the price of the shop's own offer, which the cart charges, also when a Seller offers the
   * ProductVariant at another price. The Sellers' offers are in `offers` and `defaultOffer`.
   */
  price?: InputMaybe<SortOrder>;
  /**
   * The catalog price in the active Store, with tax. It is null when the ProductVariant has no
   * price. Since 4.0.0 it is nullable. It is the shop's own offer, as for `price`.
   */
  priceWithTax?: InputMaybe<SortOrder>;
  productId?: InputMaybe<SortOrder>;
  sku?: InputMaybe<SortOrder>;
  /** The total allocated stock, counted in the same way as `stockOnHand`. */
  stockAllocated?: InputMaybe<SortOrder>;
  /** The stock level of the shop's own offer, as for `price` */
  stockLevel?: InputMaybe<SortOrder>;
  /**
   * The total stock on hand, as reported by the configured StockLocationStrategy. By default this
   * is the sum over all StockLevels; the MultiStoreStockLocationStrategy counts only the
   * StockLocations of the active Store. Use `stockLevels` for the per-location values.
   */
  stockOnHand?: InputMaybe<SortOrder>;
  /**
   * The units which active stock reservations hold, of every offer of the ProductVariant: those of
   * the lines of active Orders, and the holds made by plugins. Since 4.0.0
   */
  stockReserved?: InputMaybe<SortOrder>;
  /**
   * Whether stock limits apply to this ProductVariant in the active Store: false when any
   * StockLevel the StockLocationStrategy counts does not track inventory, so the variant can be
   * sold and fulfilled without limit.
   */
  tracksInventory?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
  /** When true, the `outOfStockThreshold` of the Store is used instead of the variant's own. Since 4.0.0 it comes from the Store, not the GlobalSettings */
  useStoreOutOfStockThreshold?: InputMaybe<SortOrder>;
};

/**
 * The shop's listing of a ProductVariant in one Store, and the Sellers' Listings there.
 *
 * Since 4.0.0
 */
export type ProductVariantStoreListing = {
  __typename?: 'ProductVariantStoreListing';
  /** True if the Store lists the variant without a Listing row, as for productStoreListings */
  implicit: Scalars['Boolean']['output'];
  productVariantId: Scalars['ID']['output'];
  sellerListings: Array<Listing>;
  status: StoreListingStatus;
  store: Store;
  storeCode: Scalars['String']['output'];
  storeId: Scalars['ID']['output'];
};

export type ProductVariantStoreListingList = {
  __typename?: 'ProductVariantStoreListingList';
  items: Array<ProductVariantStoreListing>;
  totalItems: Scalars['Int']['output'];
};

export type ProductVariantTranslation = {
  __typename?: 'ProductVariantTranslation';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type ProductVariantTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

export type Promotion = Node & {
  __typename?: 'Promotion';
  actions: Array<ConfigurableOperation>;
  conditions: Array<ConfigurableOperation>;
  couponCode?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  enabled: Scalars['Boolean']['output'];
  endsAt?: Maybe<Scalars['DateTime']['output']>;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  /** The Store or Seller which owns the Promotion. Since 4.0.0 */
  owner?: Maybe<Owner>;
  perCustomerUsageLimit?: Maybe<Scalars['Int']['output']>;
  startsAt?: Maybe<Scalars['DateTime']['output']>;
  translations: Array<PromotionTranslation>;
  updatedAt: Scalars['DateTime']['output'];
  usageLimit?: Maybe<Scalars['Int']['output']>;
};

export type PromotionFilterParameter = {
  _and?: InputMaybe<Array<PromotionFilterParameter>>;
  _or?: InputMaybe<Array<PromotionFilterParameter>>;
  couponCode?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  description?: InputMaybe<StringOperators>;
  enabled?: InputMaybe<BooleanOperators>;
  endsAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  name?: InputMaybe<StringOperators>;
  ownerSellerId?: InputMaybe<IdOperators>;
  ownerStoreId?: InputMaybe<IdOperators>;
  perCustomerUsageLimit?: InputMaybe<NumberOperators>;
  startsAt?: InputMaybe<DateOperators>;
  updatedAt?: InputMaybe<DateOperators>;
  usageLimit?: InputMaybe<NumberOperators>;
};

export type PromotionList = PaginatedList & {
  __typename?: 'PromotionList';
  items: Array<Promotion>;
  totalItems: Scalars['Int']['output'];
};

export type PromotionListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<PromotionFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<PromotionSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type PromotionSortParameter = {
  couponCode?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  description?: InputMaybe<SortOrder>;
  enabled?: InputMaybe<SortOrder>;
  endsAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  perCustomerUsageLimit?: InputMaybe<SortOrder>;
  startsAt?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
  usageLimit?: InputMaybe<SortOrder>;
};

export type PromotionTranslation = {
  __typename?: 'PromotionTranslation';
  createdAt: Scalars['DateTime']['output'];
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type PromotionTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

export type Province = Node & Region & {
  __typename?: 'Province';
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  enabled: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  parent?: Maybe<Region>;
  parentId?: Maybe<Scalars['ID']['output']>;
  translations: Array<RegionTranslation>;
  type: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type ProvinceFilterParameter = {
  _and?: InputMaybe<Array<ProvinceFilterParameter>>;
  _or?: InputMaybe<Array<ProvinceFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  enabled?: InputMaybe<BooleanOperators>;
  id?: InputMaybe<IdOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  parentId?: InputMaybe<IdOperators>;
  type?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type ProvinceList = PaginatedList & {
  __typename?: 'ProvinceList';
  items: Array<Province>;
  totalItems: Scalars['Int']['output'];
};

export type ProvinceListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<ProvinceFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<ProvinceSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type ProvinceSortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  enabled?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  parentId?: InputMaybe<SortOrder>;
  type?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type ProvinceTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

/** The buyer to check `purchasable` for. Since 4.0.0 */
export type PurchasableBuyerInput = {
  /**
   * The Company the Customer buys for. Core has no Company, so it is passed to the strategies,
   * which must check that the Customer belongs to it
   */
  companyId?: InputMaybe<Scalars['ID']['input']>;
  customerId: Scalars['ID']['input'];
};

/** Whether a ProductVariant can be bought, and the reason when it cannot. Since 4.0.0 */
export type PurchasableStatus = {
  __typename?: 'PurchasableStatus';
  /**
   * More about the reason, from the BuyerVisibilityStrategy when the reason is NOT_VISIBLE_TO_BUYER
   * and a buyer is checked, for example which buyer catalogs were checked. Since 4.0.0
   */
  detail?: Maybe<Scalars['String']['output']>;
  isPurchasable: Scalars['Boolean']['output'];
  /** The reason the ProductVariant cannot be bought, or null when it can */
  reason?: Maybe<NotPurchasableCause>;
};

/** Returned if the specified quantity of an OrderLine is greater than the number of items in that line */
export type QuantityTooGreatError = ErrorResult & {
  __typename?: 'QuantityTooGreatError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

export type Query = {
  __typename?: 'Query';
  activeAdministrator?: Maybe<Administrator>;
  /**
   * The scope of the request: global, or a Store with its Market and SalesChannel, and the Seller
   * of a Seller context. It follows the Store, Seller and Market headers of the request. Since 4.0.0
   */
  activeScope: ActiveScope;
  administrator?: Maybe<Administrator>;
  /**
   * Looks up the invite with the given token, so that the page which accepts it can show who it is
   * for. Looking it up does not use the token up: only `acceptAdministratorInvite` does.
   */
  administratorInvite: AdministratorInviteResult;
  administrators: AdministratorList;
  apiKey?: Maybe<ApiKey>;
  apiKeys: ApiKeyList;
  /** Get a single Asset by id */
  asset?: Maybe<Asset>;
  /** Get a list of Assets */
  assets: AssetList;
  /** Get a Collection either by id or slug. If neither id nor slug is specified, an error will result. */
  collection?: Maybe<Collection>;
  collectionFilters: Array<ConfigurableOperationDefinition>;
  collections: CollectionList;
  countries: CountryList;
  country?: Maybe<Country>;
  customer?: Maybe<Customer>;
  customerGroup?: Maybe<CustomerGroup>;
  customerGroups: CustomerGroupList;
  /**
   * The active sessions in which an Administrator is logged in to the storefront as a Customer.
   * Lists only the sessions of Customers which the active Administrator can see. Since 4.0.0
   */
  customerImpersonationSessions: CustomerImpersonationSessionList;
  /** Only available in a global context. Since 4.0.0 */
  customerPool?: Maybe<CustomerPool>;
  /** The CustomerPools. Only available in a global context. Since 4.0.0 */
  customerPools: CustomerPoolList;
  customers: CustomerList;
  /** Returns a list of eligible shipping methods for the draft Order */
  eligibleShippingMethodsForDraftOrder: Array<ShippingMethodQuote>;
  /** Returns all configured EntityDuplicators. */
  entityDuplicators: Array<EntityDuplicatorDefinition>;
  facet?: Maybe<Facet>;
  facetValue?: Maybe<FacetValue>;
  facetValues: FacetValueList;
  facets: FacetList;
  fulfillmentHandlers: Array<ConfigurableOperationDefinition>;
  /** Get value for a specific key (automatically scoped based on field configuration) */
  getSettingsStoreValue?: Maybe<Scalars['JSON']['output']>;
  /** Get multiple key-value pairs (each automatically scoped) */
  getSettingsStoreValues?: Maybe<Scalars['JSON']['output']>;
  globalSettings: GlobalSettings;
  job?: Maybe<Job>;
  jobBufferSize: Array<JobBufferSize>;
  jobQueues: Array<JobQueue>;
  jobs: JobList;
  jobsById: Array<Job>;
  /** Since 4.0.0 */
  listing?: Maybe<Listing>;
  /**
   * The Stores in which the active user can create Listings. A Seller can offer its products to any
   * Store, which approves them or not. Needs CreateListing. Since 4.0.0
   */
  listingStores: Array<Store>;
  /**
   * Lists the Listing rows which the context reads: those of its Store, or of every Store in a
   * global context. A Store lists some variants without a row (see the Listing entity), so this is
   * not a list of everything a Store sells. Since 4.0.0
   */
  listings: ListingList;
  /** Since 4.0.0 */
  market?: Maybe<Market>;
  /**
   * The distinct currencies of the current Store's Markets, in ascending code order. In a global
   * context this includes all Stores the administrator covers. A Seller context returns an empty
   * list. Since 4.0.0
   */
  marketCurrencyCodes: Array<CurrencyCode>;
  /**
   * Lists the Markets of a Store: the given Store in a global context, and otherwise the context's
   * Store.
   *
   * With a sellerId, lists instead the Markets of the Stores the Seller sells in (those where it
   * has a LISTED Listing), which a price list of the Seller can name. A storeId then narrows
   * them to that Store, so a Store the Seller doesn't sell in gives an empty list. A Store context
   * only sees the Markets of its own Store. A Seller context, which needs ReadPriceList, may only
   * pass its own sellerId, and sees the Markets of every Store the Seller sells in. Since 4.0.0
   */
  markets: MarketList;
  me?: Maybe<CurrentUser>;
  /**
   * Lists the ProductVariants which a Seller can offer with createListing: those of the global
   * Products and of the Seller's own, and in a Store context those which the Store owns. The Seller
   * defaults to that of a Seller context. Needs CreateListing. Since 4.0.0
   */
  offerableProductVariants: ProductVariantList;
  order?: Maybe<Order>;
  orders: OrderList;
  paymentMethod?: Maybe<PaymentMethod>;
  paymentMethodEligibilityCheckers: Array<ConfigurableOperationDefinition>;
  paymentMethodHandlers: Array<ConfigurableOperationDefinition>;
  paymentMethods: PaymentMethodList;
  pendingSearchIndexUpdates: Scalars['Int']['output'];
  /**
   * Compares buyer unit prices in explicitly selected contexts, in input order. This does not
   * verify storefront routing or quote an order, delivery or promotions. Since 4.0.0
   */
  previewBuyerPrices: Array<BuyerPricePreview>;
  /** Used for real-time previews of the contents of a Collection */
  previewCollectionVariants: ProductVariantList;
  /**
   * Returns the tax-inclusive refund amount for the given units, excluding shipping. Units that were
   * cancelled are valued at the price recorded when they were cancelled, for lines priced as a
   * line total, such as by an external system. Returns an error if more units are
   * requested than the line can still refund.
   */
  previewRefundLineTotal: Scalars['Money']['output'];
  /** Since 4.0.0 */
  priceList?: Maybe<PriceList>;
  /** Lists the entries of a PriceList. Since 4.0.0 */
  priceListEntries: PriceListEntryList;
  /** Lists the PriceLists which can be read in the context. Since 4.0.0 */
  priceLists: PriceListList;
  /** Get a Product either by id or slug. If neither id nor slug is specified, an error will result. */
  product?: Maybe<Product>;
  productOption?: Maybe<ProductOption>;
  productOptionGroup?: Maybe<ProductOptionGroup>;
  productOptionGroups: ProductOptionGroupList;
  productOptions: ProductOptionList;
  /**
   * The listing of a Product in each Store the active administrator reads the catalog of: one row
   * per Store, paged, and sorted by Store code unless the options sort it. In a Store context, only
   * that Store. A Seller context without a Store reads the Stores in which its Seller has a
   * Listing. A Store can list the Product without a row (see the implicit field), and such Stores
   * are included. Since 4.0.0
   */
  productStoreListings: ProductStoreListingList;
  /** Get a ProductVariant by id */
  productVariant?: Maybe<ProductVariant>;
  /**
   * The shop's listing of a ProductVariant in each Store the active administrator reads the catalog
   * of, with the Sellers' Listings there. Paged and sorted like productStoreListings. Since 4.0.0
   */
  productVariantStoreListings: ProductVariantStoreListingList;
  /** List ProductVariants either all or for the specific product. */
  productVariants: ProductVariantList;
  /** List Products */
  products: ProductList;
  promotion?: Maybe<Promotion>;
  promotionActions: Array<ConfigurableOperationDefinition>;
  promotionConditions: Array<ConfigurableOperationDefinition>;
  promotions: PromotionList;
  province?: Maybe<Province>;
  provinces: ProvinceList;
  /**
   * Returns the available refund destinations for the given order.
   * This includes the default destination (original payment method) plus
   * any custom destinations registered via RefundDestinationStrategy.
   */
  refundDestinations: Array<RefundDestination>;
  role?: Maybe<Role>;
  /**
   * Get a paginated list of the RoleAssignments of the Users the active user may manage: those
   * whose every assignment the active user could grant. Since 4.0.0
   */
  roleAssignments: RoleAssignmentList;
  roles: RoleList;
  /** Since 4.0.0 */
  salesChannel?: Maybe<SalesChannel>;
  /**
   * Lists the SalesChannels of a Store: the given Store in a global context, and otherwise the
   * context's Store. Since 4.0.0
   */
  salesChannels: SalesChannelList;
  scheduledTasks: Array<ScheduledTask>;
  /**
   * The number of Stores, Markets and other entities which the active administrator can see, so that a
   * client can leave out what an install does not use. Every administrator can read it. Since 4.0.0
   */
  scopeSummary: ScopeSummary;
  search: SearchResponse;
  seller?: Maybe<Seller>;
  sellers: SellerList;
  /** Returns all registered settings store field definitions with their current values */
  settingsStoreFieldDefinitions: Array<SettingsStoreFieldDefinition>;
  shippingCalculators: Array<ConfigurableOperationDefinition>;
  shippingEligibilityCheckers: Array<ConfigurableOperationDefinition>;
  shippingMethod?: Maybe<ShippingMethod>;
  shippingMethods: ShippingMethodList;
  /** Generate slug for entity */
  slugForEntity: Scalars['String']['output'];
  stockLocation?: Maybe<StockLocation>;
  stockLocations: StockLocationList;
  /** A Store the active administrator holds any permission in. Since 4.0.0 */
  store?: Maybe<Store>;
  /**
   * Reports the setup gaps that stop a Store from taking an order. Checks every Store on which the
   * active user holds ReadSettings, or only the given ones. It writes nothing. Since 4.0.0
   */
  storeReadiness: StoreReadinessReport;
  /**
   * The product variants that a store.market.missing-prices finding counts: those the Market's
   * Store lists without a catalog price in the Market's currency, by Product, then by ID unless the
   * options sort them. A page takes 25 variants unless the options say, and at most 100. Without a
   * filter, the count and the list come from the same query as the finding. A converted price or
   * another price from the ProductVariantBuyerPriceStrategy is not a catalog price:
   * previewBuyerPrices shows it. Needs ReadSettings, and ReadCatalog or ReadProduct, on the Market's
   * Store. It writes nothing. Since 4.0.0
   */
  storeReadinessMissingPrices: StoreReadinessMissingPriceList;
  /**
   * Lists the Stores the active administrator holds any permission in: every Store for an
   * administrator with a global role assignment. A Seller assignment covers no Store. With a
   * poolId, only those of them whose customers come from that CustomerPool. Since 4.0.0
   */
  stores: StoreList;
  tag: Tag;
  tags: TagList;
  taxCategories: TaxCategoryList;
  taxCategory?: Maybe<TaxCategory>;
  taxRate?: Maybe<TaxRate>;
  taxRates: TaxRateList;
  testEligibleShippingMethods: Array<ShippingMethodQuote>;
  testShippingMethod: TestShippingMethodResult;
  /**
   * Checks changes to the entries of one or more PriceLists as savePriceListEntryChanges does, and
   * saves nothing. The entries can change before a save, which checks everything again.
   * Since 4.0.0
   */
  validatePriceListEntryChanges: PriceListEntryChangesValidation;
  zone?: Maybe<Zone>;
  zones: ZoneList;
};


export type QueryAdministratorArgs = {
  id: Scalars['ID']['input'];
};


export type QueryAdministratorInviteArgs = {
  token: Scalars['String']['input'];
};


export type QueryAdministratorsArgs = {
  options?: InputMaybe<AdministratorListOptions>;
};


export type QueryApiKeyArgs = {
  id: Scalars['ID']['input'];
};


export type QueryApiKeysArgs = {
  options?: InputMaybe<ApiKeyListOptions>;
};


export type QueryAssetArgs = {
  id: Scalars['ID']['input'];
};


export type QueryAssetsArgs = {
  options?: InputMaybe<AssetListOptions>;
};


export type QueryCollectionArgs = {
  id?: InputMaybe<Scalars['ID']['input']>;
  slug?: InputMaybe<Scalars['String']['input']>;
};


export type QueryCollectionsArgs = {
  options?: InputMaybe<CollectionListOptions>;
};


export type QueryCountriesArgs = {
  options?: InputMaybe<CountryListOptions>;
};


export type QueryCountryArgs = {
  id: Scalars['ID']['input'];
};


export type QueryCustomerArgs = {
  id: Scalars['ID']['input'];
};


export type QueryCustomerGroupArgs = {
  id: Scalars['ID']['input'];
};


export type QueryCustomerGroupsArgs = {
  options?: InputMaybe<CustomerGroupListOptions>;
};


export type QueryCustomerImpersonationSessionsArgs = {
  options?: InputMaybe<CustomerImpersonationSessionListOptions>;
};


export type QueryCustomerPoolArgs = {
  id: Scalars['ID']['input'];
};


export type QueryCustomerPoolsArgs = {
  options?: InputMaybe<CustomerPoolListOptions>;
};


export type QueryCustomersArgs = {
  options?: InputMaybe<CustomerListOptions>;
};


export type QueryEligibleShippingMethodsForDraftOrderArgs = {
  orderId: Scalars['ID']['input'];
};


export type QueryFacetArgs = {
  id: Scalars['ID']['input'];
};


export type QueryFacetValueArgs = {
  id: Scalars['ID']['input'];
};


export type QueryFacetValuesArgs = {
  options?: InputMaybe<FacetValueListOptions>;
};


export type QueryFacetsArgs = {
  options?: InputMaybe<FacetListOptions>;
};


export type QueryGetSettingsStoreValueArgs = {
  key: Scalars['String']['input'];
};


export type QueryGetSettingsStoreValuesArgs = {
  keys: Array<Scalars['String']['input']>;
};


export type QueryJobArgs = {
  jobId: Scalars['ID']['input'];
};


export type QueryJobBufferSizeArgs = {
  bufferIds?: InputMaybe<Array<Scalars['String']['input']>>;
};


export type QueryJobsArgs = {
  options?: InputMaybe<JobListOptions>;
};


export type QueryJobsByIdArgs = {
  jobIds: Array<Scalars['ID']['input']>;
};


export type QueryListingArgs = {
  id: Scalars['ID']['input'];
};


export type QueryListingsArgs = {
  options?: InputMaybe<ListingListOptions>;
};


export type QueryMarketArgs = {
  id: Scalars['ID']['input'];
};


export type QueryMarketsArgs = {
  allStores?: InputMaybe<Scalars['Boolean']['input']>;
  options?: InputMaybe<MarketListOptions>;
  sellerId?: InputMaybe<Scalars['ID']['input']>;
  storeId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryOfferableProductVariantsArgs = {
  options?: InputMaybe<ProductVariantListOptions>;
  sellerId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryOrderArgs = {
  id: Scalars['ID']['input'];
};


export type QueryOrdersArgs = {
  options?: InputMaybe<OrderListOptions>;
};


export type QueryPaymentMethodArgs = {
  id: Scalars['ID']['input'];
};


export type QueryPaymentMethodsArgs = {
  options?: InputMaybe<PaymentMethodListOptions>;
};


export type QueryPreviewBuyerPricesArgs = {
  input: BuyerPricePreviewInput;
};


export type QueryPreviewCollectionVariantsArgs = {
  input: PreviewCollectionVariantsInput;
  options?: InputMaybe<ProductVariantListOptions>;
};


export type QueryPreviewRefundLineTotalArgs = {
  lines: Array<OrderLineInput>;
  orderId: Scalars['ID']['input'];
};


export type QueryPriceListArgs = {
  id: Scalars['ID']['input'];
};


export type QueryPriceListEntriesArgs = {
  options?: InputMaybe<PriceListEntryListOptions>;
  priceListId: Scalars['ID']['input'];
};


export type QueryPriceListsArgs = {
  options?: InputMaybe<PriceListListOptions>;
};


export type QueryProductArgs = {
  id?: InputMaybe<Scalars['ID']['input']>;
  slug?: InputMaybe<Scalars['String']['input']>;
};


export type QueryProductOptionArgs = {
  id: Scalars['ID']['input'];
};


export type QueryProductOptionGroupArgs = {
  id: Scalars['ID']['input'];
};


export type QueryProductOptionGroupsArgs = {
  options?: InputMaybe<ProductOptionGroupListOptions>;
};


export type QueryProductOptionsArgs = {
  groupId?: InputMaybe<Scalars['ID']['input']>;
  options?: InputMaybe<ProductOptionListOptions>;
};


export type QueryProductStoreListingsArgs = {
  options?: InputMaybe<StoreListOptions>;
  productId: Scalars['ID']['input'];
};


export type QueryProductVariantArgs = {
  id: Scalars['ID']['input'];
};


export type QueryProductVariantStoreListingsArgs = {
  options?: InputMaybe<StoreListOptions>;
  productVariantId: Scalars['ID']['input'];
};


export type QueryProductVariantsArgs = {
  options?: InputMaybe<ProductVariantListOptions>;
  productId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryProductsArgs = {
  options?: InputMaybe<ProductListOptions>;
};


export type QueryPromotionArgs = {
  id: Scalars['ID']['input'];
};


export type QueryPromotionsArgs = {
  options?: InputMaybe<PromotionListOptions>;
};


export type QueryProvinceArgs = {
  id: Scalars['ID']['input'];
};


export type QueryProvincesArgs = {
  options?: InputMaybe<ProvinceListOptions>;
};


export type QueryRefundDestinationsArgs = {
  orderId: Scalars['ID']['input'];
};


export type QueryRoleArgs = {
  id: Scalars['ID']['input'];
};


export type QueryRoleAssignmentsArgs = {
  options?: InputMaybe<RoleAssignmentListOptions>;
};


export type QueryRolesArgs = {
  options?: InputMaybe<RoleListOptions>;
};


export type QuerySalesChannelArgs = {
  id: Scalars['ID']['input'];
};


export type QuerySalesChannelsArgs = {
  allStores?: InputMaybe<Scalars['Boolean']['input']>;
  options?: InputMaybe<SalesChannelListOptions>;
  storeId?: InputMaybe<Scalars['ID']['input']>;
};


export type QuerySearchArgs = {
  input: SearchInput;
};


export type QuerySellerArgs = {
  id: Scalars['ID']['input'];
};


export type QuerySellersArgs = {
  options?: InputMaybe<SellerListOptions>;
};


export type QueryShippingMethodArgs = {
  id: Scalars['ID']['input'];
};


export type QueryShippingMethodsArgs = {
  options?: InputMaybe<ShippingMethodListOptions>;
};


export type QuerySlugForEntityArgs = {
  input: SlugForEntityInput;
};


export type QueryStockLocationArgs = {
  id: Scalars['ID']['input'];
};


export type QueryStockLocationsArgs = {
  options?: InputMaybe<StockLocationListOptions>;
};


export type QueryStoreArgs = {
  id: Scalars['ID']['input'];
};


export type QueryStoreReadinessArgs = {
  storeIds?: InputMaybe<Array<Scalars['ID']['input']>>;
};


export type QueryStoreReadinessMissingPricesArgs = {
  marketId: Scalars['ID']['input'];
  options?: InputMaybe<ProductVariantListOptions>;
};


export type QueryStoresArgs = {
  options?: InputMaybe<StoreListOptions>;
  poolId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryTagArgs = {
  id: Scalars['ID']['input'];
};


export type QueryTagsArgs = {
  options?: InputMaybe<TagListOptions>;
};


export type QueryTaxCategoriesArgs = {
  options?: InputMaybe<TaxCategoryListOptions>;
};


export type QueryTaxCategoryArgs = {
  id: Scalars['ID']['input'];
};


export type QueryTaxRateArgs = {
  id: Scalars['ID']['input'];
};


export type QueryTaxRatesArgs = {
  options?: InputMaybe<TaxRateListOptions>;
};


export type QueryTestEligibleShippingMethodsArgs = {
  input: TestEligibleShippingMethodsInput;
};


export type QueryTestShippingMethodArgs = {
  input: TestShippingMethodInput;
};


export type QueryValidatePriceListEntryChangesArgs = {
  input: PriceListEntryChangesInput;
};


export type QueryZoneArgs = {
  id: Scalars['ID']['input'];
};


export type QueryZonesArgs = {
  options?: InputMaybe<ZoneListOptions>;
};

export type Refund = Node & {
  __typename?: 'Refund';
  /** Recorded for Refunds created before v4.0 only. The amount refunded is `total`. */
  adjustment: Scalars['Money']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  /**
   * The refund destination code, if a non-default destination was used.
   * When null, the refund was directed to the original payment method.
   */
  destination?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  /** Recorded for Refunds created before v4.0 only. The amount refunded is `total`. */
  items: Scalars['Money']['output'];
  lines: Array<RefundLine>;
  metadata?: Maybe<Scalars['JSON']['output']>;
  method?: Maybe<Scalars['String']['output']>;
  paymentId: Scalars['ID']['output'];
  reason?: Maybe<Scalars['String']['output']>;
  /** Recorded for Refunds created before v4.0 only. The amount refunded is `total`. */
  shipping: Scalars['Money']['output'];
  state: Scalars['String']['output'];
  total: Scalars['Money']['output'];
  transactionId?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['DateTime']['output'];
};

/** Returned if `amount` is greater than the maximum un-refunded amount of the Payment */
export type RefundAmountError = ErrorResult & {
  __typename?: 'RefundAmountError';
  errorCode: ErrorCode;
  maximumRefundable: Scalars['Int']['output'];
  message: Scalars['String']['output'];
};

/** Represents an available refund destination for an order. */
export type RefundDestination = {
  __typename?: 'RefundDestination';
  /**
   * The IDs of the Payments on this Order for which this destination is available, as
   * determined by the strategy's `isAvailable()` method. A refund to this destination must
   * draw its balance from one of these Payments.
   */
  availableForPaymentIds: Array<Scalars['ID']['output']>;
  code: Scalars['String']['output'];
  description: Scalars['String']['output'];
};

/** Returned if the specified refund destination does not exist, or is not available for the specified Payment */
export type RefundDestinationError = ErrorResult & {
  __typename?: 'RefundDestinationError';
  destinationCode: Scalars['String']['output'];
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/**
 * Returned when a refund split over several `targets` fails after one or more of the earlier
 * targets have already been refunded. The Refunds created before the failure are kept, since their
 * funds may already have been moved, and are listed in `refunds`.
 */
export type RefundIncompleteError = ErrorResult & {
  __typename?: 'RefundIncompleteError';
  errorCode: ErrorCode;
  /** The zero-based index of the target in `RefundOrderInput.targets` which failed. */
  failedTargetIndex: Scalars['Int']['output'];
  failureReason: Scalars['String']['output'];
  message: Scalars['String']['output'];
  /** The Refunds created by this operation, including one whose state transition failed. */
  refunds: Array<Refund>;
};

export type RefundLine = {
  __typename?: 'RefundLine';
  orderLine: OrderLine;
  orderLineId: Scalars['ID']['output'];
  quantity: Scalars['Int']['output'];
  refund: Refund;
  refundId: Scalars['ID']['output'];
};

export type RefundOrderInput = {
  /**
   * The amount to be refunded to this particular payment. Can be as much as the total amount of
   * the payment minus the sum of all previous refunds. Either `amount` or `targets` must be given.
   */
  amount?: InputMaybe<Scalars['Money']['input']>;
  /**
   * Optional refund destination code. When omitted, refunds to the original
   * payment method. Use the `refundDestinations` query to discover available
   * destinations for an order.
   *
   * Ignored when `targets` is specified.
   */
  destination?: InputMaybe<Scalars['String']['input']>;
  /**
   * The OrderLines which this refund relates to. They are recorded as the RefundLines of the
   * Refund, and do not affect the amount refunded.
   */
  lines?: InputMaybe<Array<OrderLineInput>>;
  paymentId: Scalars['ID']['input'];
  reason?: InputMaybe<Scalars['String']['input']>;
  /**
   * Splits the refund across multiple payments and/or refund destinations. The sum of the
   * `amount` of each target is the total amount refunded, and the top-level `amount` and
   * `destination` fields are ignored.
   *
   * All targets are validated before any refund is created, and every target must draw on a
   * Payment in the `Settled` state. If a target fails once earlier targets have already been
   * refunded, the Refunds created for the earlier targets are kept and a `RefundIncompleteError`
   * is returned.
   */
  targets?: InputMaybe<Array<RefundTargetInput>>;
};

export type RefundOrderResult = AlreadyRefundedError | MultipleOrderError | NothingToRefundError | OrderStateTransitionError | PaymentOrderMismatchError | QuantityTooGreatError | Refund | RefundAmountError | RefundDestinationError | RefundIncompleteError | RefundOrderStateError | RefundStateTransitionError;

/** Returned if an attempting to refund an Order which is not in the expected state */
export type RefundOrderStateError = ErrorResult & {
  __typename?: 'RefundOrderStateError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  orderState: Scalars['String']['output'];
};

/**
 * Returned when a call to modifyOrder fails to include a refundPaymentId even
 * though the price has decreased as a result of the changes.
 */
export type RefundPaymentIdMissingError = ErrorResult & {
  __typename?: 'RefundPaymentIdMissingError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
};

/** Returned when there is an error in transitioning the Refund state */
export type RefundStateTransitionError = ErrorResult & {
  __typename?: 'RefundStateTransitionError';
  errorCode: ErrorCode;
  fromState: Scalars['String']['output'];
  message: Scalars['String']['output'];
  toState: Scalars['String']['output'];
  transitionError: Scalars['String']['output'];
};

/**
 * Specifies a single portion of a refund: how much to refund, which Payment's refundable
 * balance it is drawn from, and where the funds are directed.
 */
export type RefundTargetInput = {
  /** The amount to refund to this target. */
  amount: Scalars['Money']['input'];
  /**
   * Arbitrary configuration passed to the RefundDestinationStrategy's `createRefund()` method,
   * for example an expiry date for a store credit refund. Has no effect when `destination`
   * is omitted.
   */
  arguments?: InputMaybe<Scalars['JSON']['input']>;
  /**
   * The refund destination code. When omitted, the funds are refunded to the original
   * payment method.
   */
  destination?: InputMaybe<Scalars['String']['input']>;
  /**
   * The Payment whose refundable balance is drawn on. Defaults to the top-level `paymentId`
   * of the RefundOrderInput when omitted.
   */
  paymentId?: InputMaybe<Scalars['ID']['input']>;
};

export type Region = {
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  enabled: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  parent?: Maybe<Region>;
  parentId?: Maybe<Scalars['ID']['output']>;
  translations: Array<RegionTranslation>;
  type: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type RegionTranslation = {
  __typename?: 'RegionTranslation';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type RelationCustomFieldConfig = CustomField & {
  __typename?: 'RelationCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  entity: Scalars['String']['output'];
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scalarFields: Array<Scalars['String']['output']>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type Release = Node & StockMovement & {
  __typename?: 'Release';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  productVariant: ProductVariant;
  quantity: Scalars['Int']['output'];
  type: StockMovementType;
  updatedAt: Scalars['DateTime']['output'];
};

export type RemoveOptionGroupFromProductResult = Product | ProductOptionInUseError;

export type RemoveOrderItemsResult = Order | OrderInterceptorError | OrderLineChangeNotAllowedError | OrderModificationError;

export type RemoveRolesFromUserInput = {
  assignments: Array<RoleAssignmentInput>;
  userId: Scalars['ID']['input'];
};

export type RequestPasswordResetResult = NativeAuthStrategyError | Success;

export type ResetPasswordResult = CurrentUser | NativeAuthStrategyError | PasswordResetTokenExpiredError | PasswordResetTokenInvalidError | PasswordValidationError;

export type Return = Node & StockMovement & {
  __typename?: 'Return';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  productVariant: ProductVariant;
  quantity: Scalars['Int']['output'];
  type: StockMovementType;
  updatedAt: Scalars['DateTime']['output'];
};

export type Role = Node & {
  __typename?: 'Role';
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  /**
   * The owner of this Role. A global Role can be assigned globally, in any Store and for any
   * Seller; a Role owned by a Store or Seller only at that scope.
   */
  owner: Owner;
  permissions: Array<Permission>;
  updatedAt: Scalars['DateTime']['output'];
};

/**
 * Grants a User the permissions of a Role at a scope: globally (in every Store and for every
 * Seller, including those created later), in one Store, or for one Seller.
 */
export type RoleAssignment = Node & {
  __typename?: 'RoleAssignment';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  role: Role;
  roleId: Scalars['ID']['output'];
  /** Where the Role is held: `GLOBAL`, a Store or a Seller */
  scope: Owner;
  updatedAt: Scalars['DateTime']['output'];
  user: User;
  userId: Scalars['ID']['output'];
};

export type RoleAssignmentFilterParameter = {
  _and?: InputMaybe<Array<RoleAssignmentFilterParameter>>;
  _or?: InputMaybe<Array<RoleAssignmentFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  roleId?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
  userId?: InputMaybe<IdOperators>;
};

/** The grant of a Role at a scope: global, a Store or a Seller */
export type RoleAssignmentInput = {
  roleId: Scalars['ID']['input'];
  scope: OwnerInput;
};

export type RoleAssignmentList = PaginatedList & {
  __typename?: 'RoleAssignmentList';
  items: Array<RoleAssignment>;
  totalItems: Scalars['Int']['output'];
};

export type RoleAssignmentListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<RoleAssignmentFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<RoleAssignmentSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type RoleAssignmentSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  roleId?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
  userId?: InputMaybe<SortOrder>;
};

export type RoleFilterParameter = {
  _and?: InputMaybe<Array<RoleFilterParameter>>;
  _or?: InputMaybe<Array<RoleFilterParameter>>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  description?: InputMaybe<StringOperators>;
  id?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type RoleList = PaginatedList & {
  __typename?: 'RoleList';
  items: Array<Role>;
  totalItems: Scalars['Int']['output'];
};

export type RoleListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<RoleFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<RoleSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type RoleSortParameter = {
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  description?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type RotateApiKeyResult = {
  __typename?: 'RotateApiKeyResult';
  /** The generated API-Key. API-Keys cannot be viewed again after creation! */
  apiKey: Scalars['String']['output'];
};

export type Sale = Node & StockMovement & {
  __typename?: 'Sale';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  productVariant: ProductVariant;
  quantity: Scalars['Int']['output'];
  type: StockMovementType;
  updatedAt: Scalars['DateTime']['output'];
};

/**
 * Where a sale happens, such as a web storefront, an app or a till. See the SalesChannel entity.
 *
 * Since 4.0.0
 */
export type SalesChannel = Node & {
  __typename?: 'SalesChannel';
  /** The Markets which requests through the SalesChannel may be in. Empty means every Market of the Store */
  allowedMarkets: Array<Market>;
  /** Which of the Store's products the SalesChannel offers */
  assortment: AssortmentMode;
  /**
   * The Products of the assortment list, with all their variants: excluded under ALL_EXCEPT, the
   * only ones offered under ONLY
   */
  assortmentProductIds: Array<Scalars['ID']['output']>;
  /** The ProductVariants of the assortment list */
  assortmentVariantIds: Array<Scalars['ID']['output']>;
  /** Identifies the SalesChannel within its Store */
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  /** The Market of requests which name none. One of the allowed Markets */
  defaultMarket?: Maybe<Market>;
  id: Scalars['ID']['output'];
  /** True for the Store's default SalesChannel */
  isDefault: Scalars['Boolean']['output'];
  /**
   * The stock locations which serve the SalesChannel, together with the Market's list. Empty means
   * all of the Store's
   */
  stockLocations: Array<StockLocation>;
  store: Store;
  storeId: Scalars['ID']['output'];
  /** The token which Shop API requests send to name the SalesChannel */
  token: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type SalesChannelAssortmentInput = {
  /** Products of the Store's catalog, with all their variants */
  productIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  productVariantIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  salesChannelId: Scalars['ID']['input'];
};

export type SalesChannelFilterParameter = {
  _and?: InputMaybe<Array<SalesChannelFilterParameter>>;
  _or?: InputMaybe<Array<SalesChannelFilterParameter>>;
  /** Which of the Store's products the SalesChannel offers */
  assortment?: InputMaybe<StringOperators>;
  /** Identifies the SalesChannel within its Store */
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  /** True for the Store's default SalesChannel */
  isDefault?: InputMaybe<BooleanOperators>;
  storeId?: InputMaybe<IdOperators>;
  /** The token which Shop API requests send to name the SalesChannel */
  token?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type SalesChannelList = PaginatedList & {
  __typename?: 'SalesChannelList';
  items: Array<SalesChannel>;
  totalItems: Scalars['Int']['output'];
};

export type SalesChannelListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<SalesChannelFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<SalesChannelSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type SalesChannelSortParameter = {
  /** Identifies the SalesChannel within its Store */
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  /** True for the Store's default SalesChannel */
  isDefault?: InputMaybe<SortOrder>;
  storeId?: InputMaybe<SortOrder>;
  /** The token which Shop API requests send to name the SalesChannel */
  token?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type ScheduledTask = {
  __typename?: 'ScheduledTask';
  description: Scalars['String']['output'];
  enabled: Scalars['Boolean']['output'];
  id: Scalars['String']['output'];
  isRunning: Scalars['Boolean']['output'];
  lastExecutedAt?: Maybe<Scalars['DateTime']['output']>;
  lastResult?: Maybe<Scalars['JSON']['output']>;
  nextExecutionAt?: Maybe<Scalars['DateTime']['output']>;
  schedule: Scalars['String']['output'];
  scheduleDescription: Scalars['String']['output'];
  timezone?: Maybe<Scalars['String']['output']>;
};

/**
 * How much the active administrator can see of each entity. A count is 0 without the permission to read
 * the entity, so 0 can also mean that there are some which the administrator can't see.
 *
 * Since 4.0.0
 */
export type ScopeSummary = {
  __typename?: 'ScopeSummary';
  /** The distinct currencies of the Markets of `marketCount` */
  currencyCount: Scalars['Int']['output'];
  /**
   * The Markets of the request's Store, or without one those of every Store of `storeCount`. In a Seller
   * context, the Markets of the Stores the Seller sells in, which need the ReadPriceList permission.
   */
  marketCount: Scalars['Int']['output'];
  /**
   * The PriceLists of `priceLists` without those which Vendure creates for the base prices: the base lists
   * and the global default lists. Needs the ReadCatalog or ReadPriceList permission in the scope of the
   * request.
   */
  priceListCount: Scalars['Int']['output'];
  /**
   * The SalesChannels of the request's Store, or without one those of every Store. Counts only the Stores
   * in which the administrator holds the ReadSettings or ReadSalesChannel permission. 0 in a Seller
   * context.
   */
  salesChannelCount: Scalars['Int']['output'];
  /**
   * The Sellers for which the administrator holds the ReadSeller permission, whatever the scope of the
   * request. A permission in a Store counts none.
   */
  sellerCount: Scalars['Int']['output'];
  /** The Stores the administrator holds any permission in, whatever the scope of the request, as in `stores` */
  storeCount: Scalars['Int']['output'];
};

export type SearchInput = {
  collectionId?: InputMaybe<Scalars['ID']['input']>;
  collectionIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  collectionSlug?: InputMaybe<Scalars['String']['input']>;
  collectionSlugs?: InputMaybe<Array<Scalars['String']['input']>>;
  facetValueFilters?: InputMaybe<Array<FacetValueFilterInput>>;
  groupByProduct?: InputMaybe<Scalars['Boolean']['input']>;
  /** Only results whose price in the Market is in the range. A result without a price is left out. Since 4.0.0 */
  priceRange?: InputMaybe<PriceRangeInput>;
  /** Only results whose price with tax in the Market is in the range. A result without a price is left out. Since 4.0.0 */
  priceRangeWithTax?: InputMaybe<PriceRangeInput>;
  /** Only results which can be bought (true), or only those which cannot (false). See SearchResult.purchasable. Since 4.0.0 */
  purchasable?: InputMaybe<Scalars['Boolean']['input']>;
  /**
   * Only results which the Seller offers: those with a LISTED Listing of the Seller in the Store of the
   * request. The price of a result is still that of its default offer. Since 4.0.0
   */
  sellerId?: InputMaybe<Scalars['ID']['input']>;
  skip?: InputMaybe<Scalars['Int']['input']>;
  sort?: InputMaybe<SearchResultSortParameter>;
  take?: InputMaybe<Scalars['Int']['input']>;
  term?: InputMaybe<Scalars['String']['input']>;
};

export type SearchReindexResponse = {
  __typename?: 'SearchReindexResponse';
  success: Scalars['Boolean']['output'];
};

export type SearchResponse = {
  __typename?: 'SearchResponse';
  collections: Array<CollectionResult>;
  facetValues: Array<FacetValueResult>;
  items: Array<SearchResult>;
  /** The prices of the results. Since 4.0.0 */
  prices: SearchResponsePriceData;
  totalItems: Scalars['Int']['output'];
};

/**
 * The lowest and highest price of the results, after every filter. Results without a price are left
 * out, and a range is null when no result has a price. Since 4.0.0
 */
export type SearchResponsePriceData = {
  __typename?: 'SearchResponsePriceData';
  range?: Maybe<PriceRange>;
  rangeWithTax?: Maybe<PriceRange>;
};

export type SearchResult = {
  __typename?: 'SearchResult';
  /** An array of ids of the Collections in which this result appears */
  collectionIds: Array<Scalars['ID']['output']>;
  /** The currency of the Market of the request, or null when the request has no Market */
  currencyCode?: Maybe<CurrencyCode>;
  description: Scalars['String']['output'];
  enabled: Scalars['Boolean']['output'];
  facetIds: Array<Scalars['ID']['output']>;
  facetValueIds: Array<Scalars['ID']['output']>;
  /**
   * The lowest and highest price of all offers of the result with a price in the Market: the shop's and
   * those of the Sellers with a LISTED Listing. Null when no offer has a price. Since 4.0.0
   */
  offerPriceRange?: Maybe<PriceRange>;
  /** As offerPriceRange, with tax. Since 4.0.0 */
  offerPriceRangeWithTax?: Maybe<PriceRange>;
  /** The price in the Market of the request, or null without one: see SearchResultPrice */
  price?: Maybe<SearchResultPrice>;
  /** The price with tax in the Market of the request, or null without one: see SearchResultPrice */
  priceWithTax?: Maybe<SearchResultPrice>;
  productAsset?: Maybe<SearchResultAsset>;
  productId: Scalars['ID']['output'];
  productName: Scalars['String']['output'];
  productVariantAsset?: Maybe<SearchResultAsset>;
  productVariantId: Scalars['ID']['output'];
  productVariantName: Scalars['String']['output'];
  /**
   * Whether the result can be bought in the Market of the request: its default offer is on sale there,
   * has a price and has stock. A grouped result can be bought when one of its variants can. Since 4.0.0
   */
  purchasable: PurchasableStatus;
  /** A relevance score for the result. Differs between database implementations */
  score: Scalars['Float']['output'];
  /** The Seller of the sellerId. Since 4.0.0 */
  seller?: Maybe<Seller>;
  /**
   * The ID of the Seller of the default offer (the buy box) of the productVariantId, or null for the
   * shop's own offer. Pass it to addItemToOrder to buy at the price of the default offer. In a grouped
   * result, the offers of the other variants can be of other Sellers. Since 4.0.0
   */
  sellerId?: Maybe<Scalars['ID']['output']>;
  sku: Scalars['String']['output'];
  slug: Scalars['String']['output'];
  /** An array of ids of the Stores which have this result */
  storeIds: Array<Scalars['ID']['output']>;
};

export type SearchResultAsset = {
  __typename?: 'SearchResultAsset';
  focalPoint?: Maybe<Coordinate>;
  id: Scalars['ID']['output'];
  preview: Scalars['String']['output'];
};

/**
 * The price of a search result product, either as a range or as a single price. It is the price of
 * the default offer (the buy box) in the Market of the request. A variant without a price in the
 * Market has a null price, and is sorted after the variants with a price.
 */
export type SearchResultPrice = PriceRange | SinglePrice;

export type SearchResultSortParameter = {
  name?: InputMaybe<SortOrder>;
  price?: InputMaybe<SortOrder>;
};

export type Seller = Node & {
  __typename?: 'Seller';
  /** The country the Seller's goods are taxed from, as an ISO 3166-1 alpha-2 code: its default tax origin. Since 4.0.0 */
  countryCode?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  /** The Seller's tax origins in single Markets, which override countryCode there. Since 4.0.0 */
  taxOrigins: Array<SellerTaxOrigin>;
  translations: Array<SellerTranslation>;
  updatedAt: Scalars['DateTime']['output'];
};

export type SellerFilterParameter = {
  _and?: InputMaybe<Array<SellerFilterParameter>>;
  _or?: InputMaybe<Array<SellerFilterParameter>>;
  /** The country the Seller's goods are taxed from, as an ISO 3166-1 alpha-2 code: its default tax origin. Since 4.0.0 */
  countryCode?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  name?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type SellerList = PaginatedList & {
  __typename?: 'SellerList';
  items: Array<Seller>;
  totalItems: Scalars['Int']['output'];
};

export type SellerListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<SellerFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<SellerSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type SellerSortParameter = {
  /** The country the Seller's goods are taxed from, as an ISO 3166-1 alpha-2 code: its default tax origin. Since 4.0.0 */
  countryCode?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

/**
 * The tax origin of a Seller in one Market: the country the Seller's goods are taxed from when they
 * are sold there.
 *
 * Since 4.0.0
 */
export type SellerTaxOrigin = {
  __typename?: 'SellerTaxOrigin';
  countryCode: Scalars['String']['output'];
  market: Market;
};

/**
 * Sets the tax origin of a Seller in one Market. A countryCode of null removes it, so that the
 * Seller's own countryCode applies there.
 *
 * Since 4.0.0
 */
export type SellerTaxOriginInput = {
  countryCode?: InputMaybe<Scalars['String']['input']>;
  marketId: Scalars['ID']['input'];
};

/**
 * Holds a Seller's localized custom field values for one language.
 * The Seller's own fields, such as `name`, are not translated.
 */
export type SellerTranslation = {
  __typename?: 'SellerTranslation';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  updatedAt: Scalars['DateTime']['output'];
};

export type SellerTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
};

export type ServerConfig = {
  __typename?: 'ServerConfig';
  /** The AuthenticationStrategies configured for the Admin API, in the order of the `adminAuthenticationStrategy` auth option. */
  adminAuthenticationStrategies: Array<AdminAuthenticationStrategy>;
  /**
   * This field is deprecated in v2.2 in favor of the entityCustomFields field,
   * which allows custom fields to be defined on user-supplies entities.
   */
  customFieldConfig: CustomFields;
  /** The number of CustomerPools. With one pool, every Store shares one customer base. Since 4.0.0 */
  customerPoolCount: Scalars['Int']['output'];
  entityCustomFields: Array<EntityCustomFields>;
  moneyStrategyPrecision: Scalars['Int']['output'];
  orderProcess: Array<OrderProcessState>;
  permissions: Array<PermissionDefinition>;
  permittedAssetTypes: Array<Scalars['String']['output']>;
};

export type SetCollectionsStoreListingInput = {
  collectionIds: Array<Scalars['ID']['input']>;
  status: StoreListingStatus;
  storeIds: Array<Scalars['ID']['input']>;
};

export type SetCustomerForDraftOrderResult = EmailAddressConflictError | Order;

export type SetListingStockInput = {
  /** The ID of the Listing */
  id: Scalars['ID']['input'];
  /** A StockLocation of the Seller. Can be left out if the Seller has only one */
  stockLocationId?: InputMaybe<Scalars['ID']['input']>;
  stockOnHand: Scalars['Int']['input'];
};

export type SetOrderCustomerInput = {
  customerId: Scalars['ID']['input'];
  note?: InputMaybe<Scalars['String']['input']>;
  orderId: Scalars['ID']['input'];
};

export type SetOrderMarketResult = Order | OrderInterceptorError | OrderLinesNotPurchasableError | OrderModificationError | ShippingCountryNotInMarketError;

export type SetOrderShippingMethodResult = IneligibleShippingMethodError | NoActiveOrderError | Order | OrderModificationError;

export type SetProductVariantsStoreListingInput = {
  productVariantIds: Array<Scalars['ID']['input']>;
  status: StoreListingStatus;
  storeIds: Array<Scalars['ID']['input']>;
};

export type SetProductsStoreListingInput = {
  productIds: Array<Scalars['ID']['input']>;
  status: StoreListingStatus;
  storeIds: Array<Scalars['ID']['input']>;
};

export type SetSettingsStoreValueResult = {
  __typename?: 'SetSettingsStoreValueResult';
  error?: Maybe<Scalars['String']['output']>;
  key: Scalars['String']['output'];
  result: Scalars['Boolean']['output'];
};

export type SettingsStoreFieldDefinition = {
  __typename?: 'SettingsStoreFieldDefinition';
  currentValue?: Maybe<Scalars['JSON']['output']>;
  key: Scalars['String']['output'];
  readonly: Scalars['Boolean']['output'];
  scopeType: SettingsStoreScopeType;
};

export type SettingsStoreInput = {
  key: Scalars['String']['input'];
  value: Scalars['JSON']['input'];
};

export enum SettingsStoreScopeType {
  CUSTOM = 'CUSTOM',
  GLOBAL = 'GLOBAL',
  STORE = 'STORE',
  USER = 'USER',
  USER_AND_STORE = 'USER_AND_STORE'
}

/** Returned if the Payment settlement fails */
export type SettlePaymentError = ErrorResult & {
  __typename?: 'SettlePaymentError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  paymentErrorMessage: Scalars['String']['output'];
};

export type SettlePaymentResult = OrderStateTransitionError | Payment | PaymentStateTransitionError | SettlePaymentError;

export type SettleRefundInput = {
  id: Scalars['ID']['input'];
  transactionId: Scalars['String']['input'];
};

export type SettleRefundResult = Refund | RefundStateTransitionError;

/**
 * Returned when an Order can't move to another Market because its shipping address is in a country
 * which that Market does not ship to. Nothing is changed. Since 4.0.0
 */
export type ShippingCountryNotInMarketError = ErrorResult & {
  __typename?: 'ShippingCountryNotInMarketError';
  countryCode: Scalars['String']['output'];
  errorCode: ErrorCode;
  marketCode: Scalars['String']['output'];
  message: Scalars['String']['output'];
};

export type ShippingLine = {
  __typename?: 'ShippingLine';
  customFields?: Maybe<Scalars['JSON']['output']>;
  discountedPrice: Scalars['Money']['output'];
  discountedPriceWithTax: Scalars['Money']['output'];
  discounts: Array<Discount>;
  id: Scalars['ID']['output'];
  price: Scalars['Money']['output'];
  priceWithTax: Scalars['Money']['output'];
  /** The Seller of the sellerId. Since 4.0.0 */
  seller?: Maybe<Seller>;
  /**
   * The ID of the Seller which owns the ShippingMethod, and ships only its own lines with it. Null for a
   * ShippingMethod of the shop. Since 4.0.0
   */
  sellerId?: Maybe<Scalars['ID']['output']>;
  /**
   * Null for a shipping line with no ShippingMethod, such as the shipping of an order imported
   * from another platform. Its price is fixed.
   */
  shippingMethod?: Maybe<ShippingMethod>;
  /** The code of the chosen ShippingOption, as returned by the ShippingCalculator. Null when the calculator returns a single result without a code. */
  shippingOptionCode?: Maybe<Scalars['String']['output']>;
  /** The name of the chosen ShippingOption, as returned by the ShippingCalculator the last time the ShippingLine was priced */
  shippingOptionName?: Maybe<Scalars['String']['output']>;
  taxLines: Array<TaxLine>;
};

export type ShippingMethod = Node & {
  __typename?: 'ShippingMethod';
  /**
   * Whether a Store-owned method also ships the lines of Sellers. Otherwise it ships only the
   * shop's own lines, and a Seller's method only that Seller's lines. Since 4.0.0
   */
  availableToSellers: Scalars['Boolean']['output'];
  calculator: ConfigurableOperation;
  checker: ConfigurableOperation;
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  fulfillmentHandlerCode: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  /** The Store or Seller which owns the ShippingMethod. Since 4.0.0 */
  owner?: Maybe<Owner>;
  translations: Array<ShippingMethodTranslation>;
  updatedAt: Scalars['DateTime']['output'];
};

export type ShippingMethodFilterParameter = {
  _and?: InputMaybe<Array<ShippingMethodFilterParameter>>;
  _or?: InputMaybe<Array<ShippingMethodFilterParameter>>;
  /**
   * Whether a Store-owned method also ships the lines of Sellers. Otherwise it ships only the
   * shop's own lines, and a Seller's method only that Seller's lines. Since 4.0.0
   */
  availableToSellers?: InputMaybe<BooleanOperators>;
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  description?: InputMaybe<StringOperators>;
  fulfillmentHandlerCode?: InputMaybe<StringOperators>;
  id?: InputMaybe<IdOperators>;
  languageCode?: InputMaybe<StringOperators>;
  name?: InputMaybe<StringOperators>;
  ownerSellerId?: InputMaybe<IdOperators>;
  ownerStoreId?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type ShippingMethodList = PaginatedList & {
  __typename?: 'ShippingMethodList';
  items: Array<ShippingMethod>;
  totalItems: Scalars['Int']['output'];
};

export type ShippingMethodListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<ShippingMethodFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<ShippingMethodSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type ShippingMethodQuote = {
  __typename?: 'ShippingMethodQuote';
  code: Scalars['String']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  /** Any optional metadata returned by the ShippingCalculator in the ShippingCalculationResult */
  metadata?: Maybe<Scalars['JSON']['output']>;
  name: Scalars['String']['output'];
  /**
   * Every ShippingOption offered by this ShippingMethod, cheapest first. A ShippingCalculator which
   * returns a single result yields one option, with the `code` the calculator gave it, or null if it
   * gave none. The `price`, `priceWithTax` and `metadata` fields above are those of the cheapest option.
   */
  options: Array<ShippingOptionQuote>;
  price: Scalars['Money']['output'];
  priceWithTax: Scalars['Money']['output'];
  /** The Seller of the sellerId. Since 4.0.0 */
  seller?: Maybe<Seller>;
  /**
   * The ID of the Seller which owns the ShippingMethod. The price is then for the lines of that Seller
   * only. Null for a ShippingMethod of the shop. Since 4.0.0
   */
  sellerId?: Maybe<Scalars['ID']['output']>;
};

export type ShippingMethodSelectionInput = {
  shippingMethodId: Scalars['ID']['input'];
  /** The `code` of one of the ShippingMethod's options. If omitted, the cheapest option is used. */
  shippingOptionCode?: InputMaybe<Scalars['String']['input']>;
};

export type ShippingMethodSortParameter = {
  /**
   * Whether a Store-owned method also ships the lines of Sellers. Otherwise it ships only the
   * shop's own lines, and a Seller's method only that Seller's lines. Since 4.0.0
   */
  availableToSellers?: InputMaybe<SortOrder>;
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  description?: InputMaybe<SortOrder>;
  fulfillmentHandlerCode?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type ShippingMethodTranslation = {
  __typename?: 'ShippingMethodTranslation';
  createdAt: Scalars['DateTime']['output'];
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  languageCode: LanguageCode;
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type ShippingMethodTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
};

/**
 * One priced option offered by a ShippingMethod, such as a carrier service ("UPS Ground",
 * "UPS Next Day Air") returned by a carrier API.
 */
export type ShippingOptionQuote = {
  __typename?: 'ShippingOptionQuote';
  /** Identifies the option within its ShippingMethod. Pass it as the `shippingOptionCode` of a ShippingMethodSelectionInput to select this option. */
  code?: Maybe<Scalars['String']['output']>;
  metadata?: Maybe<Scalars['JSON']['output']>;
  name?: Maybe<Scalars['String']['output']>;
  price: Scalars['Money']['output'];
  priceWithTax: Scalars['Money']['output'];
};

/** The price value where the result has a single price */
export type SinglePrice = {
  __typename?: 'SinglePrice';
  value: Scalars['Money']['output'];
};

export type SlugForEntityInput = {
  entityId?: InputMaybe<Scalars['ID']['input']>;
  entityName: Scalars['String']['input'];
  fieldName: Scalars['String']['input'];
  inputValue: Scalars['String']['input'];
};

export enum SortOrder {
  ASC = 'ASC',
  DESC = 'DESC'
}

export type StockAdjustment = Node & StockMovement & {
  __typename?: 'StockAdjustment';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  productVariant: ProductVariant;
  quantity: Scalars['Int']['output'];
  type: StockMovementType;
  updatedAt: Scalars['DateTime']['output'];
};

export type StockLevel = Node & {
  __typename?: 'StockLevel';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  stockAllocated: Scalars['Int']['output'];
  stockLocation: StockLocation;
  stockLocationId: Scalars['ID']['output'];
  stockOnHand: Scalars['Int']['output'];
  /**
   * Whether inventory is tracked for this ProductVariant at this StockLocation. INHERIT defers to
   * the ProductVariant's `trackInventory`, and then to the Store's.
   */
  trackInventory: GlobalFlag;
  /**
   * Whether inventory is tracked at this StockLevel in the active Store, with INHERIT resolved
   * against the ProductVariant and the Store.
   */
  tracksInventory: Scalars['Boolean']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type StockLevelInput = {
  stockLocationId: Scalars['ID']['input'];
  /**
   * Omit to leave the stock on hand unchanged, e.g. when only changing `trackInventory`.
   * Required before v4.0.
   */
  stockOnHand?: InputMaybe<Scalars['Int']['input']>;
  trackInventory?: InputMaybe<GlobalFlag>;
};

export type StockLocation = Node & {
  __typename?: 'StockLocation';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  /** The Store which owns the location and edits it and its stock */
  owner?: Maybe<Owner>;
  updatedAt: Scalars['DateTime']['output'];
};

export type StockLocationFilterParameter = {
  _and?: InputMaybe<Array<StockLocationFilterParameter>>;
  _or?: InputMaybe<Array<StockLocationFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  description?: InputMaybe<StringOperators>;
  id?: InputMaybe<IdOperators>;
  name?: InputMaybe<StringOperators>;
  ownerSellerId?: InputMaybe<IdOperators>;
  ownerStoreId?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type StockLocationList = PaginatedList & {
  __typename?: 'StockLocationList';
  items: Array<StockLocation>;
  totalItems: Scalars['Int']['output'];
};

export type StockLocationListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<StockLocationFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<StockLocationSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type StockLocationSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  description?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type StockLocationsToStoresInput = {
  stockLocationIds: Array<Scalars['ID']['input']>;
  storeIds: Array<Scalars['ID']['input']>;
};

export type StockMovement = {
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  productVariant: ProductVariant;
  quantity: Scalars['Int']['output'];
  type: StockMovementType;
  updatedAt: Scalars['DateTime']['output'];
};

export type StockMovementItem = Allocation | Cancellation | Release | Return | Sale | StockAdjustment;

export type StockMovementList = {
  __typename?: 'StockMovementList';
  items: Array<StockMovementItem>;
  totalItems: Scalars['Int']['output'];
};

export type StockMovementListOptions = {
  skip?: InputMaybe<Scalars['Int']['input']>;
  take?: InputMaybe<Scalars['Int']['input']>;
  type?: InputMaybe<StockMovementType>;
};

export enum StockMovementType {
  ADJUSTMENT = 'ADJUSTMENT',
  ALLOCATION = 'ALLOCATION',
  CANCELLATION = 'CANCELLATION',
  RELEASE = 'RELEASE',
  RETURN = 'RETURN',
  SALE = 'SALE'
}

/**
 * Units of a ProductVariant which are held for a limited time, so that they cannot be sold to someone
 * else: for the line of an active Order, or for a hold made by a plugin. Since 4.0.0
 */
export type StockReservation = Node & {
  __typename?: 'StockReservation';
  createdAt: Scalars['DateTime']['output'];
  expiresAt: Scalars['DateTime']['output'];
  /** The key of a hold made by a plugin, for example `quote:42`, or null for the reservation of an OrderLine */
  holder?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  /** The Order of the line which holds the reservation, or null for a hold made by a plugin */
  orderId?: Maybe<Scalars['ID']['output']>;
  orderLineId?: Maybe<Scalars['ID']['output']>;
  productVariantId: Scalars['ID']['output'];
  quantity: Scalars['Int']['output'];
  /** The Seller of the offer whose stock is reserved, or null for the shop's own offer */
  sellerId?: Maybe<Scalars['ID']['output']>;
  updatedAt: Scalars['DateTime']['output'];
};

/**
 * A brand's or tenant's order book, team and merchandising. It sells into one or more Markets,
 * through one or more SalesChannels, and its customers come from one CustomerPool. See the Store
 * entity.
 *
 * Since 4.0.0
 */
export type Store = Node & {
  __typename?: 'Store';
  /** A unique code which identifies the Store, for example in the Store header of a request */
  code: Scalars['String']['output'];
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  /** The language of the Store's admin contexts, which have no Market */
  defaultLanguageCode: LanguageCode;
  /** The Market of requests which name none */
  defaultMarket: Market;
  /** The SalesChannel of admin requests in the Store */
  defaultSalesChannel: SalesChannel;
  /**
   * Which global Products and Collections, those without an owner, the Store lists. Under ALL_EXCEPT
   * it lists every one, also those without a row in the Store, and a PAUSED row takes one off sale.
   * Under ONLY it lists those with a row. Products and Collections the Store owns are always listed
   */
  globalCatalog: AssortmentMode;
  id: Scalars['ID']['output'];
  markets: MarketList;
  /** The stock level below which a variant with useStoreOutOfStockThreshold may not be sold */
  outOfStockThreshold: Scalars['Int']['output'];
  /** The CustomerPool which the Store's customers come from */
  pool: CustomerPool;
  /** Needs the ReadSettings or ReadSalesChannel permission */
  salesChannels: SalesChannelList;
  /** Whether inventory is tracked for the variants whose trackInventory is INHERIT */
  trackInventory: Scalars['Boolean']['output'];
  updatedAt: Scalars['DateTime']['output'];
};


/**
 * A brand's or tenant's order book, team and merchandising. It sells into one or more Markets,
 * through one or more SalesChannels, and its customers come from one CustomerPool. See the Store
 * entity.
 *
 * Since 4.0.0
 */
export type StoreMarketsArgs = {
  options?: InputMaybe<MarketListOptions>;
};


/**
 * A brand's or tenant's order book, team and merchandising. It sells into one or more Markets,
 * through one or more SalesChannels, and its customers come from one CustomerPool. See the Store
 * entity.
 *
 * Since 4.0.0
 */
export type StoreSalesChannelsArgs = {
  options?: InputMaybe<SalesChannelListOptions>;
};

export type StoreFilterParameter = {
  _and?: InputMaybe<Array<StoreFilterParameter>>;
  _or?: InputMaybe<Array<StoreFilterParameter>>;
  /** A unique code which identifies the Store, for example in the Store header of a request */
  code?: InputMaybe<StringOperators>;
  createdAt?: InputMaybe<DateOperators>;
  /** The language of the Store's admin contexts, which have no Market */
  defaultLanguageCode?: InputMaybe<StringOperators>;
  /**
   * Which global Products and Collections, those without an owner, the Store lists. Under ALL_EXCEPT
   * it lists every one, also those without a row in the Store, and a PAUSED row takes one off sale.
   * Under ONLY it lists those with a row. Products and Collections the Store owns are always listed
   */
  globalCatalog?: InputMaybe<StringOperators>;
  id?: InputMaybe<IdOperators>;
  /** The stock level below which a variant with useStoreOutOfStockThreshold may not be sold */
  outOfStockThreshold?: InputMaybe<NumberOperators>;
  /** Whether inventory is tracked for the variants whose trackInventory is INHERIT */
  trackInventory?: InputMaybe<BooleanOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type StoreList = PaginatedList & {
  __typename?: 'StoreList';
  items: Array<Store>;
  totalItems: Scalars['Int']['output'];
};

export type StoreListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<StoreFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<StoreSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

/**
 * Whether a Store sells a Product or a Collection, or the shop's offer of a ProductVariant.
 *
 * Since 4.0.0
 */
export enum StoreListingStatus {
  /** In the Store and on sale, if it is enabled too */
  LISTED = 'LISTED',
  /** Not in the Store */
  NOT_LISTED = 'NOT_LISTED',
  /** In the Store, taken off sale */
  PAUSED = 'PAUSED'
}

/**
 * The number of variants of a Product which the shop lists, has paused, or has not listed in a Store.
 *
 * Since 4.0.0
 */
export type StoreListingVariantCounts = {
  __typename?: 'StoreListingVariantCounts';
  listed: Scalars['Int']['output'];
  notListed: Scalars['Int']['output'];
  paused: Scalars['Int']['output'];
};

export type StoreReadinessFinding = {
  __typename?: 'StoreReadinessFinding';
  /** A namespaced code, such as store.market.no-default-tax-zone. */
  code: Scalars['String']['output'];
  countryCode?: Maybe<Scalars['String']['output']>;
  /** The ID of the entity the finding is about. */
  entityId?: Maybe<Scalars['ID']['output']>;
  /** The type of the entity the finding is about, such as Market or Zone. */
  entityType?: Maybe<Scalars['String']['output']>;
  fixes: Array<StoreReadinessFix>;
  /** The finding, in the language of the request. */
  message: Scalars['String']['output'];
  /** The Market and the count of a store.market.missing-prices finding. */
  missingPrices?: Maybe<StoreReadinessMissingPrices>;
  severity: StoreReadinessSeverity;
  /** The Store the finding is about. Null for the setup that no Store owns, such as a global Zone. */
  storeId?: Maybe<Scalars['ID']['output']>;
  taxCategoryId?: Maybe<Scalars['ID']['output']>;
};

/**
 * A change that fixes a finding. The id names the change, such as tax-rate.create, and the input holds
 * the values it needs. Some inputs are templates, and the description says which values to fill in. IDs
 * in the input are database IDs, which differ from the Admin API's IDs only when an EntityIdStrategy
 * encodes them.
 */
export type StoreReadinessFix = {
  __typename?: 'StoreReadinessFix';
  /** What the change does, in the language of the request. */
  description: Scalars['String']['output'];
  /** A namespaced id of the change, such as tax-rate.create or zone.update-members. */
  id: Scalars['String']['output'];
  input: Scalars['JSON']['output'];
};

/** A page of the variants without a catalog price in one Market, and the Market. */
export type StoreReadinessMissingPriceList = {
  __typename?: 'StoreReadinessMissingPriceList';
  currencyCode: CurrencyCode;
  items: Array<ProductVariant>;
  marketCode: Scalars['String']['output'];
  marketId: Scalars['ID']['output'];
  storeId: Scalars['ID']['output'];
  totalItems: Scalars['Int']['output'];
};

/** The listed variants without a catalog price in one Market. storeReadinessMissingPrices lists them. */
export type StoreReadinessMissingPrices = {
  __typename?: 'StoreReadinessMissingPrices';
  currencyCode: CurrencyCode;
  marketCode: Scalars['String']['output'];
  marketId: Scalars['ID']['output'];
  storeId: Scalars['ID']['output'];
  /** How many listed variants have no catalog price in the Market. */
  totalItems: Scalars['Int']['output'];
};

export type StoreReadinessReport = {
  __typename?: 'StoreReadinessReport';
  findings: Array<StoreReadinessFinding>;
  /** True when no finding has the severity ERROR. */
  ready: Scalars['Boolean']['output'];
};

export enum StoreReadinessSeverity {
  ERROR = 'ERROR',
  WARNING = 'WARNING'
}

export type StoreSortParameter = {
  /** A unique code which identifies the Store, for example in the Store header of a request */
  code?: InputMaybe<SortOrder>;
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  /** The stock level below which a variant with useStoreOutOfStockThreshold may not be sold */
  outOfStockThreshold?: InputMaybe<SortOrder>;
  /** Whether inventory is tracked for the variants whose trackInventory is INHERIT */
  trackInventory?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type StringCustomFieldConfig = CustomField & {
  __typename?: 'StringCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  length?: Maybe<Scalars['Int']['output']>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  options?: Maybe<Array<StringFieldOption>>;
  pattern?: Maybe<Scalars['String']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type StringFieldOption = {
  __typename?: 'StringFieldOption';
  label?: Maybe<Array<LocalizedString>>;
  value: Scalars['String']['output'];
};

/** Operators for filtering on a list of String fields */
export type StringListOperators = {
  inList: Scalars['String']['input'];
};

/** Operators for filtering on a String field */
export type StringOperators = {
  contains?: InputMaybe<Scalars['String']['input']>;
  eq?: InputMaybe<Scalars['String']['input']>;
  in?: InputMaybe<Array<Scalars['String']['input']>>;
  isNull?: InputMaybe<Scalars['Boolean']['input']>;
  notContains?: InputMaybe<Scalars['String']['input']>;
  notEq?: InputMaybe<Scalars['String']['input']>;
  notIn?: InputMaybe<Array<Scalars['String']['input']>>;
  regex?: InputMaybe<Scalars['String']['input']>;
};

export type StringStructFieldConfig = StructField & {
  __typename?: 'StringStructFieldConfig';
  description?: Maybe<Array<LocalizedString>>;
  label?: Maybe<Array<LocalizedString>>;
  length?: Maybe<Scalars['Int']['output']>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  options?: Maybe<Array<StringFieldOption>>;
  pattern?: Maybe<Scalars['String']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type StructCustomFieldConfig = CustomField & {
  __typename?: 'StructCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  fields: Array<StructFieldConfig>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type StructField = {
  description?: Maybe<Array<LocalizedString>>;
  label?: Maybe<Array<LocalizedString>>;
  list?: Maybe<Scalars['Boolean']['output']>;
  name: Scalars['String']['output'];
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type StructFieldConfig = BooleanStructFieldConfig | DateTimeStructFieldConfig | FloatStructFieldConfig | IntStructFieldConfig | StringStructFieldConfig | TextStructFieldConfig;

/** Indicates that an operation succeeded, where we do not want to return any more specific information. */
export type Success = {
  __typename?: 'Success';
  success: Scalars['Boolean']['output'];
};

export type Surcharge = Node & {
  __typename?: 'Surcharge';
  createdAt: Scalars['DateTime']['output'];
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  price: Scalars['Money']['output'];
  priceWithTax: Scalars['Money']['output'];
  sku?: Maybe<Scalars['String']['output']>;
  /**
   * Who owns the Surcharge: `INTENT` for one that an admin or a plugin added, `PRICING` for a part
   * that the OrderPricingStrategy returned. Each pricing run replaces the values of the `PRICING`
   * surcharges, and they keep their IDs while the strategy returns as many.
   */
  source: SurchargeSource;
  taxLines: Array<TaxLine>;
  taxRate: Scalars['Float']['output'];
  /** `surcharge` by default, or a type that an OrderPricingStrategy sets, such as `rounding` or `fee` */
  type: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type SurchargeInput = {
  description: Scalars['String']['input'];
  price: Scalars['Money']['input'];
  priceIncludesTax: Scalars['Boolean']['input'];
  sku?: InputMaybe<Scalars['String']['input']>;
  taxDescription?: InputMaybe<Scalars['String']['input']>;
  taxRate?: InputMaybe<Scalars['Float']['input']>;
};

export enum SurchargeSource {
  INTENT = 'INTENT',
  PRICING = 'PRICING'
}

export type Tag = Node & {
  __typename?: 'Tag';
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  updatedAt: Scalars['DateTime']['output'];
  value: Scalars['String']['output'];
};

export type TagFilterParameter = {
  _and?: InputMaybe<Array<TagFilterParameter>>;
  _or?: InputMaybe<Array<TagFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
  value?: InputMaybe<StringOperators>;
};

export type TagList = PaginatedList & {
  __typename?: 'TagList';
  items: Array<Tag>;
  totalItems: Scalars['Int']['output'];
};

export type TagListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<TagFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<TagSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type TagSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
  value?: InputMaybe<SortOrder>;
};

export type TaxCategory = Node & {
  __typename?: 'TaxCategory';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  isDefault: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
};

export type TaxCategoryFilterParameter = {
  _and?: InputMaybe<Array<TaxCategoryFilterParameter>>;
  _or?: InputMaybe<Array<TaxCategoryFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  isDefault?: InputMaybe<BooleanOperators>;
  name?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type TaxCategoryList = PaginatedList & {
  __typename?: 'TaxCategoryList';
  items: Array<TaxCategory>;
  totalItems: Scalars['Int']['output'];
};

export type TaxCategoryListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<TaxCategoryFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<TaxCategorySortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type TaxCategorySortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  isDefault?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};

export type TaxLine = {
  __typename?: 'TaxLine';
  /**
   * The tax of the whole item (OrderLine, ShippingLine, Surcharge or Charge) for this TaxLine. The
   * amounts of an item's tax lines add up to its price with tax minus its price without tax.
   * `taxRate` is the nominal rate, for display.
   */
  amount: Scalars['Money']['output'];
  /** The tax code of an ERP or tax engine, if it sets one. The tax summary groups by it. */
  code?: Maybe<Scalars['String']['output']>;
  description: Scalars['String']['output'];
  taxRate: Scalars['Float']['output'];
};

export type TaxRate = Node & {
  __typename?: 'TaxRate';
  category: TaxCategory;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  customerGroup?: Maybe<CustomerGroup>;
  enabled: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  /** The owner of the TaxRate: global, and applied in every Store, or a Store. Since 4.0.0 */
  owner?: Maybe<Owner>;
  region?: Maybe<Region>;
  updatedAt: Scalars['DateTime']['output'];
  value: Scalars['Float']['output'];
  zone?: Maybe<Zone>;
};

export type TaxRateFilterParameter = {
  _and?: InputMaybe<Array<TaxRateFilterParameter>>;
  _or?: InputMaybe<Array<TaxRateFilterParameter>>;
  categoryId?: InputMaybe<IdOperators>;
  createdAt?: InputMaybe<DateOperators>;
  enabled?: InputMaybe<BooleanOperators>;
  id?: InputMaybe<IdOperators>;
  name?: InputMaybe<StringOperators>;
  regionId?: InputMaybe<IdOperators>;
  updatedAt?: InputMaybe<DateOperators>;
  value?: InputMaybe<NumberOperators>;
  zoneId?: InputMaybe<IdOperators>;
};

export type TaxRateList = PaginatedList & {
  __typename?: 'TaxRateList';
  items: Array<TaxRate>;
  totalItems: Scalars['Int']['output'];
};

export type TaxRateListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<TaxRateFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<TaxRateSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type TaxRateSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  enabled?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
  value?: InputMaybe<SortOrder>;
};

export type TestEligibleShippingMethodsInput = {
  lines: Array<TestShippingMethodOrderLineInput>;
  shippingAddress: CreateAddressInput;
};

export type TestShippingMethodInput = {
  calculator: ConfigurableOperationInput;
  checker: ConfigurableOperationInput;
  lines: Array<TestShippingMethodOrderLineInput>;
  shippingAddress: CreateAddressInput;
};

export type TestShippingMethodOrderLineInput = {
  productVariantId: Scalars['ID']['input'];
  quantity: Scalars['Int']['input'];
};

export type TestShippingMethodQuote = {
  __typename?: 'TestShippingMethodQuote';
  metadata?: Maybe<Scalars['JSON']['output']>;
  price: Scalars['Money']['output'];
  priceWithTax: Scalars['Money']['output'];
};

export type TestShippingMethodResult = {
  __typename?: 'TestShippingMethodResult';
  eligible: Scalars['Boolean']['output'];
  /** Every option returned by the ShippingCalculator, cheapest first */
  options: Array<ShippingOptionQuote>;
  /** The cheapest option */
  quote?: Maybe<TestShippingMethodQuote>;
};

export type TextCustomFieldConfig = CustomField & {
  __typename?: 'TextCustomFieldConfig';
  deprecated?: Maybe<Scalars['Boolean']['output']>;
  deprecationReason?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Array<LocalizedString>>;
  internal?: Maybe<Scalars['Boolean']['output']>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nullable?: Maybe<Scalars['Boolean']['output']>;
  readonly?: Maybe<Scalars['Boolean']['output']>;
  requiresPermission?: Maybe<Array<Permission>>;
  scope: CustomFieldScope;
  secret?: Maybe<Scalars['Boolean']['output']>;
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type TextStructFieldConfig = StructField & {
  __typename?: 'TextStructFieldConfig';
  description?: Maybe<Array<LocalizedString>>;
  label?: Maybe<Array<LocalizedString>>;
  list: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  type: Scalars['String']['output'];
  ui?: Maybe<Scalars['JSON']['output']>;
};

export type TransitionFulfillmentToStateResult = Fulfillment | FulfillmentStateTransitionError;

export type TransitionOrderToStateResult = Order | OrderLinesNotPurchasableError | OrderStateTransitionError;

export type TransitionPaymentToStateResult = Payment | PaymentStateTransitionError;

/**
 * A line of an Order which can't be bought, with the reason. See `OrderLinesNotPurchasableError`.
 * Since 4.0.0
 */
export type UnpurchasableOrderLine = {
  __typename?: 'UnpurchasableOrderLine';
  orderLineId: Scalars['ID']['output'];
  productVariantId: Scalars['ID']['output'];
  reason: NotPurchasableCause;
};

export type UpdateActiveAdministratorInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  emailAddress?: InputMaybe<Scalars['String']['input']>;
  firstName?: InputMaybe<Scalars['String']['input']>;
  lastName?: InputMaybe<Scalars['String']['input']>;
  password?: InputMaybe<Scalars['String']['input']>;
};

/**
 * Input used to update an Address.
 *
 * The countryCode must correspond to a `code` property of a Country that has been defined in the
 * Vendure server. The `code` property is typically a 2-character ISO code such as "GB", "US", "DE" etc.
 * If an invalid code is passed, the mutation will fail.
 */
export type UpdateAddressInput = {
  city?: InputMaybe<Scalars['String']['input']>;
  company?: InputMaybe<Scalars['String']['input']>;
  countryCode?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  defaultBillingAddress?: InputMaybe<Scalars['Boolean']['input']>;
  defaultShippingAddress?: InputMaybe<Scalars['Boolean']['input']>;
  fullName?: InputMaybe<Scalars['String']['input']>;
  id: Scalars['ID']['input'];
  phoneNumber?: InputMaybe<Scalars['String']['input']>;
  postalCode?: InputMaybe<Scalars['String']['input']>;
  province?: InputMaybe<Scalars['String']['input']>;
  streetLine1?: InputMaybe<Scalars['String']['input']>;
  streetLine2?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateAdministratorInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  emailAddress?: InputMaybe<Scalars['String']['input']>;
  /**
   * Disables or re-enables the Administrator's User. Disabling ends its sessions. ApiKeys it
   * created are not affected. An Administrator cannot disable themselves, nor the last
   * enabled SuperAdmin.
   *
   * Since 4.0.0
   */
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  firstName?: InputMaybe<Scalars['String']['input']>;
  id: Scalars['ID']['input'];
  lastName?: InputMaybe<Scalars['String']['input']>;
  password?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateApiKeyInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  /** ID of the ApiKey */
  id: Scalars['ID']['input'];
  translations?: InputMaybe<Array<UpdateApiKeyTranslationInput>>;
};

export type UpdateApiKeyTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  /** A descriptive name so you can remind yourself where the API-Key gets used */
  name?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateAssetInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  focalPoint?: InputMaybe<CoordinateInput>;
  id: Scalars['ID']['input'];
  name?: InputMaybe<Scalars['String']['input']>;
  tags?: InputMaybe<Array<Scalars['String']['input']>>;
  translations?: InputMaybe<Array<AssetTranslationInput>>;
};

export type UpdateCollectionInput = {
  assetIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  featuredAssetId?: InputMaybe<Scalars['ID']['input']>;
  filters?: InputMaybe<Array<ConfigurableOperationInput>>;
  id: Scalars['ID']['input'];
  inheritFilters?: InputMaybe<Scalars['Boolean']['input']>;
  isPrivate?: InputMaybe<Scalars['Boolean']['input']>;
  parentId?: InputMaybe<Scalars['ID']['input']>;
  translations?: InputMaybe<Array<UpdateCollectionTranslationInput>>;
};

export type UpdateCollectionTranslationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  languageCode: LanguageCode;
  name?: InputMaybe<Scalars['String']['input']>;
  slug?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateCountryInput = {
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['ID']['input'];
  translations?: InputMaybe<Array<CountryTranslationInput>>;
};

export type UpdateCustomerGroupInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
  name?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateCustomerInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  emailAddress?: InputMaybe<Scalars['String']['input']>;
  firstName?: InputMaybe<Scalars['String']['input']>;
  id: Scalars['ID']['input'];
  lastName?: InputMaybe<Scalars['String']['input']>;
  phoneNumber?: InputMaybe<Scalars['String']['input']>;
  title?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateCustomerNoteInput = {
  note: Scalars['String']['input'];
  noteId: Scalars['ID']['input'];
};

export type UpdateCustomerPoolInput = {
  code?: InputMaybe<Scalars['String']['input']>;
  id: Scalars['ID']['input'];
};

export type UpdateCustomerResult = Customer | EmailAddressConflictError;

export type UpdateFacetInput = {
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
  isPrivate?: InputMaybe<Scalars['Boolean']['input']>;
  translations?: InputMaybe<Array<FacetTranslationInput>>;
};

export type UpdateFacetValueInput = {
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
  translations?: InputMaybe<Array<FacetValueTranslationInput>>;
};

export type UpdateGlobalSettingsInput = {
  availableLanguages?: InputMaybe<Array<LanguageCode>>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
};

export type UpdateMarketInput = {
  availableLanguageCodes?: InputMaybe<Array<LanguageCode>>;
  code?: InputMaybe<Scalars['String']['input']>;
  countryIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  currencyCode?: InputMaybe<CurrencyCode>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  defaultLanguageCode?: InputMaybe<LanguageCode>;
  defaultShippingZoneId?: InputMaybe<Scalars['ID']['input']>;
  defaultTaxZoneId?: InputMaybe<Scalars['ID']['input']>;
  id: Scalars['ID']['input'];
  pricesIncludeTax?: InputMaybe<Scalars['Boolean']['input']>;
  stockLocationIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  /** An empty string clears the tax country */
  taxCountryCode?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateOrderAddressInput = {
  city?: InputMaybe<Scalars['String']['input']>;
  company?: InputMaybe<Scalars['String']['input']>;
  countryCode?: InputMaybe<Scalars['String']['input']>;
  fullName?: InputMaybe<Scalars['String']['input']>;
  phoneNumber?: InputMaybe<Scalars['String']['input']>;
  postalCode?: InputMaybe<Scalars['String']['input']>;
  province?: InputMaybe<Scalars['String']['input']>;
  streetLine1?: InputMaybe<Scalars['String']['input']>;
  streetLine2?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateOrderInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
};

/** Union type of all possible errors that can occur when adding or removing items from an Order. */
export type UpdateOrderItemErrorResult = InsufficientStockError | NegativeQuantityError | OrderInterceptorError | OrderLimitError | OrderLineChangeNotAllowedError | OrderModificationError | VariantNotPurchasableError;

export type UpdateOrderItemsResult = InsufficientStockError | NegativeQuantityError | Order | OrderInterceptorError | OrderLimitError | OrderLineChangeNotAllowedError | OrderModificationError | VariantNotPurchasableError;

export type UpdateOrderNoteInput = {
  isPublic?: InputMaybe<Scalars['Boolean']['input']>;
  note?: InputMaybe<Scalars['String']['input']>;
  noteId: Scalars['ID']['input'];
};

export type UpdatePaymentMethodInput = {
  checker?: InputMaybe<ConfigurableOperationInput>;
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  handler?: InputMaybe<ConfigurableOperationInput>;
  id: Scalars['ID']['input'];
  /** The Markets of the owning Store to restrict the method to. Empty means all of them. Since 4.0.0 */
  marketIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  /** The SalesChannels of the owning Store to restrict the method to. Empty means all of them. Since 4.0.0 */
  salesChannelIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  translations?: InputMaybe<Array<PaymentMethodTranslationInput>>;
};

export type UpdatePriceListInput = {
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['ID']['input'];
  marketIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  name?: InputMaybe<Scalars['String']['input']>;
  percentageAdjustment?: InputMaybe<Scalars['Float']['input']>;
  pricesIncludeTax?: InputMaybe<Scalars['Boolean']['input']>;
  priority?: InputMaybe<Scalars['Int']['input']>;
  targets?: InputMaybe<Array<PriceListTargetInput>>;
  validFrom?: InputMaybe<Scalars['DateTime']['input']>;
  validUntil?: InputMaybe<Scalars['DateTime']['input']>;
};

export type UpdateProductInput = {
  assetIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  facetValueIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  featuredAssetId?: InputMaybe<Scalars['ID']['input']>;
  id: Scalars['ID']['input'];
  translations?: InputMaybe<Array<ProductTranslationInput>>;
};

export type UpdateProductOptionGroupInput = {
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
  translations?: InputMaybe<Array<ProductOptionGroupTranslationInput>>;
};

export type UpdateProductOptionInput = {
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
  translations?: InputMaybe<Array<ProductOptionGroupTranslationInput>>;
};

export type UpdateProductVariantInput = {
  assetIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  facetValueIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  featuredAssetId?: InputMaybe<Scalars['ID']['input']>;
  id: Scalars['ID']['input'];
  optionIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  outOfStockThreshold?: InputMaybe<Scalars['Int']['input']>;
  /**
   * The price in the active Market's currency. In a global context without a Store, it is in the
   * currency of the default Market of the Store which owns the Product, and it is refused for a
   * global Product: pass it in `prices` with its currency.
   */
  price?: InputMaybe<Scalars['Money']['input']>;
  /** Allows multiple prices to be set for the ProductVariant in different currencies. */
  prices?: InputMaybe<Array<UpdateProductVariantPriceInput>>;
  sku?: InputMaybe<Scalars['String']['input']>;
  stockLevels?: InputMaybe<Array<StockLevelInput>>;
  /**
   * The stock on hand in the default StockLocation of the active Store. In a global context without
   * a Store, that of the Store which owns the Product; for a global Product only 0 is accepted:
   * pass `stockLevels`.
   */
  stockOnHand?: InputMaybe<Scalars['Int']['input']>;
  taxCategoryId?: InputMaybe<Scalars['ID']['input']>;
  trackInventory?: InputMaybe<GlobalFlag>;
  translations?: InputMaybe<Array<ProductVariantTranslationInput>>;
  useStoreOutOfStockThreshold?: InputMaybe<Scalars['Boolean']['input']>;
};

/**
 * Used to set up update the price of a ProductVariant in a particular Market.
 * If the `delete` flag is `true`, the price will be deleted for the given Market.
 */
export type UpdateProductVariantPriceInput = {
  currencyCode: CurrencyCode;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  delete?: InputMaybe<Scalars['Boolean']['input']>;
  price: Scalars['Money']['input'];
};

export type UpdatePromotionInput = {
  actions?: InputMaybe<Array<ConfigurableOperationInput>>;
  conditions?: InputMaybe<Array<ConfigurableOperationInput>>;
  couponCode?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  endsAt?: InputMaybe<Scalars['DateTime']['input']>;
  id: Scalars['ID']['input'];
  /** The Store or Seller which owns it. When omitted, the owner is unchanged. Since 4.0.0 */
  owner?: InputMaybe<OwnerInput>;
  perCustomerUsageLimit?: InputMaybe<Scalars['Int']['input']>;
  startsAt?: InputMaybe<Scalars['DateTime']['input']>;
  translations?: InputMaybe<Array<PromotionTranslationInput>>;
  usageLimit?: InputMaybe<Scalars['Int']['input']>;
};

export type UpdatePromotionResult = DuplicateCouponCodeError | MissingConditionsError | Promotion;

export type UpdateProvinceInput = {
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['ID']['input'];
  translations?: InputMaybe<Array<ProvinceTranslationInput>>;
};

export type UpdateRoleInput = {
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  id: Scalars['ID']['input'];
  permissions?: InputMaybe<Array<Permission>>;
};

export type UpdateSalesChannelInput = {
  /** Markets of the Store. Empty means every Market of the Store */
  allowedMarketIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  /** Changing it empties the assortment list, whose meaning it reverses */
  assortment?: InputMaybe<AssortmentMode>;
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  defaultMarketId?: InputMaybe<Scalars['ID']['input']>;
  id: Scalars['ID']['input'];
  /** Stock locations of the Store. Empty means all of the Store's */
  stockLocationIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  token?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateScheduledTaskInput = {
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['String']['input'];
};

export type UpdateSellerInput = {
  /** Null clears it. Since 4.0.0 */
  countryCode?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
  name?: InputMaybe<Scalars['String']['input']>;
  /** Sets or removes the tax origins of the given Markets. The others are unchanged. Since 4.0.0 */
  taxOrigins?: InputMaybe<Array<SellerTaxOriginInput>>;
  translations?: InputMaybe<Array<SellerTranslationInput>>;
};

export type UpdateShippingMethodInput = {
  /** Whether a Store-owned method also ships the lines of Sellers; rejected for a Seller-owned method. Since 4.0.0 */
  availableToSellers?: InputMaybe<Scalars['Boolean']['input']>;
  calculator?: InputMaybe<ConfigurableOperationInput>;
  checker?: InputMaybe<ConfigurableOperationInput>;
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  fulfillmentHandler?: InputMaybe<Scalars['String']['input']>;
  id: Scalars['ID']['input'];
  /** The Store or Seller which owns it. When omitted, the owner is unchanged. Since 4.0.0 */
  owner?: InputMaybe<OwnerInput>;
  translations: Array<ShippingMethodTranslationInput>;
};

export type UpdateStockLocationInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  id: Scalars['ID']['input'];
  name?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateStoreInput = {
  /** The Store's own code. The codes of its Markets and SalesChannels are not changed. */
  code?: InputMaybe<Scalars['String']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  /** Also the default language of the Store's default Market */
  defaultLanguageCode?: InputMaybe<LanguageCode>;
  globalCatalog?: InputMaybe<AssortmentMode>;
  id: Scalars['ID']['input'];
  outOfStockThreshold?: InputMaybe<Scalars['Int']['input']>;
  /** Only available in a global context */
  poolId?: InputMaybe<Scalars['ID']['input']>;
  /** The token of the Store's default SalesChannel */
  token?: InputMaybe<Scalars['String']['input']>;
  trackInventory?: InputMaybe<Scalars['Boolean']['input']>;
};

export type UpdateTagInput = {
  id: Scalars['ID']['input'];
  value?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateTaxCategoryInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
  isDefault?: InputMaybe<Scalars['Boolean']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateTaxRateInput = {
  categoryId?: InputMaybe<Scalars['ID']['input']>;
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  customerGroupId?: InputMaybe<Scalars['ID']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['ID']['input'];
  name?: InputMaybe<Scalars['String']['input']>;
  /** The Country the rate applies to. Setting it removes the Zone. */
  regionId?: InputMaybe<Scalars['ID']['input']>;
  value?: InputMaybe<Scalars['Float']['input']>;
  /** The Zone the rate applies to. Setting it removes the Country. */
  zoneId?: InputMaybe<Scalars['ID']['input']>;
};

export type UpdateZoneInput = {
  customFields?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
  name?: InputMaybe<Scalars['String']['input']>;
};

export type User = Node & {
  __typename?: 'User';
  authenticationMethods: Array<AuthenticationMethod>;
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  /**
   * A disabled User cannot log in. ApiKeys it created are not affected.
   *
   * Since 4.0.0
   */
  enabled: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  identifier: Scalars['String']['output'];
  lastLogin?: Maybe<Scalars['DateTime']['output']>;
  /**
   * The RoleAssignments of this User: all of them if the active user could grant every one,
   * none otherwise.
   */
  roleAssignments: Array<RoleAssignment>;
  roles: Array<Role>;
  updatedAt: Scalars['DateTime']['output'];
  verified: Scalars['Boolean']['output'];
};

/**
 * A base price of a ProductVariant, or a base price which a Store lacks.
 *
 * Since 4.0.0
 */
export type VariantBasePriceSummary = {
  __typename?: 'VariantBasePriceSummary';
  currencyCode: CurrencyCode;
  /**
   * The number of other entries which the variant has in this currency, in every PriceList the context
   * can read: those of `priceListEntries` without the entry of this price.
   */
  otherEntryCount: Scalars['Int']['output'];
  /**
   * The price at quantity 1. Null if the price is missing: the variant is in the catalog of the Store,
   * listed or paused, a Market of the Store sells it in this currency, and neither the base list of the
   * Store nor the global default list has a price for it.
   */
  price?: Maybe<Scalars['Money']['output']>;
  /** The list which holds the price, or for a missing price the Store's base list */
  priceList: PriceList;
  priceListId: Scalars['ID']['output'];
  /** Whether `price` includes tax, as set on the list. Null means the Market's setting applies. */
  pricesIncludeTax?: Maybe<Scalars['Boolean']['output']>;
  store?: Maybe<Store>;
  /** The Store which owns the list. Null for a global default list and for the base list of a Seller. */
  storeId?: Maybe<Scalars['ID']['output']>;
};

/**
 * Returned when a ProductVariant cannot be bought, for example because it has no price. The `reason`
 * says why. A line already in the Order keeps its price; the error is returned for a new line, or when
 * the Order's currency changes. Since 4.0.0
 */
export type VariantNotPurchasableError = ErrorResult & {
  __typename?: 'VariantNotPurchasableError';
  errorCode: ErrorCode;
  message: Scalars['String']['output'];
  productVariantId: Scalars['ID']['output'];
  reason: NotPurchasableCause;
};

export type VerifyCustomerAccountResult = Customer | MissingPasswordError | PasswordAlreadySetError | PasswordValidationError;

export type Zone = Node & {
  __typename?: 'Zone';
  createdAt: Scalars['DateTime']['output'];
  customFields?: Maybe<Scalars['JSON']['output']>;
  id: Scalars['ID']['output'];
  members: Array<Region>;
  name: Scalars['String']['output'];
  /** The owner of the Zone: global, and usable by every Store, or a Store. Since 4.0.0 */
  owner?: Maybe<Owner>;
  updatedAt: Scalars['DateTime']['output'];
};

export type ZoneFilterParameter = {
  _and?: InputMaybe<Array<ZoneFilterParameter>>;
  _or?: InputMaybe<Array<ZoneFilterParameter>>;
  createdAt?: InputMaybe<DateOperators>;
  id?: InputMaybe<IdOperators>;
  name?: InputMaybe<StringOperators>;
  updatedAt?: InputMaybe<DateOperators>;
};

export type ZoneList = PaginatedList & {
  __typename?: 'ZoneList';
  items: Array<Zone>;
  totalItems: Scalars['Int']['output'];
};

export type ZoneListOptions = {
  /** Allows the results to be filtered */
  filter?: InputMaybe<ZoneFilterParameter>;
  /** Specifies whether multiple top-level "filter" fields should be combined with a logical AND or OR operation. Defaults to AND. */
  filterOperator?: InputMaybe<LogicalOperator>;
  /** Skips the first n results, for use in pagination */
  skip?: InputMaybe<Scalars['Int']['input']>;
  /** Specifies which properties to sort the results by */
  sort?: InputMaybe<ZoneSortParameter>;
  /** Takes n results, for use in pagination */
  take?: InputMaybe<Scalars['Int']['input']>;
};

export type ZoneSortParameter = {
  createdAt?: InputMaybe<SortOrder>;
  id?: InputMaybe<SortOrder>;
  name?: InputMaybe<SortOrder>;
  updatedAt?: InputMaybe<SortOrder>;
};
