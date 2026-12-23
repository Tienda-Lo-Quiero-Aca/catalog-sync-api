import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import {
  IUpsertMeliCatalogRepository,
  MeliCatalogSyncAudit,
  MeliBulkProduct,
  MeliBulkProductAttribute,
  MeliBulkProductVariation,
  MeliSalePrice,
  VisitsRefreshTiers,
  UpsertProductsOptions,
} from 'src/core/adapters/postgres/catalog/IUpsertMeliCatalogRepository';
import { POSTGRES_POOL } from 'src/app/modules/database/Database.module';
import {
  ClassicPriceChangesLogger,
  notifyClassicPriceChanges,
} from 'src/core/drivers/update-catalog-meli/ClassicPriceChangesNotifier';
import { getUpdateCatalogMeliConfig } from 'src/core/drivers/update-catalog-meli/Config/UpdateCatalogMeliConfig';
import {
  CLASSIC_LISTING_TYPE_ID,
  ClassicPriceChange,
  PREMIUM_LISTING_TYPE_ID,
  UpsertedItemReturning,
  UpsertedItemRow,
  returningPremiumSku,
  toClassicPriceChange,
} from 'src/core/entitis/update-catalog-meli/ClassicPriceChange';

@Injectable()
export class PostgresMeliCatalogRepository implements IUpsertMeliCatalogRepository {
  constructor(@Inject(POSTGRES_POOL) private readonly pool: Pool) {}

  async upsertPendingItems(params: {
    sellerId: number | string;
    itemIds: string[];
  }): Promise<void> {
    if (!params.itemIds.length) return;

    const sellerId = Number(params.sellerId);
    const values = params.itemIds.map((itemId) => [sellerId, itemId]);

    await this.pool.query(
      `
      INSERT INTO meli_items (seller_id, item_id, sync_status)
      SELECT seller_id, item_id, 'pending_detail'
      FROM UNNEST($1::bigint[], $2::text[]) AS rows(seller_id, item_id)
      ON CONFLICT (seller_id, item_id) DO NOTHING
      `,
      [values.map(([value]) => value), values.map(([, value]) => value)],
    );
  }

  /**
   * Un mismo SKU puede estar publicado varias veces, asi que esto devuelve
   * todos los MLA que lo tengan. El SKU vive indistintamente en seller_sku o
   * en seller_custom_field, igual que en la vista de analytics.
   */
  async findItemsBySkus(skus: string[]): Promise<
    {
      sellerId: number;
      itemId: string;
      sku: string;
    }[]
  > {
    if (!skus.length) return [];

    const result = await this.pool.query<{
      seller_id: string;
      item_id: string;
      sku: string;
    }>(
      `
      SELECT i.seller_id, i.item_id,
             COALESCE(i.seller_sku, i.seller_custom_field) AS sku
      FROM meli_items i
      WHERE COALESCE(i.seller_sku, i.seller_custom_field) = ANY($1::text[])
      ORDER BY i.item_id
      `,
      [skus],
    );

    return result.rows.map((row) => ({
      sellerId: Number(row.seller_id),
      itemId: row.item_id,
      sku: row.sku,
    }));
  }

  async findItemsMissingDetails(limit?: number): Promise<
    {
      sellerId: number;
      itemId: string;
    }[]
  > {
    const result = await this.pool.query<{
      seller_id: number;
      item_id: string;
    }>(
      `
      SELECT i.seller_id, i.item_id
      FROM meli_items i
      LEFT JOIN meli_item_details d
        ON d.seller_id = i.seller_id
       AND d.item_id = i.item_id
      WHERE d.item_id IS NULL
      ORDER BY i.created_at ASC, i.item_id ASC
      ${limit ? 'LIMIT $1' : ''}
      `,
      limit ? [limit] : [],
    );

    return result.rows.map((row) => ({
      sellerId: Number(row.seller_id),
      itemId: row.item_id,
    }));
  }

  async findItemsForOrders(limit?: number): Promise<
    {
      sellerId: number;
      itemId: string;
    }[]
  > {
    const result = await this.pool.query<{
      seller_id: number;
      item_id: string;
    }>(
      `
      SELECT i.seller_id, i.item_id
      FROM meli_items i
      WHERE i.sync_status = 'synced'
        AND COALESCE(i.sold_quantity, 0) > 0
      ORDER BY i.last_synced_at ASC NULLS FIRST, i.item_id ASC
      ${limit ? 'LIMIT $1' : ''}
      `,
      limit ? [limit] : [],
    );

    return result.rows.map((row) => ({
      sellerId: Number(row.seller_id),
      itemId: row.item_id,
    }));
  }

  async findItemsForVisits(limit?: number): Promise<
    {
      sellerId: number;
      itemId: string;
    }[]
  > {
    const result = await this.pool.query<{
      seller_id: number;
      item_id: string;
    }>(
      `
      SELECT i.seller_id, i.item_id
      FROM meli_items i
      LEFT JOIN meli_item_visits_current v
        ON v.seller_id = i.seller_id
       AND v.item_id = i.item_id
      WHERE i.sync_status = 'synced'
        AND v.item_id IS NULL
      ORDER BY i.last_synced_at ASC NULLS FIRST, i.item_id ASC
      ${limit ? 'LIMIT $1' : ''}
      `,
      limit ? [limit] : [],
    );

    return result.rows.map((row) => ({
      sellerId: Number(row.seller_id),
      itemId: row.item_id,
    }));
  }

  /**
   * Publicaciones cuya captura de visitas ya vencio, en orden de prioridad.
   *
   * Con `tiers` cada grupo tiene su propio vencimiento y el orden del
   * resultado es por grupo: si el presupuesto del dia no alcanza para todo,
   * lo que se mide es lo que importa y no lo primero que aparece.
   *
   * Los tres grupos salen de medir el catalogo:
   *
   *   - nuevas (231.633 activas creadas en 30 dias): tienen 0 visitas porque
   *     nunca se midieron, no porque esten muertas. Van primero.
   *   - con visitas (538.599): ya tienen trafico conocido.
   *   - el resto (642.100, el 54% de las activas): ni una visita ni una venta.
   *     Remedirlas cada 18 horas era el desperdicio principal.
   *
   * Sin `tiers` se usa `staleAfterDays` plano para todo, que es lo que hace el
   * endpoint manual.
   *
   * `staleAfterDays` es double precision, no int, para poder pedir fracciones
   * de dia: con una pasada diaria a las 03:00 y umbral de 1 dia exacto, lo
   * capturado ayer 03:30 no llega a las 24 h y se saltea un dia.
   *
   * Todos los parametros van casteados explicitamente. Un parametro sin tipo
   * dentro de la query es lo que rompio upsertProduct en octubre: Postgres no
   * pudo inferir su tipo y fallaron todos los upserts durante tres dias.
   * `LIMIT NULL` es valido y equivale a no tener limite.
   */
  async findItemsForVisitsRefresh(params: {
    staleAfterDays: number;
    limit?: number;
    statuses?: string[];
    tiers?: VisitsRefreshTiers;
  }): Promise<
    {
      sellerId: number;
      itemId: string;
    }[]
  > {
    const tiers = params.tiers;

    const result = await this.pool.query<{
      seller_id: number;
      item_id: string;
    }>(
      `
      WITH clasificadas AS (
        SELECT i.seller_id,
               i.item_id,
               v.captured_at,
               CASE
                 WHEN $4::double precision IS NULL THEN 2
                 WHEN i.date_created > now() - ($4::double precision * interval '1 day') THEN 1
                 WHEN COALESCE(v.total_visits, 0) > 0 THEN 2
                 ELSE 3
               END AS tier
        FROM meli_items i
        LEFT JOIN meli_item_visits_current v
          ON v.seller_id = i.seller_id
         AND v.item_id = i.item_id
        WHERE i.sync_status = 'synced'
          AND ($2::text[] IS NULL OR i.status = ANY($2::text[]))
      )
      SELECT seller_id, item_id
      FROM clasificadas
      WHERE captured_at IS NULL
         OR captured_at <= now() - (
              CASE tier
                WHEN 1 THEN COALESCE($5::double precision, $1::double precision)
                WHEN 2 THEN COALESCE($6::double precision, $1::double precision)
                ELSE COALESCE($7::double precision, $1::double precision)
              END * interval '1 day')
      ORDER BY tier ASC, captured_at ASC NULLS FIRST, item_id ASC
      LIMIT $3::bigint
      `,
      [
        params.staleAfterDays,
        params.statuses?.length ? params.statuses : null,
        params.limit ?? null,
        tiers?.newWithinDays ?? null,
        tiers?.newStaleAfterDays ?? null,
        tiers?.visitedStaleAfterDays ?? null,
        tiers?.restStaleAfterDays ?? null,
      ],
    );

    return result.rows.map((row) => ({
      sellerId: Number(row.seller_id),
      itemId: row.item_id,
    }));
  }

  async getVisitsCollectorStatus(): Promise<{
    lastCaptureAt: Date | null;
    secondsSinceLastCapture: number | null;
  }> {
    const result = await this.pool.query<{
      last_capture_at: Date | null;
      seconds_since: string | null;
    }>(
      `
      SELECT max(captured_at) AS last_capture_at,
             EXTRACT(EPOCH FROM (now() - max(captured_at))) AS seconds_since
      FROM meli_item_visits_current
      `,
    );

    const row = result.rows[0];

    return {
      lastCaptureAt: row?.last_capture_at ?? null,
      secondsSinceLastCapture:
        row?.seconds_since === null || row?.seconds_since === undefined
          ? null
          : Math.round(Number(row.seconds_since)),
    };
  }

  async getDailySyncAudit(params: {
    date?: string;
    timezone: string;
    recentLimit: number;
  }): Promise<MeliCatalogSyncAudit> {
    const bounds = await this.pool.query<{
      audit_date: string;
      start_at: Date;
      end_at: Date;
    }>(
      `
      WITH input AS (
        SELECT
          COALESCE($1::date, (now() AT TIME ZONE $2)::date) AS audit_date,
          $2::text AS timezone
      )
      SELECT
        audit_date::text,
        audit_date::timestamp AT TIME ZONE timezone AS start_at,
        (audit_date + 1)::timestamp AT TIME ZONE timezone AS end_at
      FROM input
      `,
      [params.date ?? null, params.timezone],
    );

    const bound = bounds.rows[0];
    const counts = await this.pool.query<{
      items_synced: string;
      item_rows_updated: string;
      details_synced: string;
      orders_updated: string;
      visits_captured: string;
      visit_snapshots: string;
    }>(
      `
      SELECT
        (SELECT COUNT(*) FROM meli_items WHERE last_synced_at >= $1 AND last_synced_at < $2) AS items_synced,
        (SELECT COUNT(*) FROM meli_items WHERE updated_at >= $1 AND updated_at < $2) AS item_rows_updated,
        (SELECT COUNT(*) FROM meli_item_details WHERE synced_at >= $1 AND synced_at < $2) AS details_synced,
        (SELECT COUNT(*) FROM meli_orders WHERE updated_at >= $1 AND updated_at < $2) AS orders_updated,
        (SELECT COUNT(*) FROM meli_item_visits_current WHERE captured_at >= $1 AND captured_at < $2) AS visits_captured,
        (SELECT COUNT(*) FROM meli_item_visit_snapshots WHERE captured_at >= $1 AND captured_at < $2) AS visit_snapshots
      `,
      [bound.start_at, bound.end_at],
    );

    const recentItems = await this.pool.query<{
      item_id: string;
      title: string | null;
      price: string | null;
      stock: number | null;
      sold_quantity: number | null;
      status: string | null;
      last_updated: Date | null;
      last_synced_at: Date | null;
      updated_at: Date | null;
    }>(
      `
      SELECT
        item_id,
        title,
        price,
        stock,
        sold_quantity,
        status,
        last_updated,
        last_synced_at,
        updated_at
      FROM meli_items
      WHERE last_synced_at >= $1
        AND last_synced_at < $2
      ORDER BY last_synced_at DESC
      LIMIT $3
      `,
      [bound.start_at, bound.end_at, params.recentLimit],
    );

    const countRow = counts.rows[0];

    return {
      date: bound.audit_date,
      timezone: params.timezone,
      startAt: bound.start_at,
      endAt: bound.end_at,
      counts: {
        itemsSynced: Number(countRow.items_synced),
        itemRowsUpdated: Number(countRow.item_rows_updated),
        detailsSynced: Number(countRow.details_synced),
        ordersUpdated: Number(countRow.orders_updated),
        visitsCaptured: Number(countRow.visits_captured),
        visitSnapshots: Number(countRow.visit_snapshots),
      },
      recentItems: recentItems.rows.map((row) => ({
        itemId: row.item_id,
        title: row.title,
        price: row.price === null ? null : Number(row.price),
        stock: row.stock,
        soldQuantity: row.sold_quantity,
        status: row.status,
        lastUpdated: row.last_updated,
        lastSyncedAt: row.last_synced_at,
        updatedAt: row.updated_at,
      })),
    };
  }

  async upsertProducts(
    products: MeliBulkProduct[],
    options: UpsertProductsOptions = {},
  ): Promise<void> {
    if (!products.length) return;

    const client = await this.pool.connect();

    // Por item_id: si la misma publicacion viene dos veces en el lote, vale
    // la ultima fila guardada.
    const savedRows = new Map<string, UpsertedItemRow>();
    const returningPremiumSkus = new Set<string>();
    const config = getUpdateCatalogMeliConfig();

    try {
      await client.query('BEGIN');

      const previous = await this.readPreviousStates(client, products);

      for (const product of products) {
        const returned = await this.upsertProduct(
          client,
          product,
          options.keepDescriptionFor?.has(product.id) ?? false,
        );
        if (returned) {
          const before = previous.get(returned.item_id);
          savedRows.set(returned.item_id, {
            ...returned,
            // En un alta no hay fila previa: no se avisa, igual que el precio
            status_changed: !!before && before.status !== returned.status,
            stock_changed: !!before && before.stock !== returned.stock,
          });
          if (config.enabled) {
            const sku = returningPremiumSku(
              returned,
              before?.status,
              config.sellerId,
            );
            if (sku) returningPremiumSkus.add(sku);
          }
          // Si el item se repite en el lote, el siguiente compara contra este
          previous.set(returned.item_id, returned);
        }
        await this.replaceAttributes(client, product);
        await this.replacePictures(client, product);
        await this.replaceVariations(client, product);
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    // Recien despues del COMMIT: si se avisara antes, update-catalog-meli
    // podria leer la clasica por by-sku con el precio viejo.
    await this.detectClassicPriceChanges(
      [...savedRows.values()],
      [...returningPremiumSkus],
    );
  }

  /**
   * Estado y stock de las publicaciones del lote antes de guardarlas, para
   * detectar si cambiaron sin agregar columnas a meli_items. Solo de las que
   * se pueden avisar (clasicas y premium del vendedor de
   * update-catalog-meli): en un lote sin ninguna no se consulta nada. Una consulta por clave primaria, y
   * solo si el aviso esta prendido.
   */
  private async readPreviousStates(
    client: PoolClient,
    products: MeliBulkProduct[],
  ): Promise<Map<string, { status: string | null; stock: number | null }>> {
    const previous = new Map<
      string,
      { status: string | null; stock: number | null }
    >();
    const config = getUpdateCatalogMeliConfig();
    if (!config.enabled) return previous;

    // listingTypeId es el que se va a guardar, el mismo que miran
    // toClassicPriceChange y returningPremiumSku en la fila devuelta por el upsert.
    const itemIds = [
      ...new Set(
        products
          .filter(
            (product) =>
              (product.listingTypeId === CLASSIC_LISTING_TYPE_ID ||
                product.listingTypeId === PREMIUM_LISTING_TYPE_ID) &&
              this.getSellerId(product) === config.sellerId,
          )
          .map((product) => product.id),
      ),
    ];
    if (!itemIds.length) return previous;

    const { rows } = await client.query<{
      item_id: string;
      status: string | null;
      stock: number | null;
    }>(
      `SELECT item_id, status, stock
       FROM meli_items
       WHERE seller_id = $1 AND item_id = ANY($2::text[])`,
      [config.sellerId, itemIds],
    );
    for (const row of rows) {
      previous.set(row.item_id, { status: row.status, stock: row.stock });
    }

    return previous;
  }

  private async detectClassicPriceChanges(
    rows: UpsertedItemRow[],
    returningPremiumSkus: string[],
  ): Promise<void> {
    const config = getUpdateCatalogMeliConfig();
    if (!config.enabled) return;

    const changes: ClassicPriceChange[] = [];
    for (const row of rows) {
      const result = toClassicPriceChange(row, config.sellerId);
      if ('change' in result) {
        changes.push(result.change);
      } else if (
        result.skipped === 'invalid-price' ||
        result.skipped === 'missing-sku' ||
        result.skipped === 'invalid-item-id'
      ) {
        ClassicPriceChangesLogger.info(
          `skipped item=${row.item_id} reason=${result.skipped}`,
        );
      }
    }

    // Con un aviso por SKU alcanza: no se repite el que ya sale por un cambio
    // de su clasica
    const notifiedSkus = new Set(changes.map((change) => change.sku));
    const ofReturningPremiums = await this.findClassicsToNotify(
      returningPremiumSkus.filter((sku) => !notifiedSkus.has(sku.trim())),
      config.sellerId,
    );
    changes.push(...ofReturningPremiums);

    if (!changes.length) return;

    ClassicPriceChangesLogger.info(
      `detected changes=${changes.length} saved=${rows.length} ` +
        `returningPremiums=${ofReturningPremiums.length}`,
    );
    await notifyClassicPriceChanges(changes);
  }

  /**
   * Una clasica por SKU, para avisar que su premium volvio. Prefiere una activa
   * o pausada: son las que cuentan para update-catalog-meli.
   *
   * Best effort como el aviso: el lote ya esta guardado, asi que un error solo
   * se loguea. El WHERE es el de getProductsBySkuBulk, para usar
   * idx_meli_items_sku.
   */
  private async findClassicsToNotify(
    skus: string[],
    sellerId: number,
  ): Promise<ClassicPriceChange[]> {
    if (!skus.length) return [];

    try {
      const { rows } = await this.pool.query<UpsertedItemReturning>(
        `
        SELECT DISTINCT ON (COALESCE(i.seller_sku, i.seller_custom_field))
          i.seller_id, i.item_id, i.listing_type_id, i.price, i.original_price,
          i.seller_sku, i.seller_custom_field, i.status, i.stock
        FROM meli_items i
        WHERE i.seller_id = $1
          AND i.listing_type_id = $3
          AND (
            i.seller_sku = ANY($2::text[])
            OR (i.seller_sku IS NULL AND i.seller_custom_field = ANY($2::text[]))
          )
        ORDER BY
          COALESCE(i.seller_sku, i.seller_custom_field),
          COALESCE(i.status IN ('active', 'paused'), false) DESC,
          i.item_id DESC
        `,
        [sellerId, skus, CLASSIC_LISTING_TYPE_ID],
      );

      return rows.flatMap((row) => {
        // La clasica no cambio: se avisa igual, como si cambiara el estado
        const result = toClassicPriceChange(
          { ...row, status_changed: true, stock_changed: false },
          sellerId,
        );
        return 'change' in result ? [result.change] : [];
      });
    } catch (error) {
      ClassicPriceChangesLogger.error(
        `returning premiums lookup failed skus=${skus.join(',')}`,
        error,
      );
      return [];
    }
  }

  /**
   * Una sola sentencia para todo el lote. sale_price_synced_at es cuando se
   * leyo de Mercado Libre, no cuando cambio: dice que tan fresco es el dato.
   *
   * Requiere las columnas antes del deploy (ver docs/tecnico.md).
   */
  async updateSalePrices(prices: MeliSalePrice[]): Promise<void> {
    if (!prices.length) return;

    await this.pool.query(
      `
      UPDATE meli_items AS i
      SET
        sale_price = p.amount,
        sale_regular_price = p.regular_amount,
        sale_promotion_id = p.promotion_id,
        sale_promotion_type = p.promotion_type,
        sale_campaign_id = p.campaign_id,
        sale_price_synced_at = now()
      FROM unnest(
        $1::text[],
        $2::numeric[],
        $3::numeric[],
        $4::text[],
        $5::text[],
        $6::text[]
      ) AS p(item_id, amount, regular_amount, promotion_id, promotion_type, campaign_id)
      WHERE i.item_id = p.item_id
      `,
      [
        prices.map((price) => price.id),
        prices.map((price) => price.amount),
        prices.map((price) => price.regularAmount),
        prices.map((price) => price.promotionId),
        prices.map((price) => price.promotionType),
        prices.map((price) => price.campaignId),
      ],
    );
  }

  async findItemIdsWithDescription(itemIds: string[]): Promise<Set<string>> {
    if (!itemIds.length) return new Set();

    const result = await this.pool.query<{ item_id: string }>(
      `
      SELECT item_id
      FROM meli_item_details
      WHERE item_id = ANY($1::text[])
        AND description IS NOT NULL
      `,
      [itemIds],
    );

    return new Set(result.rows.map((row) => row.item_id));
  }

  private async upsertProduct(
    client: PoolClient,
    product: MeliBulkProduct,
    keepDescription = false,
  ): Promise<UpsertedItemReturning | null> {
    const sellerId = this.getSellerId(product);
    const itemId = product.id;

    const { rows } = await client.query<UpsertedItemReturning>(
      `
      INSERT INTO meli_items (
        seller_id,
        item_id,
        site_id,
        category_id,
        domain_id,
        title,
        status,
        condition,
        buying_mode,
        listing_type_id,
        price,
        base_price,
        original_price,
        currency_id,
        stock,
        initial_quantity,
        available_quantity,
        sold_quantity,
        seller_sku,
        seller_custom_field,
        brand,
        permalink,
        thumbnail_id,
        thumbnail,
        health,
        warranty,
        free_shipping,
        catalog_product_id,
        catalog_listing,
        user_product_id,
        family_name,
        family_id,
        official_store_id,
        inventory_id,
        parent_item_id,
        automatic_relist,
        accepts_mercadopago,
        international_delivery_mode,
        date_created,
        last_updated,
        start_time,
        stop_time,
        end_time,
        expiration_time,
        sync_status,
        last_synced_at,
        raw
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
        $21, $22, $23, $24, $25, $26, $27, $28, $29, $30,
        $31, $32, $33, $34, $35, $36, $37, $38, $39, $40,
        $41, $42, $43, $44, 'synced', now(), $45
      )
      ON CONFLICT (seller_id, item_id) DO UPDATE SET
        site_id = EXCLUDED.site_id,
        category_id = EXCLUDED.category_id,
        domain_id = EXCLUDED.domain_id,
        title = EXCLUDED.title,
        status = EXCLUDED.status,
        condition = EXCLUDED.condition,
        buying_mode = EXCLUDED.buying_mode,
        listing_type_id = EXCLUDED.listing_type_id,
        price = EXCLUDED.price,
        base_price = EXCLUDED.base_price,
        original_price = EXCLUDED.original_price,
        currency_id = EXCLUDED.currency_id,
        stock = EXCLUDED.stock,
        initial_quantity = EXCLUDED.initial_quantity,
        available_quantity = EXCLUDED.available_quantity,
        sold_quantity = EXCLUDED.sold_quantity,
        seller_sku = EXCLUDED.seller_sku,
        seller_custom_field = EXCLUDED.seller_custom_field,
        brand = EXCLUDED.brand,
        permalink = EXCLUDED.permalink,
        thumbnail_id = EXCLUDED.thumbnail_id,
        thumbnail = EXCLUDED.thumbnail,
        health = EXCLUDED.health,
        warranty = EXCLUDED.warranty,
        free_shipping = EXCLUDED.free_shipping,
        catalog_product_id = EXCLUDED.catalog_product_id,
        catalog_listing = EXCLUDED.catalog_listing,
        user_product_id = EXCLUDED.user_product_id,
        family_name = EXCLUDED.family_name,
        family_id = EXCLUDED.family_id,
        official_store_id = EXCLUDED.official_store_id,
        inventory_id = EXCLUDED.inventory_id,
        parent_item_id = EXCLUDED.parent_item_id,
        automatic_relist = EXCLUDED.automatic_relist,
        accepts_mercadopago = EXCLUDED.accepts_mercadopago,
        international_delivery_mode = EXCLUDED.international_delivery_mode,
        date_created = EXCLUDED.date_created,
        last_updated = EXCLUDED.last_updated,
        start_time = EXCLUDED.start_time,
        stop_time = EXCLUDED.stop_time,
        end_time = EXCLUDED.end_time,
        expiration_time = EXCLUDED.expiration_time,
        sync_status = EXCLUDED.sync_status,
        last_synced_at = EXCLUDED.last_synced_at,
        raw = EXCLUDED.raw,
        -- Solo se mueven cuando el valor cambia de verdad. IS DISTINCT FROM
        -- para que entrar o salir de una promocion (NULL <-> valor) cuente.
        --
        -- A proposito van solo aca y no en el INSERT: alla habia que mirar el
        -- parametro ($11, $13) dentro de un CASE, y Postgres no puede deducir
        -- su tipo de forma consistente cuando el mismo parametro ya alimenta
        -- una columna numeric. Eso rompia todos los upsert con
        -- "inconsistent types deduced for parameter". Aca se comparan columnas
        -- ya tipadas, no parametros, asi que no hay nada que deducir. En un
        -- alta quedan en NULL, que es correcto: no sabemos cuando cambio algo
        -- que estamos viendo por primera vez.
        price_updated_at = CASE
          WHEN meli_items.price IS DISTINCT FROM EXCLUDED.price
          THEN now()
          ELSE meli_items.price_updated_at
        END,
        original_price_updated_at = CASE
          WHEN meli_items.original_price IS DISTINCT FROM EXCLUDED.original_price
          THEN now()
          ELSE meli_items.original_price_updated_at
        END
      -- Para el aviso a update-catalog-meli. RETURNING solo ve la fila nueva,
      -- no la vieja: se sabe que el precio cambio porque el CASE de arriba
      -- puso *_updated_at en now(), que es la hora de inicio de la
      -- transaccion y no se mueve dentro de ella. En un alta quedan en NULL y
      -- no se avisa. Estado y stock se comparan contra la fila leida antes
      -- del upsert (readPreviousStates), sin columnas extra en meli_items.
      RETURNING
        seller_id,
        item_id,
        listing_type_id,
        price,
        original_price,
        seller_sku,
        seller_custom_field,
        status,
        stock,
        COALESCE(price_updated_at = now(), false) AS price_changed,
        COALESCE(original_price_updated_at = now(), false) AS original_price_changed
      `,
      [
        sellerId,
        itemId,
        product.site_id ?? null,
        product.categoryId ?? null,
        product.domain_id ?? null,
        product.title ?? null,
        product.status ?? null,
        product.condition ?? null,
        product.buyingMode ?? null,
        product.listingTypeId ?? null,
        product.price ?? null,
        product.base_price ?? null,
        product.original_price ?? null,
        product.currency ?? null,
        product.stock ?? null,
        product.initial_quantity ?? null,
        product.available_quantity ?? null,
        product.soldQuantity ?? null,
        product.sellerSku ?? null,
        product.seller_custom_field ?? null,
        product.brand ?? null,
        product.permalink ?? null,
        product.thumbnailId ?? null,
        product.thumbnail ?? null,
        product.health ?? null,
        product.warranty ?? null,
        product.freeShipping ?? null,
        product.catalog_product_id ?? null,
        product.catalog_listing ?? null,
        product.user_product_id ?? null,
        product.family_name ?? null,
        product.family_id ?? null,
        product.official_store_id ?? null,
        product.inventory_id ?? null,
        product.parent_item_id ?? null,
        product.automatic_relist ?? null,
        product.accepts_mercadopago ?? null,
        product.international_delivery_mode ?? null,
        product.date_created ?? null,
        product.last_updated ?? product.lastUpdated ?? null,
        product.start_time ?? null,
        product.stop_time ?? null,
        product.end_time ?? null,
        product.expiration_time ?? null,
        JSON.stringify(product),
      ],
    );

    await client.query(
      `
      INSERT INTO meli_item_details (
        seller_id,
        item_id,
        description,
        sale_terms,
        shipping,
        attributes,
        variations,
        pictures,
        sub_status,
        tags,
        channels,
        warnings,
        item_relations,
        deal_ids,
        raw,
        synced_at
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12, $13, $14, $15, now()
      )
      ON CONFLICT (seller_id, item_id) DO UPDATE SET
        -- $16: el item se pidio sin descripcion, se conserva la guardada
        description = CASE
          WHEN $16::boolean THEN meli_item_details.description
          ELSE EXCLUDED.description
        END,
        sale_terms = EXCLUDED.sale_terms,
        shipping = EXCLUDED.shipping,
        attributes = EXCLUDED.attributes,
        variations = EXCLUDED.variations,
        pictures = EXCLUDED.pictures,
        sub_status = EXCLUDED.sub_status,
        tags = EXCLUDED.tags,
        channels = EXCLUDED.channels,
        warnings = EXCLUDED.warnings,
        item_relations = EXCLUDED.item_relations,
        deal_ids = EXCLUDED.deal_ids,
        raw = EXCLUDED.raw,
        synced_at = EXCLUDED.synced_at,
        updated_at = now()
      `,
      [
        sellerId,
        itemId,
        product.description ?? null,
        this.toJson(product.sale_terms),
        this.toJson(product.shipping),
        this.toJson(product.attributes),
        this.toJson(product.variations),
        this.toJson(product.pictures),
        this.toJson(product.sub_status),
        this.toJson(product.tags),
        this.toJson(product.channels),
        this.toJson(product.warnings),
        this.toJson(product.item_relations),
        this.toJson(product.deal_ids),
        JSON.stringify(product),
        keepDescription,
      ],
    );

    return rows[0] ?? null;
  }

  private async replaceAttributes(
    client: PoolClient,
    product: MeliBulkProduct,
  ): Promise<void> {
    const sellerId = this.getSellerId(product);
    const attributes = product.attributes ?? [];

    await client.query(
      'DELETE FROM meli_item_attributes WHERE seller_id = $1 AND item_id = $2',
      [sellerId, product.id],
    );

    for (const attribute of attributes) {
      await this.insertAttribute(client, sellerId, product.id, attribute);
    }
  }

  private async insertAttribute(
    client: PoolClient,
    sellerId: number,
    itemId: string,
    attribute: MeliBulkProductAttribute,
  ): Promise<void> {
    if (!attribute.id) return;

    await client.query(
      `
      INSERT INTO meli_item_attributes (
        seller_id,
        item_id,
        attribute_id,
        name,
        value_id,
        value_name,
        value_type,
        values_json,
        raw
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        sellerId,
        itemId,
        attribute.id,
        attribute.name ?? null,
        attribute.value_id ?? null,
        attribute.value_name ?? null,
        attribute.value_type ?? null,
        this.toJson(attribute.values),
        JSON.stringify(attribute),
      ],
    );
  }

  private async replacePictures(
    client: PoolClient,
    product: MeliBulkProduct,
  ): Promise<void> {
    const sellerId = this.getSellerId(product);
    const pictures = product.pictures ?? [];

    await client.query(
      'DELETE FROM meli_item_pictures WHERE seller_id = $1 AND item_id = $2',
      [sellerId, product.id],
    );

    for (const [index, url] of pictures.entries()) {
      await client.query(
        `
        INSERT INTO meli_item_pictures (seller_id, item_id, position, url)
        VALUES ($1, $2, $3, $4)
        `,
        [sellerId, product.id, index, url],
      );
    }
  }

  private async replaceVariations(
    client: PoolClient,
    product: MeliBulkProduct,
  ): Promise<void> {
    const sellerId = this.getSellerId(product);
    const variations = product.variations ?? [];

    await client.query(
      'DELETE FROM meli_item_variations WHERE seller_id = $1 AND item_id = $2',
      [sellerId, product.id],
    );

    for (const variation of variations) {
      await this.insertVariation(client, sellerId, product.id, variation);
    }
  }

  private async insertVariation(
    client: PoolClient,
    sellerId: number,
    itemId: string,
    variation: MeliBulkProductVariation,
  ): Promise<void> {
    const variationId = variation.id ?? variation.variation_id;
    if (!variationId) return;

    await client.query(
      `
      INSERT INTO meli_item_variations (
        seller_id,
        item_id,
        variation_id,
        seller_sku,
        price,
        available_quantity,
        sold_quantity,
        attributes,
        attribute_combinations,
        raw
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `,
      [
        sellerId,
        itemId,
        String(variationId),
        variation.sellerSku ?? variation.seller_sku ?? null,
        variation.price ?? null,
        variation.available_quantity ?? null,
        variation.sold_quantity ?? null,
        this.toJson(variation.attributes),
        this.toJson(variation.attribute_combinations),
        JSON.stringify(variation),
      ],
    );
  }

  private getSellerId(product: MeliBulkProduct): number {
    const sellerId = Number(product.seller_id);

    if (!sellerId) {
      throw new Error(`seller_id is required for product ${product.id}`);
    }

    return sellerId;
  }

  private toJson(value: unknown): string {
    return JSON.stringify(value ?? null);
  }
}
