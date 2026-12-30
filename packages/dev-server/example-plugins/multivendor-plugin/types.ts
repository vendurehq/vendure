import { ID } from '@vendure/core';

export interface MultivendorPluginOptions {
    /** The share of each seller Order which the marketplace keeps back from the transfer to the Seller. */
    platformFeePercent: number;
}

export interface CreateSellerInput {
    firstName: string;
    lastName: string;
    emailAddress: string;
    password: string;
}

export interface RegisterSellerInput {
    shopName: string;
    seller: CreateSellerInput;
    /** The variants which the Seller offers in the Store of the request */
    productVariantIds?: ID[] | null;
}
