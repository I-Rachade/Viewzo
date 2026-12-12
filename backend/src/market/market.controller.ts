import { BookLiveDto } from '../live/dto/booking.dto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { clientIp } from '../auth/client-ip';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthUser } from '../auth/jwt.strategy';
import {
  ModuleEnabledGuard,
  RequiresModule,
} from '../modules/module-enabled.guard';
import {
  MarketProductDto,
  MarketQueryDto,
  OrderDto,
  TrackOrderDto,
  ReportDto,
  ShopDto,
  UpdateMarketProductDto,
} from './dto/market.dto';
import {
  LivePublicDto,
  ProgrammeQueryDto,
  ScheduleLiveDto,
} from './dto/market-lives.dto';
import { MarketDeliveryService } from './market-delivery.service';
import { MarketLivesService } from './market-lives.service';
import { MAX_IMAGE_BYTES, MarketService } from './market.service';
import type { UploadedImage } from './market.service';

type AuthReq = { user: AuthUser };

// The public Marché: no login, so shops can share their link anywhere.
@Controller('market')
@UseGuards(ModuleEnabledGuard)
@RequiresModule('MARKETPLACE')
export class MarketController {
  constructor(
    private readonly market: MarketService,
    private readonly lives: MarketLivesService,
    private readonly delivery: MarketDeliveryService,
  ) {}

  // Tracking of a delivery: the code and the phone given with the order.
  @Post('orders/track')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  track(@Body() dto: TrackOrderDto) {
    return this.delivery.track(dto.code, dto.phone);
  }

  // The programme of the lives: on now, then the next 7 days.
  @Get('lives')
  programme(@Query() query: ProgrammeQueryDto) {
    return this.lives.programme(query);
  }

  @Get('lives/:id')
  live(@Param('id', ParseUUIDPipe) id: string) {
    return this.lives.one(id);
  }

  @Get('categories')
  categories() {
    return this.market.categories();
  }

  @Get('stats')
  stats() {
    return this.market.stats();
  }

  @Get('products')
  products(@Query() query: MarketQueryDto) {
    return this.market.products(query);
  }

  @Get('products/:id')
  product(@Param('id', ParseUUIDPipe) id: string) {
    return this.market.product(id);
  }

  @Post('products/:id/order')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  order(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OrderDto,
  ) {
    return this.market.order(id, dto, clientIp(req));
  }

  @Get('shops')
  shops(@Query() query: MarketQueryDto) {
    return this.market.shops(query);
  }

  @Get('shops/:slug')
  shop(@Param('slug') slug: string) {
    return this.market.shop(slug.toLowerCase());
  }

  @Post('reports')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  report(@Req() req: Request, @Body() dto: ReportDto) {
    return this.market.report(dto, clientIp(req));
  }
}

// Shop pictures are public: product photos, logos and covers.
@Controller('files/shop')
export class ShopImagesController {
  constructor(private readonly market: MarketService) {}

  @Get(':id')
  @Header('Cache-Control', 'public, max-age=604800, immutable')
  @Header('X-Content-Type-Options', 'nosniff')
  async open(
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { mimeType, body } = await this.market.openImage(id);
    res.setHeader('Content-Type', mimeType);
    return new StreamableFile(body);
  }
}

// The seller's side: their shop, products and the orders sent on WhatsApp.
@Controller('me/market')
@UseGuards(JwtAuthGuard, ModuleEnabledGuard)
@RequiresModule('MARKETPLACE')
export class SellerMarketController {
  constructor(
    private readonly market: MarketService,
    private readonly lives: MarketLivesService,
    private readonly delivery: MarketDeliveryService,
  ) {}

  // "Me rappeler": any signed-in user, not only sellers.
  @Get('reminders')
  reminders(@Req() req: AuthReq) {
    return this.lives.myReminders(req.user.userId);
  }

  @Post('reminders/:sessionId')
  @HttpCode(200)
  remind(
    @Req() req: AuthReq,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.lives.remind(req.user.userId, sessionId);
  }

  @Delete('reminders/:sessionId')
  @HttpCode(200)
  forget(
    @Req() req: AuthReq,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.lives.forget(req.user.userId, sessionId);
  }

  @Get('lives')
  myLives(@Req() req: AuthReq) {
    return this.lives.mine(req.user.userId);
  }

  @Post('lives')
  scheduleLive(@Req() req: AuthReq, @Body() dto: ScheduleLiveDto) {
    return this.lives.schedule(req.user.userId, dto);
  }

  // Booking a creator's live by the hour.
  @Get('creators')
  bookableCreators(@Req() req: AuthReq) {
    return this.lives.bookableCreators(req.user.userId);
  }

  @Post('bookings')
  book(@Req() req: AuthReq, @Body() dto: BookLiveDto) {
    return this.lives.book(req.user.userId, dto);
  }

  @Post('bookings/:id/cancel')
  @HttpCode(200)
  cancelBooking(@Req() req: AuthReq, @Param('id', ParseUUIDPipe) id: string) {
    return this.lives.cancelBooking(req.user.userId, id);
  }

  @Patch('lives/:id')
  setLivePublic(
    @Req() req: AuthReq,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LivePublicDto,
  ) {
    return this.lives.setPublic(req.user.userId, id, dto.public);
  }

  @Get('shop')
  shop(@Req() req: AuthReq) {
    return this.market.myShop(req.user.userId);
  }

  @Put('shop')
  saveShop(@Req() req: AuthReq, @Body() dto: ShopDto) {
    return this.market.saveShop(req.user.userId, dto);
  }

  @Post('images')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
    }),
  )
  upload(@Req() req: AuthReq, @UploadedFile() file: UploadedImage | undefined) {
    return this.market.uploadImage(req.user.userId, file);
  }

  @Get('products')
  products(@Req() req: AuthReq) {
    return this.market.myProducts(req.user.userId);
  }

  @Post('products')
  create(@Req() req: AuthReq, @Body() dto: MarketProductDto) {
    return this.market.createProduct(req.user.userId, dto);
  }

  @Patch('products/:id')
  update(
    @Req() req: AuthReq,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMarketProductDto,
  ) {
    return this.market.updateProduct(req.user.userId, id, dto);
  }

  @Delete('products/:id')
  @HttpCode(204)
  remove(@Req() req: AuthReq, @Param('id', ParseUUIDPipe) id: string) {
    return this.market.deleteProduct(req.user.userId, id);
  }

  @Get('orders')
  orders(@Req() req: AuthReq) {
    return this.market.myOrders(req.user.userId);
  }

  // "Confirmer et envoyer à Zedeka" (again after a cancellation or release).
  @Post('orders/:id/delivery')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  sendDelivery(@Req() req: AuthReq, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.send(req.user.userId, id);
  }

  @Post('orders/:id/delivery/cancel')
  @HttpCode(200)
  cancelDelivery(@Req() req: AuthReq, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.cancel(req.user.userId, id);
  }
}

// Zedeka's status messages (partner API webhook). No login: the signature is
// checked and the delivery is re-read from Zedeka.
@Controller('webhooks/zedeka')
export class ZedekaWebhookController {
  constructor(private readonly delivery: MarketDeliveryService) {}

  @Post()
  @HttpCode(200)
  async notify(
    @Req() req: Request & { rawBody?: Buffer },
    @Body() body: unknown,
    @Headers('x-zedeka-timestamp') timestamp?: string,
    @Headers('x-zedeka-signature') signature?: string,
  ) {
    await this.delivery.webhook(body, req.rawBody, timestamp, signature);
    return { received: true };
  }
}
