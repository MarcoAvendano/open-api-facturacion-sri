import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database';
import { AdminApiKeysController } from './admin-api-keys.controller';
import { AdminApiKeysService } from './admin-api-keys.service';
import { ApiKeysController } from './api-keys.controller';
import { ApiKeysRepository } from './api-keys.repository';
import { ApiKeysService } from './api-keys.service';

@Module({
  imports: [DatabaseModule],
  controllers: [ApiKeysController, AdminApiKeysController],
  providers: [ApiKeysService, AdminApiKeysService, ApiKeysRepository],
  exports: [ApiKeysService],
})
export class IntegracionesModule {}
