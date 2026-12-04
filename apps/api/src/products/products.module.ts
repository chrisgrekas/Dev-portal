// Προϊόντα (π.χ. «SPO», «Deeplink»). Κοινή λίστα για όλους τους πελάτες, creatable: όποιος γράψει νέο
// όνομα στη σελίδα πελάτη το προσθέτει για όλη την ομάδα. Η ανάθεση σε πελάτη γίνεται στο
// PUT/DELETE /customers/:customerNumber/products/:productId (βλ. CustomersController).
import { BadRequestException, Body, Controller, Get, Module, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiProperty, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';
import { sql } from 'drizzle-orm';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { products } from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { authorOf, CurrentUser, Principal, Roles } from '../auth/auth.decorators';

const NAME_MESSAGE = 'name must not be empty';

class CreateProductDto {
  // το \S σημαινει «τουλαχιστον ενας χαρακτηρας που δεν ειναι κενο», οποτε το '   ' δινει 400
  @ApiProperty({ example: 'SPO' }) @IsString() @MaxLength(80) @Matches(/\S/, { message: NAME_MESSAGE }) name: string;
}

/** «  spo   plus » -> «spo plus» */
export const normalizeProductName = (name: string) => name.trim().replace(/\s+/g, ' ');

@ApiTags('products') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('products')
export class ProductsController {
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService) {}

  @Get() @ApiOperation({ summary: 'Όλα τα προϊόντα, αλφαβητικά' })
  list() {
    return this.db.select().from(products).orderBy(sql`lower(${products.name})`, products.id);
  }

  @Roles('admin', 'editor') @Post()
  @ApiOperation({ summary: 'Νέο προϊόν. Αν υπάρχει ήδη (χωρίς διάκριση πεζών/κεφαλαίων) επιστρέφεται το υπάρχον.' })
  async create(@Body() dto: CreateProductDto, @CurrentUser() p: Principal) {
    const name = normalizeProductName(dto.name);
    if (!name) throw new BadRequestException(NAME_MESSAGE);
    return this.db.transaction(async (tx) => {
      // ON CONFLICT DO NOTHING (πιανει το unique index στο lower(name)): αν δυο ερχονται ταυτοχρονα,
      // ο ενας φτιαχνει και ο αλλος βρισκει το υπαρχον
      const [created] = await tx.insert(products).values({ name }).onConflictDoNothing().returning();
      if (created) {
        await this.changes.log({ entityType: 'Product', entityId: created.id, action: `create "${created.name}"`, author: authorOf(p) }, tx);
        return created;
      }
      const [existing] = await tx.select().from(products).where(sql`lower(${products.name}) = lower(${name})`);
      return existing;
    });
  }
}

@Module({ controllers: [ProductsController] })
export class ProductsModule {}
