jest.mock('src/app/services/liveStatus/LiveStatusService', () => ({
  LiveStatusService: class {},
}));

import { InternalApiKeyGuard } from 'src/app/guards/InternalApiKey.guard';
import { LiveStatusController } from './LiveStatus.controller';

/** La respuesta trae ids de publicaciones y mensajes de error: no va abierta. */
it('live-status pide api key', () => {
  const guards = Reflect.getMetadata(
    '__guards__',
    Object.getOwnPropertyDescriptor(LiveStatusController.prototype, 'getStatus')
      ?.value as object,
  ) as unknown[];

  expect(guards).toContain(InternalApiKeyGuard);
});
