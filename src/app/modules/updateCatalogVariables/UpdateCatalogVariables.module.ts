import { Module } from '@nestjs/common';
import { UpdateCatalogVariablesController } from 'src/app/controllers/updateCatalogVariables/UpdateCatalogVariables.controller';
import { PostgresUpdateCatalogVariablesRepository } from 'src/app/drivers/repositories/postgres/updateCatalogVariables/PostgresUpdateCatalogVariablesRepository';
import { UpdateCatalogVariablesService } from 'src/app/services/updateCatalogVariables/UpdateCatalogVariablesService';

@Module({
  controllers: [UpdateCatalogVariablesController],
  providers: [
    UpdateCatalogVariablesService,
    PostgresUpdateCatalogVariablesRepository,
  ],
})
export class UpdateCatalogVariablesModule {}
