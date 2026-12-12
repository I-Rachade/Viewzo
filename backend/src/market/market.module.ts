import { Module } from '@nestjs/common';
import { StaffGuard } from '../auth/staff.guard';
import { LiveModule } from '../live/live.module';
import { NotificationsModule } from '../notifications/notifications.module';
import {
  MarketController,
  SellerMarketController,
  ShopImagesController,
  ZedekaWebhookController,
} from './market.controller';
import { MarketDeliveryService } from './market-delivery.service';
import { MarketLivesService } from './market-lives.service';
import { MarketService } from './market.service';
import { StaffMarketController } from './staff-market.controller';
import { ZedekaClient } from './zedeka.client';

// "Viewzo Marché": public shops and products. Switched on in the back-office.
@Module({
  imports: [LiveModule, NotificationsModule],
  controllers: [
    MarketController,
    ShopImagesController,
    SellerMarketController,
    StaffMarketController,
    ZedekaWebhookController,
  ],
  providers: [
    MarketService,
    MarketLivesService,
    MarketDeliveryService,
    ZedekaClient,
    StaffGuard,
  ],
})
export class MarketModule {}
