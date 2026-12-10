import { Module, OnModuleInit } from '@nestjs/common';
import { startClassicPriceChangesWorker } from 'src/app/drivers/repositories/processBull/classicPriceChanges/ClassicPriceChanges.worker';

/**
 * Worker que avisa a update-catalog-meli de las clasicas que cambiaron de
 * precio. Los avisos los encola PostgresMeliCatalogRepository.upsertProducts.
 */
@Module({})
export class ClassicPriceChangesModule implements OnModuleInit {
  onModuleInit() {
    startClassicPriceChangesWorker();
  }
}
