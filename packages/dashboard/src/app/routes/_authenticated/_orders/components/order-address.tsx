import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { Trans } from '@lingui/react/macro';
import { ResultOf } from 'gql.tada';
import { Globe, MapPin, Phone } from 'lucide-react';

import { orderAddressFragment } from '../orders.graphql.js';

type OrderAddress = Partial<Omit<ResultOf<typeof orderAddressFragment>, 'country'>> & {
    country?: string | { code: string; name: string } | null;
};

export function OrderAddress({ address }: Readonly<{ address?: OrderAddress }>) {
    const {
        fullName,
        company,
        streetLine1,
        streetLine2,
        city,
        province,
        postalCode,
        country,
        countryCode,
        phoneNumber,
    } = address ?? {};

    const countryName = typeof country === 'string' ? country : country?.name;
    const countryCodeString = country && typeof country !== 'string' ? country?.code : countryCode;

    if (!address || Object.values(address).every(value => !value)) {
        return (
            <EmptyState
                size="sm"
                icon={<MapPin />}
                title={<Trans>No address</Trans>}
                description={
                    <Trans>
                        The address appears here once the customer or an admin adds it to the order.
                    </Trans>
                }
            />
        );
    }

    return (
        <div className="space-y-1 text-sm">
            {fullName && <p className="font-medium">{fullName}</p>}
            {company && <p className="text-sm text-muted-foreground">{company}</p>}

            <div>
                {streetLine1 && (
                    <p>
                        <bdi>{streetLine1}</bdi>
                    </p>
                )}
                {streetLine2 && (
                    <p>
                        <bdi>{streetLine2}</bdi>
                    </p>
                )}
                <p>{[city, province].filter(Boolean).join(', ')}</p>
                {postalCode && (
                    <p>
                        <bdi>{postalCode}</bdi>
                    </p>
                )}
                {country && (
                    <div className="flex items-center gap-1.5">
                        <Globe className="h-3 w-3 text-muted-foreground" />
                        <span>{countryName}</span>
                        {countryCodeString && (
                            <span className="text-xs text-muted-foreground">({countryCodeString})</span>
                        )}
                    </div>
                )}
                {phoneNumber && (
                    <>
                        <div className="flex items-center gap-1.5">
                            <Phone className="h-3 w-3 text-muted-foreground" />
                            <bdi dir="ltr" className="text-sm">
                                {phoneNumber}
                            </bdi>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
