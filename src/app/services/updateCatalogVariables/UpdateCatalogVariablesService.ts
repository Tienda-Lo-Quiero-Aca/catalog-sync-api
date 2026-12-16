import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PostgresUpdateCatalogVariablesRepository } from 'src/app/drivers/repositories/postgres/updateCatalogVariables/PostgresUpdateCatalogVariablesRepository';
import { invalidateUpdateCatalogVariablesCache } from 'src/core/drivers/update-catalog-meli/UpdateCatalogVariablesCacheInvalidator';

export type UpdateCatalogVariableBody = {
  value?: unknown;
  active?: unknown;
};

const NAME_PATTERN = /^[a-z0-9_-]{1,50}$/;

/**
 * Variables de update-catalog-meli. Hoy son porcentajes que se suman al
 * precio de la clasica: premium = clasica x (1 + total / 100).
 */
@Injectable()
export class UpdateCatalogVariablesService {
  constructor(
    private readonly repository: PostgresUpdateCatalogVariablesRepository,
  ) {}

  /** Lo que consume update-catalog-meli: solo las activas */
  async getActive() {
    const variables = (await this.repository.list()).filter(
      (variable) => variable.active,
    );

    return {
      variables: variables.map(({ name, value }) => ({ name, value })),
      total:
        Math.round(
          variables.reduce((sum, variable) => sum + variable.value, 0) * 1e6,
        ) / 1e6,
      updatedAt:
        variables
          .map((variable) => variable.updatedAt)
          .sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
    };
  }

  async put(name: string, body: UpdateCatalogVariableBody) {
    if (!NAME_PATTERN.test(name)) {
      throw new BadRequestException(
        'name must be 1-50 chars: lowercase letters, digits, _ or -',
      );
    }

    const value = Number(body?.value);
    if (
      body?.value === null ||
      body?.value === undefined ||
      body?.value === '' ||
      !Number.isFinite(value)
    ) {
      throw new BadRequestException('value must be a number');
    }
    if (body.active !== undefined && typeof body.active !== 'boolean') {
      throw new BadRequestException('active must be a boolean');
    }

    const variable = await this.repository.upsert(
      name,
      value,
      body.active ?? true,
    );
    const cacheInvalidated = await invalidateUpdateCatalogVariablesCache();
    return { variable, cacheInvalidated };
  }

  async delete(name: string) {
    if (!(await this.repository.delete(name))) {
      throw new NotFoundException(`variable ${name} not found`);
    }
    const cacheInvalidated = await invalidateUpdateCatalogVariablesCache();
    return { deleted: name, cacheInvalidated };
  }
}
