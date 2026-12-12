import { Module } from '@nestjs/common';
import { StaffGuard } from '../auth/staff.guard';
import {
  MarketController,
  SellerMarketController,
  ShopImagesController,
} from './market.controller';
import { MarketService } from './market.service';
import { StaffMarketController } from './staff-market.controller';

// "Viewzo Marché": public shops and products. Switched on in the back-office.
@Module({
  controllers: [
    MarketController,
    ShopImagesController,
    SellerMarketController,
    StaffMarketController,
  ],
  providers: [MarketService, StaffGuard],
})
export class MarketModule {}
