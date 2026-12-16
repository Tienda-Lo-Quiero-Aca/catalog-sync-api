import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { POSTGRES_POOL } from 'src/app/modules/database/Database.module';

export type UpdateCatalogVariable = {
  name: string;
  value: number;
  active: boolean;
  updatedAt: Date;
};

type Row = {
  name: string;
  value: string;
  active: boolean;
  updated_at: Date;
};

const toVariable = (row: Row): UpdateCatalogVariable => ({
  name: row.name,
  value: Number(row.value),
  active: row.active,
  updatedAt: row.updated_at,
});

const COLUMNS = 'name, value, active, updated_at';

/** Tabla update_catalog_variables (creada a mano, ver docs/operacion.md) */
@Injectable()
export class PostgresUpdateCatalogVariablesRepository {
  constructor(@Inject(POSTGRES_POOL) private readonly pool: Pool) {}

  async list(): Promise<UpdateCatalogVariable[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM update_catalog_variables ORDER BY name`,
    );
    return rows.map(toVariable);
  }

  async upsert(
    name: string,
    value: number,
    active: boolean,
  ): Promise<UpdateCatalogVariable> {
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO update_catalog_variables (name, value, active)
       VALUES ($1, $2, $3)
       ON CONFLICT (name) DO UPDATE SET
         value = EXCLUDED.value,
         active = EXCLUDED.active,
         updated_at = now()
       RETURNING ${COLUMNS}`,
      [name, value, active],
    );
    return toVariable(rows[0]);
  }

  /** true si existia */
  async delete(name: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `DELETE FROM update_catalog_variables WHERE name = $1`,
      [name],
    );
    return (rowCount ?? 0) > 0;
  }
}
