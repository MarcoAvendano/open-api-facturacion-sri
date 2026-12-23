import { Module } from '@nestjs/common';
import { FileUrlService } from './file-url.service';
import { PrivateFilesController } from './private-files.controller';

@Module({
  controllers: [PrivateFilesController],
  providers: [FileUrlService],
  exports: [FileUrlService],
})
export class PrivateFilesModule {}
