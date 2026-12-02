import { Query, Resolver } from '@nestjs/graphql';

import { Channel } from '../../../entity';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver()
export class ShopEnvironmentResolver {
    @Query()
    async activeChannel(@Ctx() ctx: RequestContext): Promise<Channel> {
        // TODO(v4-channels P11-2): the activeChannel query returns the Channel until the API exposes the
        //     active Store, Market and SalesChannel.
        return ctx.channel;
    }
}
