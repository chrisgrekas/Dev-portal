import { Module } from '@nestjs/common';
import { DbModule } from './db/db.module';
import { CommonModule } from './common/common.module';
import { AuthModule } from './auth/auth.module';
import { RulesModule } from './rules/rules.module';
import { WorkflowsModule } from './workflows/workflows.module';
import { RulesetsModule } from './rulesets/rulesets.module';
import { SnippetsModule } from './snippets/snippets.module';
import { CatalogModule } from './catalog/catalog.module';
import { WikiModule } from './wiki/wiki.module';
import { SearchModule } from './search/search.module';
import { ActionTypesModule } from './action-types/action-types.module';
import { RequestsModule } from './requests/requests.module';
import { ProductsModule } from './products/products.module';
import { MarkdownModule } from './markdown/markdown.module';
import { TranslationsModule } from './translations/translations.module';

// το root module της εφαρμογης. καθε καινουργιο module πρεπει να μπει εδω στα imports
// αλιως το nest δεν το βλεπει και τα endpoints του δεν υπαρχουν (μου εχει τυχει)
@Module({
  imports: [
    DbModule, CommonModule, AuthModule, RulesModule, WorkflowsModule, RulesetsModule, SnippetsModule, CatalogModule, WikiModule,
    SearchModule, ActionTypesModule, RequestsModule, ProductsModule, MarkdownModule, TranslationsModule,
  ],
})
export class AppModule {}
