export type AnalyticsDateRange = {
  from?: string;
  to?: string;
};

export type CategoryPerformanceQuery = AnalyticsDateRange & {
  limit: number;
  offset: number;
};

export type CategoryListQuery = {
  limit: number;
  offset: number;
  search?: string;
};

export type CategoryPublicationsQuery = {
  categoryId: string;
  domainId?: string;
};

export type CategoryVisitsQuery = {
  categoryId: string;
  domainId?: string;
};

export type CategoryRevenueQuery = {
  categoryId: string;
  domainId?: string;
};

export type CategoryHistoryGranularity = 'day' | 'week' | 'month';

export type CategoryHistoryQuery = AnalyticsDateRange & {
  granularity: CategoryHistoryGranularity;
  limit: number;
  offset: number;
};

export const PRODUCT_PERFORMANCE_SORT_FIELDS = [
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
] as const;

export type ProductPerformanceSortField =
  (typeof PRODUCT_PERFORMANCE_SORT_FIELDS)[number];

export type ProductPerformanceQuery = {
  limit: number;
  offset: number;
  search?: string;
  sellerId?: number;
  itemId?: string;
  sku?: string;
  skuPrefix?: string;
  brands?: string[];
  categoryIds?: string[];
  domainIds?: string[];
  listingTypeIds?: string[];
  statuses?: string[];
  conditions?: string[];
  currencyId?: string;
  createdFrom?: string;
  createdTo?: string;
  firstOrderFrom?: string;
  firstOrderTo?: string;
  lastOrderFrom?: string;
  lastOrderTo?: string;
  minPrice?: number;
  maxPrice?: number;
  minStock?: number;
  maxStock?: number;
  minAvailableQuantity?: number;
  maxAvailableQuantity?: number;
  minCatalogSoldQuantity?: number;
  maxCatalogSoldQuantity?: number;
  minVisits?: number;
  maxVisits?: number;
  minOrders?: number;
  maxOrders?: number;
  minUnitsSold?: number;
  maxUnitsSold?: number;
  minRevenue?: number;
  maxRevenue?: number;
  minAvgTicket?: number;
  maxAvgTicket?: number;
  minDaysToFirstOrder?: number;
  maxDaysToFirstOrder?: number;
  minOrderConversionRate?: number;
  maxOrderConversionRate?: number;
  minUnitConversionRate?: number;
  maxUnitConversionRate?: number;
  hasOrders?: boolean;
  hasVisits?: boolean;
  sortBy: ProductPerformanceSortField;
  sortOrder: 'asc' | 'desc';
};

export type ProductLookupQuery = {
  itemIds: string[];
};

export type ProductsBySkuQuery = {
  sellerId: number;
  sku: string;
};

export type ProductsBySkuBulkQuery = {
  sellerId: number;
  skus: string[];
};

/** Publicacion de by-sku/bulk: sin description, attributes ni pictures */
export type ProductBySkuLite = {
  itemId: string;
  listingTypeId: string | null;
  status: string | null;
  price: number | null;
  originalPrice: number | null;
  stock: number | null;
};

export type ProductsBySkuBulkResult = {
  sellerId: number;
  items: { sku: string; products: ProductBySkuLite[] }[];
};

export type ClassicsPageQuery = {
  sellerId: number;
  limit: number;
  afterItemId?: string;
  // Filtros de fecha, opcionales (ISO). Si vienen los dos se combinan con
  // OR: entra la clasica que cumpla cualquiera. Sin ninguno, la consulta es
  // la de siempre.
  /** updated_at: se mueve en cada resincronizacion, cambie algo o no */
  updatedSince?: string;
  /** price_updated_at u original_price_updated_at: solo cuando el valor cambia */
  priceUpdatedSince?: string;
};

/** Clasica (gold_special) activa o pausada, con SKU */
export type ClassicListing = {
  itemId: string;
  sku: string;
  price: number | null;
  originalPrice: number | null;
  status: string;
  stock: number | null;
};

export type ClassicsPageResult = {
  sellerId: number;
  limit: number;
  count: number;
  nextCursor: string | null;
  items: ClassicListing[];
};

export type ProductVisitsBulkQuery = {
  itemIds: string[];
};

export type ProductVisitsPageQuery = {
  limit: number;
  afterItemId?: string;
};

export type ProductVisitHistoryQuery = {
  itemIds?: string[];
  skus?: string[];
  from?: string;
  to?: string;
  limit: number;
  offset: number;
};

export interface IAnalyticsRepository {
  getCatalogSummary(): Promise<unknown>;
  getTableFreshness(staleAfterHours: number): Promise<unknown>;
  getCategories(params: CategoryListQuery): Promise<unknown>;
  getCategoryPublications(params: CategoryPublicationsQuery): Promise<unknown>;
  getCategoryVisits(params: CategoryVisitsQuery): Promise<unknown>;
  getCategoryRevenue(params: CategoryRevenueQuery): Promise<unknown>;
  getCategoryTree(): Promise<unknown>;
  getCategoryPerformance(params: CategoryPerformanceQuery): Promise<unknown>;
  getCategoryHistory(params: CategoryHistoryQuery): Promise<unknown>;
  getBrandSummary(params: AnalyticsDateRange): Promise<unknown>;
  getBrandOrders(params: AnalyticsDateRange): Promise<unknown>;
  getOrdersSummary(params: AnalyticsDateRange): Promise<unknown>;
  getOrdersBySku(params: AnalyticsDateRange): Promise<unknown>;
  getTopVisitedProducts(limit: number): Promise<unknown>;
  getConversionByCategory(params: AnalyticsDateRange): Promise<unknown>;
  getCatalogAge(): Promise<unknown>;
  getMissingData(): Promise<unknown>;
  getProductPerformance(params: ProductPerformanceQuery): Promise<unknown>;
  streamProductPerformance(
    params: Omit<ProductPerformanceQuery, 'limit' | 'offset'>,
    columns: string[] | null,
    onTotal: (total: number) => Promise<void>,
    onRows: (rows: Record<string, unknown>[]) => Promise<boolean>,
    batchSize?: number,
  ): Promise<number>;
  getProductsLookup(params: ProductLookupQuery): Promise<unknown>;
  getProductsBySku(params: ProductsBySkuQuery): Promise<unknown>;
  getProductsBySkuBulk(
    params: ProductsBySkuBulkQuery,
  ): Promise<ProductsBySkuBulkResult>;
  getClassicsPage(params: ClassicsPageQuery): Promise<ClassicsPageResult>;
  getProductsVisitsBulk(params: ProductVisitsBulkQuery): Promise<unknown>;
  getProductsVisitsPage(params: ProductVisitsPageQuery): Promise<unknown>;
  getProductsVisitHistory(params: ProductVisitHistoryQuery): Promise<unknown>;
}
