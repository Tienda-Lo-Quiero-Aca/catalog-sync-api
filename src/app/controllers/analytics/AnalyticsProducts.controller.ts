import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBody,
  ApiOperation,
  ApiQuery,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { InternalApiKeyGuard } from 'src/app/guards/InternalApiKey.guard';
import { AnalyticsService } from 'src/app/services/analytics/AnalyticsService';

class ProductsBySkuBulkDto {
  sellerId: number;
  skus: string[];
}

@ApiTags('Analytics - Productos')
@Controller('analytics/products')
export class AnalyticsProductsController {
  constructor(private readonly service: AnalyticsService) {}

  @Get('lookup')
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('internal-api-key')
  @ApiOperation({
    summary:
      'Datos vivos de uno o varios MLAs (precio, estado, SKU) desde meli_items',
    description:
      'Lee meli_items directamente, no la vista materializada, asi devuelve precio y estado actualizados. Acepta un MLA o varios separados por coma. Requiere el header x-internal-api-key.',
  })
  @ApiQuery({
    name: 'ids',
    required: true,
    description: 'Uno o varios MLA separados por coma (maximo 100)',
    example: 'MLA3770706662,MLA1757293798',
  })
  lookup(@Query('ids') ids?: string) {
    return this.service.getProductsLookup(ids);
  }

  @Get('by-sku')
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('internal-api-key')
  @ApiOperation({
    summary:
      'Todas las publicaciones de un SKU, con descripcion, atributos e imagenes',
    description:
      'Lee meli_items y meli_item_details directamente, con coincidencia exacta de SKU. Un SKU puede tener varias publicaciones: el consumidor elige cual usar segun listingTypeId y status. Si no tiene detalle sincronizado, description, attributes y pictures vienen en null. Requiere el header x-internal-api-key.',
  })
  @ApiQuery({
    name: 'sellerId',
    required: true,
    description: 'Seller de Mercado Libre. Permite usar los indices por SKU',
    example: 1757836744,
  })
  @ApiQuery({
    name: 'sku',
    required: true,
    description: 'SKU exacto del producto',
    example: 'B0BYZX8X9H',
  })
  bySku(@Query('sellerId') sellerId?: string, @Query('sku') sku?: string) {
    return this.service.getProductsBySku(sellerId, sku);
  }

  @Post('by-sku/bulk')
  @HttpCode(200)
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('internal-api-key')
  @ApiOperation({
    summary: 'Publicaciones de muchos SKUs, version liviana',
    description:
      'Como by-sku pero para hasta 500 SKUs por request y sin description, attributes ni pictures: solo item, tipo de publicacion, estado, precio, precio de lista y stock. Lee meli_items directamente, sin joins. Devuelve un elemento por SKU pedido, en el mismo orden, con products vacio si no tiene publicaciones. Es POST porque los SKUs pueden tener comas. Requiere el header x-internal-api-key.',
  })
  @ApiBody({
    schema: {
      example: { sellerId: 1757836744, skus: ['B0BYZX8X9H', 'B0C1234567'] },
    },
  })
  bySkuBulk(@Body() body: ProductsBySkuBulkDto) {
    return this.service.getProductsBySkuBulk(body?.sellerId, body?.skus);
  }

  @Get('classics')
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('internal-api-key')
  @ApiOperation({
    summary: 'Clasicas activas o pausadas con SKU, paginadas por cursor',
    description:
      'Lee meli_items directamente: publicaciones gold_special en estado active o paused y con SKU, ordenadas por itemId. Para la pagina siguiente se pasa como cursor el nextCursor de la respuesta; nextCursor viene en null en la ultima pagina. Lo usa update-catalog-meli para recalcular todas las premiums. Requiere el header x-internal-api-key.',
  })
  @ApiQuery({
    name: 'sellerId',
    required: true,
    description: 'Seller de Mercado Libre',
    example: 1757836744,
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    description: 'nextCursor de la pagina anterior. Vacio para la primera',
    example: 'MLA2123701287',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    description: 'Entre 1 y 1000. Default 500',
    example: 500,
  })
  @ApiQuery({
    name: 'updatedSince',
    required: false,
    description:
      'Solo las clasicas con updated_at desde esta fecha, ISO (ej. 2026-12-20T00:00:00-03:00). Vacio: sin filtro. Ojo: updated_at se mueve en cada resincronizacion, aunque no cambie nada. Si se manda junto con priceUpdatedSince, se combinan con OR',
  })
  @ApiQuery({
    name: 'priceUpdatedSince',
    required: false,
    description:
      'Solo las clasicas cuyo precio u original_price cambio desde esta fecha, ISO (ej. 2026-12-20T00:00:00-03:00): mira price_updated_at y original_price_updated_at. Vacio: sin filtro. Si se manda junto con updatedSince, se combinan con OR',
  })
  classics(
    @Query('sellerId') sellerId?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('updatedSince') updatedSince?: string,
    @Query('priceUpdatedSince') priceUpdatedSince?: string,
  ) {
    return this.service.getClassicsPage({
      sellerId,
      cursor,
      limit,
      updatedSince,
      priceUpdatedSince,
    });
  }

  @Get('visit-history')
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('internal-api-key')
  @ApiOperation({
    summary:
      'Historial de visitas por MLA o SKU desde meli_item_visit_snapshots',
    description:
      'Devuelve la serie cruda de capturas: una fila por (MLA, captured_at) con el valor de visitas que devolvio Meli en ese momento. ' +
      'Hay aproximadamente una captura por item cada varios dias desde 2026-05-28. ' +
      'IMPORTANTE: total_visits NO esta confirmado como acumulado historico. Se observaron items cuyo valor baja entre dos capturas, ' +
      'lo que indica que Meli devuelve una ventana movil (tipo ultimos N dias). Restar dos capturas para estimar "visitas del periodo" ' +
      'puede dar un numero incorrecto hasta que se confirme la ventana con el proxy de Meli. Por eso este endpoint no calcula deltas. ' +
      'Requiere el header x-internal-api-key.',
  })
  @ApiQuery({
    name: 'ids',
    required: false,
    description: 'Uno o varios MLA separados por coma (maximo 100)',
    example: 'MLA1538120729,MLA1424202023',
  })
  @ApiQuery({
    name: 'skus',
    required: false,
    description:
      'Uno o varios SKU separados por coma (maximo 100). Resuelve a todos los MLA que comparten ese SKU.',
    example: 'B0C33CHG99',
  })
  @ApiQuery({
    name: 'from',
    required: false,
    description: 'Captura desde (inclusive), ISO',
    example: '2026-10-01',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    description: 'Captura hasta (exclusive), ISO',
    example: '2026-11-01',
  })
  @ApiQuery({ name: 'limit', required: false, example: 1000 })
  @ApiQuery({ name: 'offset', required: false, example: 0 })
  visitHistory(
    @Query('ids') ids?: string,
    @Query('skus') skus?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.service.getProductsVisitHistory({
      ids,
      skus,
      from,
      to,
      limit,
      offset,
    });
  }

  @Get('performance')
  @ApiOperation({
    summary:
      'Performance cruzada por producto desde analytics.product_performance',
  })
  @ApiQuery({ name: 'limit', required: false, example: 100 })
  @ApiQuery({ name: 'offset', required: false, example: 0 })
  @ApiQuery({
    name: 'search',
    required: false,
    description: 'Busca por MLA, título, SKU, marca, categoría o dominio',
  })
  @ApiQuery({ name: 'sellerId', required: false, example: 1757836744 })
  @ApiQuery({ name: 'itemId', required: false, example: 'MLA1757293798' })
  @ApiQuery({ name: 'sku', required: false, example: 'B0BYZX8X9H' })
  @ApiQuery({ name: 'skuPrefix', required: false, example: 'B0' })
  @ApiQuery({
    name: 'brand',
    required: false,
    description: 'Una o varias marcas separadas por coma',
    example: 'Samsung,Sony',
  })
  @ApiQuery({
    name: 'categoryId',
    required: false,
    description: 'Uno o varios category_id separados por coma',
    example: 'MLA1002,MLA456045',
  })
  @ApiQuery({
    name: 'domainId',
    required: false,
    description: 'Uno o varios domain_id separados por coma',
    example: 'MLA-TELEVISIONS,MLA-AIR_FRYERS',
  })
  @ApiQuery({
    name: 'listingTypeId',
    required: false,
    description:
      'Uno o varios listing_type_id separados por coma. Ej: gold_special, gold_pro',
    example: 'gold_special,gold_pro',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'Estados separados por coma',
    example: 'active,paused',
  })
  @ApiQuery({ name: 'condition', required: false, example: 'new' })
  @ApiQuery({ name: 'currencyId', required: false, example: 'ARS' })
  @ApiQuery({ name: 'createdFrom', required: false, example: '2026-01-01' })
  @ApiQuery({ name: 'createdTo', required: false, example: '2026-06-30' })
  @ApiQuery({ name: 'firstOrderFrom', required: false, example: '2026-01-01' })
  @ApiQuery({ name: 'firstOrderTo', required: false, example: '2026-06-30' })
  @ApiQuery({ name: 'lastOrderFrom', required: false })
  @ApiQuery({ name: 'lastOrderTo', required: false })
  @ApiQuery({ name: 'minPrice', required: false })
  @ApiQuery({ name: 'maxPrice', required: false })
  @ApiQuery({ name: 'minStock', required: false })
  @ApiQuery({ name: 'maxStock', required: false })
  @ApiQuery({ name: 'minAvailableQuantity', required: false })
  @ApiQuery({ name: 'maxAvailableQuantity', required: false })
  @ApiQuery({ name: 'minCatalogSoldQuantity', required: false })
  @ApiQuery({ name: 'maxCatalogSoldQuantity', required: false })
  @ApiQuery({ name: 'minVisits', required: false })
  @ApiQuery({ name: 'maxVisits', required: false })
  @ApiQuery({ name: 'minOrders', required: false })
  @ApiQuery({ name: 'maxOrders', required: false })
  @ApiQuery({ name: 'minUnitsSold', required: false })
  @ApiQuery({ name: 'maxUnitsSold', required: false })
  @ApiQuery({ name: 'minRevenue', required: false })
  @ApiQuery({ name: 'maxRevenue', required: false })
  @ApiQuery({ name: 'minAvgTicket', required: false })
  @ApiQuery({ name: 'maxAvgTicket', required: false })
  @ApiQuery({ name: 'minDaysToFirstOrder', required: false })
  @ApiQuery({ name: 'maxDaysToFirstOrder', required: false })
  @ApiQuery({ name: 'minOrderConversionRate', required: false })
  @ApiQuery({ name: 'maxOrderConversionRate', required: false })
  @ApiQuery({ name: 'minUnitConversionRate', required: false })
  @ApiQuery({ name: 'maxUnitConversionRate', required: false })
  @ApiQuery({ name: 'hasOrders', required: false, type: Boolean })
  @ApiQuery({ name: 'hasVisits', required: false, type: Boolean })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: [
      'itemId',
      'title',
      'sku',
      'brand',
      'categoryId',
      'domainId',
      'listingTypeId',
      'status',
      'price',
      'stock',
      'availableQuantity',
      'catalogSoldQuantity',
      'dateCreated',
      'lastUpdated',
      'totalVisits',
      'ordersCount',
      'unitsSold',
      'revenue',
      'avgTicket',
      'firstOrderDate',
      'lastOrderDate',
      'daysToFirstOrder',
      'orderConversionRate',
      'unitConversionRate',
    ],
    example: 'revenue',
  })
  @ApiQuery({
    name: 'sortOrder',
    required: false,
    enum: ['asc', 'desc'],
    example: 'desc',
  })
  performance(@Query() query: Record<string, string | undefined>) {
    return this.service.getProductPerformance(query);
  }

  // Una exportacion lee el filtro entero: mas de dos a la vez compiten por la
  // misma base y ninguna termina antes.
  private static activeExports = 0;
  private static readonly MAX_ACTIVE_EXPORTS = 2;

  @Get('performance/export')
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('internal-api-key')
  @ApiOperation({
    summary:
      'Todas las filas de un filtro de performance, sin paginar (NDJSON)',
    description:
      'Mismos filtros y orden que /analytics/products/performance, sin limit ni offset. ' +
      'Responde NDJSON a medida que lee: primera linea {"meta":{"total":N}}, despues una ' +
      'linea por producto y al final {"end":{"count":N}}. Si la ultima linea no es "end", ' +
      'la respuesta se corto. fields (opcional, separados por coma) limita las columnas. ' +
      'Requiere el header x-internal-api-key. Hasta 2 exportaciones a la vez.',
  })
  @ApiQuery({
    name: 'fields',
    required: false,
    example: 'item_id,title,sku,price,available_quantity,permalink',
  })
  async performanceExport(
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ) {
    if (
      AnalyticsProductsController.activeExports >=
      AnalyticsProductsController.MAX_ACTIVE_EXPORTS
    ) {
      throw new HttpException(
        'Hay otras exportaciones en curso. Probá de nuevo en unos minutos.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    AnalyticsProductsController.activeExports += 1;
    let closed = false;
    res.on('close', () => {
      closed = true;
    });
    const write = (line: string) =>
      new Promise<void>((resolve) => {
        if (res.write(line)) {
          resolve();
        } else {
          res.once('drain', () => resolve());
        }
      });
    try {
      let started = false;
      const count = await this.service.exportProductPerformance(
        query,
        async (total) => {
          res.status(200);
          res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          started = true;
          await write(`${JSON.stringify({ meta: { total } })}\n`);
        },
        async (rows) => {
          if (closed) {
            return false;
          }
          await write(rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
          return !closed;
        },
      );
      if (!closed) {
        if (!started) {
          res
            .status(200)
            .setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        }
        res.end(`${JSON.stringify({ end: { count } })}\n`);
      }
    } catch (error) {
      if (!res.headersSent) {
        const status = error instanceof HttpException ? error.getStatus() : 500;
        const message =
          error instanceof Error ? error.message : 'Error inesperado';
        res.status(status).json({ statusCode: status, message });
      } else {
        // Ya se mandaron filas: se corta sin la linea "end" y el cliente lo detecta.
        res.destroy(error instanceof Error ? error : undefined);
      }
    } finally {
      AnalyticsProductsController.activeExports -= 1;
    }
  }
}
