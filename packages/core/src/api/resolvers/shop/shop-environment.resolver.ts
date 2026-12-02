import { Query, Resolver } from '@nestjs/graphql';

import { Channel } from '../../../entity';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver()
export class ShopEnvironmentResolver {
    @Query()
    async activeChannel(@Ctx() ctx: RequestContext): Promise<Channel> {
        // TODO(v4-channels): Returns the whole Channel: does the caller need the Store, the Market or the
        //     SalesChannel?
        return ctx.channel;
    }
}
