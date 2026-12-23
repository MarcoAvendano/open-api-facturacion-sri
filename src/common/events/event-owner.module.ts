import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { EventOwnerRepository } from './event-owner.repository';
import { EventOwnerService } from './event-owner.service';

@Module({
  imports: [DatabaseModule],
  providers: [EventOwnerService, EventOwnerRepository],
  exports: [EventOwnerService],
})
export class EventOwnerModule {}
