import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { JwtPayload } from '../../modules/auth/dto/auth.dto';

/** Con API key el límite se cuenta por key; el resto sigue por IP. */
@Injectable()
export class ApiKeyThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, any>): Promise<string> {
    const user = req.user as JwtPayload | undefined;
    return user?.apiKey
      ? Promise.resolve(`api-key:${user.apiKey.id}`)
      : super.getTracker(req);
  }
}
