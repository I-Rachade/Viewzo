import { Module } from '@nestjs/common';
import { StaffGuard } from '../auth/staff.guard';
import { LiveModule } from '../live/live.module';
import {
  MarketController,
  SellerMarketController,
  ShopImagesController,
} from './market.controller';
import { MarketLivesService } from './market-lives.service';
import { MarketService } from './market.service';
import { StaffMarketController } from './staff-market.controller';

// "Viewzo Marché": public shops and products. Switched on in the back-office.
@Module({
  imports: [LiveModule],
  controllers: [
    MarketController,
    ShopImagesController,
    SellerMarketController,
    StaffMarketController,
  ],
  providers: [MarketService, MarketLivesService, StaffGuard],
})
export class MarketModule {}
