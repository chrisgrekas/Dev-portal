// POST /markdown/convert — αρχείο .md / .docx -> markdown. Δεν αποθηκεύει τίποτα: το αποτέλεσμα πάει
// στον editor (π.χ. περιγραφή πελάτη) για να το δει και να το διορθώσει ο χρήστης πριν το σώσει.
import { BadRequestException, Controller, HttpCode, Module, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiCookieAuth, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/auth.decorators';
import { MAX } from '../common/limits';
import { convertToMarkdown, UNSUPPORTED_MESSAGE } from './convert';

/** Ό,τι χρειαζόμαστε από το αρχείο του multer (για να μη χρειάζεται το @types/multer). */
interface UploadedFileLike {
  originalname: string;
  buffer: Buffer;
  size: number;
}

export const TOO_LONG_MESSAGE = `Το κείμενο ξεπερνά τους ${MAX.description.toLocaleString('el-GR')} χαρακτήρες / The text exceeds ${MAX.description} characters`;

@ApiTags('markdown') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('markdown')
export class MarkdownController {
  @Roles('admin', 'editor') @Post('convert') @HttpCode(200)
  @ApiOperation({ summary: 'Μετατροπή .md / .docx σε markdown (χωρίς αποθήκευση). Max 5MB.' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  // στη μνημη (οχι σε δισκο), ενα αρχειο, μεχρι 5MB. μεγαλυτερο -> 413 απο το multer
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX.uploadBytes, files: 1, fields: 0 } }))
  async convert(@UploadedFile() file?: UploadedFileLike) {
    if (!file?.buffer?.length) throw new BadRequestException(UNSUPPORTED_MESSAGE);
    // το ονομα του αρχειου ερχεται σε latin1 απο το multer· το θελουμε μονο για την καταληξη
    const result = await convertToMarkdown(file.originalname ?? '', file.buffer);
    if (result.markdown.length > MAX.description) throw new BadRequestException(TOO_LONG_MESSAGE);
    return result;
  }
}

@Module({ controllers: [MarkdownController] })
export class MarkdownModule {}
