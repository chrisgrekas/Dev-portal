import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { authorOf, CurrentUser, Principal, Roles } from '../auth/auth.decorators';
import { ListQuery } from '../common/pagination';
import { ReasonDto } from '../common/reason.dto';
import { CopyDto, CreateRuleDto, CreateVersionDto, UpdateRuleDto } from './rules.dto';
import { RulesService } from './rules.service';

@ApiTags('rules') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('rules')
// ο controller απλα παιρνει το request και το δινει στο service, ολη η λογικη ειναι στο rules.service.ts
export class RulesController {
  constructor(private svc: RulesService) {}

  // GET /rules?search=vin&page=1 - λιστα με τα rules
  @Get() list(@Query() q: ListQuery) { return this.svc.list(q); }

  // GET /rules/5 - ενα rule με ολες τις λεπτομερειες
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.svc.get(id); }

  // POST /rules - καινουργιο rule (φτιαχνει και την εκδοση 1 αυτοματα)
  @Roles('admin', 'editor') @Post()
  create(@Body() dto: CreateRuleDto, @CurrentUser() p: Principal) { return this.svc.create(dto, authorOf(p)); }

  // POST /rules/5/copy - αντιγραφο με νεο ονομα (εκδοση 1 = η τρεχουσα εκδοση του αρχικου)
  @Roles('admin', 'editor') @Post(':id/copy') @ApiOperation({ summary: 'Αντιγραφή rule με νέο όνομα' })
  copy(@Param('id', ParseIntPipe) id: number, @Body() dto: CopyDto, @CurrentUser() p: Principal) {
    return this.svc.copy(id, dto.name, authorOf(p));
  }

  // ΠΡΟΣΟΧΗ: με το PATCH δεν αλαζεις τον κωδικα! για κωδικα κανεις POST /rules/:id/versions
  @Roles('admin', 'editor') @Patch(':id') @ApiOperation({ summary: 'Αλλαγή μεταδεδομένων (όχι κώδικα)' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateRuleDto, @CurrentUser() p: Principal) {
    return this.svc.update(id, dto, authorOf(p));
  }

  // «διαγραφή»: το rule κρύβεται παντού, οι εκδόσεις και οι συνδέσεις του μένουν
  @Roles('admin', 'editor') @Post(':id/archive') @ApiOperation({ summary: 'Αρχειοθέτηση (διαγραφή) rule· οι εκδόσεις μένουν' })
  archive(@Param('id', ParseIntPipe) id: number, @Body() dto: ReasonDto, @CurrentUser() p: Principal) {
    return this.svc.setArchived(id, true, dto.reason, authorOf(p));
  }

  @Roles('admin', 'editor') @Post(':id/restore') @ApiOperation({ summary: 'Επαναφορά αρχειοθετημένου rule' })
  restore(@Param('id', ParseIntPipe) id: number, @Body() dto: ReasonDto, @CurrentUser() p: Principal) {
    return this.svc.setArchived(id, false, dto.reason, authorOf(p));
  }

  // ολες οι εκδοσεις του rule, η πιο καινουργια πρωτη
  @Get(':id/versions') versions(@Param('id', ParseIntPipe) id: number) { return this.svc.versions(id); }

  @Get(':id/versions/:version')
  version(@Param('id', ParseIntPipe) id: number, @Param('version', ParseIntPipe) v: number) { return this.svc.version(id, v); }

  @Roles('admin', 'editor') @Post(':id/versions') @ApiOperation({ summary: 'Νέα έκδοση κώδικα (η κύρια ενέργεια)' })
  addVersion(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateVersionDto, @CurrentUser() p: Principal) {
    // αν το εστειλε script με api key το μαρκαρουμε σαν sync, αλιως manual (απο ανθρωπο)
    return this.svc.addVersion(id, dto, authorOf(p), p.kind === 'apikey' ? 'sync' : 'manual');
  }
}
