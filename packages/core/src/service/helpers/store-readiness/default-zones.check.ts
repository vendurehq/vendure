import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';

import { Channel } from '../../../entity/channel/channel.entity';
import { Market } from '../../../entity/market/market.entity';
import { Zone } from '../../../entity/zone/zone.entity';

import {
    additionalMarkets,
    adminToolName,
    adminToolPath,
    ChannelReadinessInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';

interface DefaultZoneDetails {
    channel: Channel;
    /** A Zone the fix can suggest, when the Channel ships anywhere. */
    candidate?: Zone;
}

function setZoneFix(field: 'defaultTaxZoneId' | 'defaultShippingZoneId', details: DefaultZoneDetails) {
    if (!details.candidate) {
        return [];
    }
    return [
        {
            path: adminToolPath('update_channel'),
            input: { id: details.channel.id, input: { [field]: details.candidate.id } },
            description: `Use the zone "${details.candidate.name}", or another zone from ${adminToolName('list_zones')}.`,
        },
    ];
}

export const noDefaultTaxZone = defineError<DefaultZoneDetails>({
    code: 'store.channel.no-default-tax-zone',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel }) =>
        `Channel "${channel.code}" has no default tax zone, so tax cannot be calculated before an order has an address.`,
    fix: details => setZoneFix('defaultTaxZoneId', details),
});

export const noDefaultShippingZone = defineError<DefaultZoneDetails>({
    code: 'store.channel.no-default-shipping-zone',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel }) => `Channel "${channel.code}" has no default shipping zone.`,
    fix: details => setZoneFix('defaultShippingZoneId', details),
});

// TODO(v4-channels P11-2): add a fix entry once there is an update_market tool.
export const noMarketDefaultTaxZone = defineError<{ channel: Channel; market: Market }>({
    code: 'store.market.no-default-tax-zone',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, market }) =>
        `Market "${market.code}" of channel "${channel.code}" has no default tax zone. Set its ` +
        `"defaultTaxZoneId" with the updateMarket mutation.`,
});

/** Each further Market of the Store has a default tax Zone. */
export function checkMarketDefaultZones(input: ChannelReadinessInput): StoreReadinessFinding[] {
    const { channel } = input;
    return additionalMarkets(input)
        .filter(market => market.defaultTaxZoneId == null)
        .map(market =>
            toFinding(
                noMarketDefaultTaxZone,
                StoreReadinessSeverity.ERROR,
                { channel, market },
                { channelId: channel.id },
            ),
        );
}

/** The Channel has a default tax Zone and a default shipping Zone. */
export function checkDefaultZones({
    channel,
    shippingZones,
}: ChannelReadinessInput): StoreReadinessFinding[] {
    const findings: StoreReadinessFinding[] = [];
    // The Dashboard routes on API IDs, which an EntityIdStrategy may encode, so the link is to the list. The default zones are set on the Store's Markets.
    const target = { channelId: channel.id, dashboardUrl: '/markets' };
    const details = { channel, candidate: shippingZones[0] };
    if (!channel.defaultTaxZone) {
        findings.push(toFinding(noDefaultTaxZone, StoreReadinessSeverity.ERROR, details, target));
    }
    if (!channel.defaultShippingZone) {
        findings.push(toFinding(noDefaultShippingZone, StoreReadinessSeverity.ERROR, details, target));
    }
    return findings;
}
