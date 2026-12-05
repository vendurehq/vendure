import { ID } from '@vendure/core';

export interface MultivendorPluginOptions {
    platformFeePercent: number;
    platformFeeSKU: string;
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
