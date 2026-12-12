import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { StaffRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { FINANCE, MODERATION, StaffRoles } from '../auth/staff';
import type { StaffRequest } from '../auth/staff';
import { StaffGuard } from '../auth/staff.guard';
import {
  ModuleEnabledGuard,
  RequiresModule,
} from '../modules/module-enabled.guard';
import {
  CategoryDto,
  RemittedDto,
  StaffReasonDto,
  UpdateCategoryDto,
} from './dto/market.dto';
import { MarketDeliveryService } from './market-delivery.service';
import { MarketLivesService } from './market-lives.service';
import { MarketService } from './market.service';

const pick = <T extends string>(v: string | undefined, allowed: T[]) =>
  allowed.includes(v as T) ? (v as T) : undefined;

// Back-office: every member sees the shops of their countries; moderation
// suspends shops, hides products and closes reports. Super admins edit the
// categories.
@Controller('staff/market')
@UseGuards(JwtAuthGuard, StaffGuard, ModuleEnabledGuard)
@RequiresModule('MARKETPLACE')
export class StaffMarketController {
  constructor(
    private readonly market: MarketService,
    private readonly lives: MarketLivesService,
    private readonly delivery: MarketDeliveryService,
  ) {}

  // Deliveries by Zedeka: open ones, and the cash Zedeka still owes Viewzo.
  @Get('deliveries')
  deliveries(@Req() req: StaffRequest, @Query('filter') filter?: string) {
    return this.delivery.staffList(
      req.staff,
      pick(filter, ['open', 'due', 'all']) ?? 'open',
    );
  }

  @Post('deliveries/:id/remitted')
  @HttpCode(200)
  @StaffRoles(...FINANCE)
  remitted(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RemittedDto,
  ) {
    return this.delivery.markRemitted(req.staff, id, dto.paid);
  }

  @Get('lives')
  programme(@Req() req: StaffRequest) {
    return this.lives.staffProgramme(req.staff);
  }

  @Post('lives/:id/hide')
  @HttpCode(200)
  @StaffRoles(...MODERATION)
  hideLive(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StaffReasonDto,
  ) {
    return this.lives.setHidden(req.staff, id, true, dto.reason);
  }

  @Post('lives/:id/show')
  @HttpCode(200)
  @StaffRoles(...MODERATION)
  showLive(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StaffReasonDto,
  ) {
    return this.lives.setHidden(req.staff, id, false, dto.reason);
  }

  @Get('shops')
  shops(
    @Req() req: StaffRequest,
    @Query('status') status?: string,
    @Query('q') q?: string,
  ) {
    return this.market.staffShops(req.staff, {
      status: pick(status, ['active', 'suspended']),
      q: q?.slice(0, 80),
    });
  }

  @Post('shops/:id/suspend')
  @HttpCode(200)
  @StaffRoles(...MODERATION)
  suspend(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StaffReasonDto,
  ) {
    return this.market.suspendShop(req.staff, id, true, dto.reason);
  }

  @Post('shops/:id/restore')
  @HttpCode(200)
  @StaffRoles(...MODERATION)
  restore(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StaffReasonDto,
  ) {
    return this.market.suspendShop(req.staff, id, false, dto.reason);
  }

  @Get('products')
  products(
    @Req() req: StaffRequest,
    @Query('status') status?: string,
    @Query('q') q?: string,
  ) {
    return this.market.staffProducts(req.staff, {
      status: pick(status, ['visible', 'hidden', 'reported']),
      q: q?.slice(0, 80),
    });
  }

  @Post('products/:id/hide')
  @HttpCode(200)
  @StaffRoles(...MODERATION)
  hide(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StaffReasonDto,
  ) {
    return this.market.hideProduct(req.staff, id, true, dto.reason);
  }

  @Post('products/:id/show')
  @HttpCode(200)
  @StaffRoles(...MODERATION)
  show(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StaffReasonDto,
  ) {
    return this.market.hideProduct(req.staff, id, false, dto.reason);
  }

  @Get('reports')
  reports(@Req() req: StaffRequest, @Query('done') done?: string) {
    return this.market.staffReports(req.staff, done !== '1');
  }

  @Post('reports/:id/resolve')
  @HttpCode(200)
  @StaffRoles(...MODERATION)
  resolve(@Req() req: StaffRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.market.resolveReport(req.staff, id);
  }

  @Get('categories')
  categories() {
    return this.market.staffCategories();
  }

  @Post('categories')
  @StaffRoles(StaffRole.SUPER_ADMIN)
  createCategory(@Req() req: StaffRequest, @Body() dto: CategoryDto) {
    return this.market.createCategory(req.staff, dto);
  }

  @Patch('categories/:id')
  @StaffRoles(StaffRole.SUPER_ADMIN)
  updateCategory(
    @Req() req: StaffRequest,
    @Param('id') id: string,
    @Body() dto: UpdateCategoryDto,
  ) {
    return this.market.updateCategory(req.staff, id, dto);
  }
}
