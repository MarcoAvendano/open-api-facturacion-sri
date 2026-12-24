import { Controller, Sse, MessageEvent, UseGuards } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiQuery,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import { Observable } from 'rxjs';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { JwtPayload } from '../auth/dto/auth.dto';
import { RealtimeTokenGuard } from './realtime-token.guard';
import { RealtimeService } from './realtime.service';

@ApiTags('Realtime')
@Public()
@Controller('realtime')
export class RealtimeController {
  constructor(private readonly realtimeService: RealtimeService) {}

  @Sse('events')
  @UseGuards(RealtimeTokenGuard)
  @ApiOperation({
    summary:
      'Stream SSE de eventos en tiempo real (requiere token como query param)',
  })
  @ApiQuery({ name: 'token', description: 'JWT access token', required: true })
  @ApiUnauthorizedResponse({
    description: 'Token ausente, inválido o sin acceso',
  })
  events(@CurrentUser() user: JwtPayload): Observable<MessageEvent> {
    return this.realtimeService.createConnection(
      randomUUID(),
      user,
    ) as Observable<MessageEvent>;
  }
}
