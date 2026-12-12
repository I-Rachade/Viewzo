import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthUser } from '../auth/jwt.strategy';
import { PhoneVerifiedGuard } from '../auth/phone-verified.guard';
import {
  ModuleEnabledGuard,
  RequiresModule,
} from '../modules/module-enabled.guard';
import { AvailabilityDto } from './dto/booking.dto';
import { AcceptLiveDto, RespondInviteDto } from './dto/live.dto';
import { LiveBookingsService } from './live-bookings.service';
import { LiveOffersService } from './live-offers.service';

type Req = { user: AuthUser };

// The creator's side: offers to accept, invitations, and their own lives.
@Controller('me/live-tasks')
@UseGuards(JwtAuthGuard, ModuleEnabledGuard)
@RequiresModule('LIVE_SALES')
export class CreatorLiveController {
  constructor(
    private readonly offers: LiveOffersService,
    private readonly bookings: LiveBookingsService,
  ) {}

  @Get()
  home(@Req() req: Req) {
    return this.offers.creatorHome(req.user.userId);
  }

  // When shops can book the creator's live, and the price of the hour.
  @Get('availability')
  availability(@Req() req: Req) {
    return this.bookings.availability(req.user.userId);
  }

  @Put('availability')
  @UseGuards(PhoneVerifiedGuard)
  setAvailability(@Req() req: Req, @Body() dto: AvailabilityDto) {
    return this.bookings.setAvailability(req.user.userId, dto);
  }

  @Get('sessions/:id')
  board(@Req() req: Req, @Param('id', ParseUUIDPipe) id: string) {
    return this.offers.creatorBoard(req.user.userId, id);
  }

  @Post('offers/:id/accept')
  @UseGuards(PhoneVerifiedGuard)
  accept(
    @Req() req: Req,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcceptLiveDto,
  ) {
    return this.offers.accept(req.user.userId, id, dto.scheduledAt);
  }

  @Post('sessions/:id/respond')
  @HttpCode(200)
  @UseGuards(PhoneVerifiedGuard)
  respond(
    @Req() req: Req,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RespondInviteDto,
  ) {
    return this.offers.respond(
      req.user.userId,
      id,
      dto.accept,
      dto.scheduledAt,
    );
  }

  @Patch('sessions/:id')
  reschedule(
    @Req() req: Req,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcceptLiveDto,
  ) {
    return this.offers.reschedule(req.user.userId, id, dto.scheduledAt);
  }

  @Post('sessions/:id/withdraw')
  @HttpCode(200)
  withdraw(@Req() req: Req, @Param('id', ParseUUIDPipe) id: string) {
    return this.offers.withdraw(req.user.userId, id);
  }

  @Post('sessions/:id/start')
  @HttpCode(200)
  start(@Req() req: Req, @Param('id', ParseUUIDPipe) id: string) {
    return this.offers.startAsCreator(req.user.userId, id);
  }

  @Post('sessions/:id/stop')
  @HttpCode(200)
  stop(@Req() req: Req, @Param('id', ParseUUIDPipe) id: string) {
    return this.offers.stopAsCreator(req.user.userId, id);
  }
}
