import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { InternalApiKeyGuard } from 'src/app/guards/InternalApiKey.guard';
import type { UpdateCatalogVariableBody } from 'src/app/services/updateCatalogVariables/UpdateCatalogVariablesService';
import { UpdateCatalogVariablesService } from 'src/app/services/updateCatalogVariables/UpdateCatalogVariablesService';

@ApiTags('Update catalog - Variables')
@ApiSecurity('internal-api-key')
@UseGuards(InternalApiKeyGuard)
@Controller('update-catalog/variables')
export class UpdateCatalogVariablesController {
  constructor(private readonly service: UpdateCatalogVariablesService) {}

  @Get()
  @ApiOperation({
    summary: 'Variables activas de update-catalog-meli',
    description:
      'update-catalog-meli calcula premium = clasica x (1 + total / 100) y cachea la respuesta 24 h. Si no hay variables activas usa su default (18 %). Requiere el header x-internal-api-key.',
  })
  get() {
    return this.service.getActive();
  }

  @Put(':name')
  @ApiOperation({
    summary: 'Crea o modifica una variable',
    description:
      'Despues de guardar le pide a update-catalog-meli que borre su cache (best effort: si falla, lo toma al vencer el cache). Requiere el header x-internal-api-key.',
  })
  @ApiParam({ name: 'name', example: 'comision' })
  @ApiBody({ schema: { example: { value: 18, active: true } } })
  put(@Param('name') name: string, @Body() body: UpdateCatalogVariableBody) {
    return this.service.put(name, body);
  }

  @Delete(':name')
  @ApiOperation({
    summary: 'Borra una variable',
    description:
      'Tambien le pide a update-catalog-meli que borre su cache. Para apagarla sin borrarla, usar PUT con active: false. Requiere el header x-internal-api-key.',
  })
  @ApiParam({ name: 'name', example: 'comision' })
  delete(@Param('name') name: string) {
    return this.service.delete(name);
  }
}
