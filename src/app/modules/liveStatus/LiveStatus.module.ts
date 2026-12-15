import { Module } from '@nestjs/common';
import { LiveStatusController } from 'src/app/controllers/liveStatus/LiveStatus.controller';
import { LiveStatusService } from 'src/app/services/liveStatus/LiveStatusService';

@Module({
  controllers: [LiveStatusController],
  providers: [LiveStatusService],
})
export class LiveStatusModule {}
