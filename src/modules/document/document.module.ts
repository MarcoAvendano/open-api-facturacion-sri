import { Module } from '@nestjs/common';
import { DocumentController } from './document.controller';
import { DocumentService } from './document.service';
import { TemplateModule } from '../template/template.module';
import { PrivateFilesModule } from '../../common/files/private-files.module';

@Module({
  imports: [TemplateModule, PrivateFilesModule],
  controllers: [DocumentController],
  providers: [DocumentService],
  exports: [DocumentService],
})
export class DocumentModule {}
