import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database';
import { StatusModule } from '../status/status.module';
import { AdminController } from './admin.controller';
import { AdminRepository } from './admin.repository';

@Module({
  imports: [DatabaseModule, StatusModule],
  controllers: [AdminController],
  providers: [AdminRepository],
})
export class AdminModule {}
