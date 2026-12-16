import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { InternalApiKeyGuard } from 'src/app/guards/InternalApiKey.guard';
import { LiveStatusService } from 'src/app/services/liveStatus/LiveStatusService';

@ApiTags('Internal - Live Status')
@Controller('internal/live-status')
export class LiveStatusController {
  constructor(private readonly service: LiveStatusService) {}

  @Get()
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('internal-api-key')
  @ApiOperation({
    summary: 'Que esta procesando la API ahora: webhooks, backfill y Redis',
    description:
      'Solo lectura. Pensado para una pantalla que se refresca cada 15 s: la respuesta se cachea 10 s y la comparten todos los que consultan.',
  })
  getStatus() {
    return this.service.getStatus();
  }
}
