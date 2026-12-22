import { Module } from '@nestjs/common';
import { PdfController } from './pdf.controller';
import { PdfService } from './pdf.service';
import { PdfImageService } from './pdf-image.service';
import { TemplateModule } from '../template/template.module';
import { PrivateFilesModule } from '../../common/files/private-files.module';

@Module({
  imports: [TemplateModule, PrivateFilesModule],
  controllers: [PdfController],
  providers: [PdfService, PdfImageService],
  exports: [PdfService, PdfImageService],
})
export class PdfModule {}
