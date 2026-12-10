import { BadRequestException, Body, Controller, HttpCode, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiCookieAuth, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { authorOf, CurrentUser, Principal, Roles } from '../auth/auth.decorators';
import { MAX } from '../common/limits';
import { ApplyMyclaimDto, PreviewMyclaimDto } from './myclaim-import.dto';
import { MyclaimImportService } from './myclaim-import.service';

// αρχείο αντί για JSON body: ένας πελάτης μπορεί να ξεπερνά το 1MB. Μένει στη μνήμη, δεν γράφεται στον δίσκο.
const Upload = () => UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX.uploadBytes, files: 1, fields: 8, fieldSize: 64 * 1024 } }));
const content = (file?: { buffer: Buffer }) => {
  if (!file?.buffer?.length) throw new BadRequestException('Λείπει το αρχείο.');
  return file.buffer;
};

@ApiTags('rules') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('rules/myclaim-import')
export class MyclaimImportController {
  constructor(private svc: MyclaimImportService) {}

  @Roles('admin', 'editor') @Post('preview') @HttpCode(200) @Upload() @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Τι θα άλλαζε από αρχείο rules / workflows / rulesets του myClaim (χωρίς αποθήκευση). Max 5MB.' })
  preview(@Body() dto: PreviewMyclaimDto, @UploadedFile() file?: { buffer: Buffer }) {
    return this.svc.preview(content(file), dto);
  }

  @Roles('admin', 'editor') @Post() @HttpCode(200) @Upload() @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Εισαγωγή των επιλεγμένων rules, workflows και rulesets. 409 αν άλλαξε κάτι μετά την προεπισκόπηση.' })
  apply(@Body() dto: ApplyMyclaimDto, @CurrentUser() p: Principal, @UploadedFile() file?: { buffer: Buffer }) {
    return this.svc.apply(content(file), dto, authorOf(p));
  }
}
