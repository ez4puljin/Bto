import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  ConversionCreateRequestDto,
  ConversionDetailDto,
  type ConversionDto,
  ConversionGroupsRequestDto,
  ConversionListQueryDto,
  ConversionLocationRequestDto,
  ConversionPageDto,
  ConversionSettingsDto,
  HallMinResultDto,
} from '../dto/conversions.dto';
import {
  type ConversionDetail,
  type ConversionRow,
  PosConversionsService,
} from '../services/pos-conversions.service';
import { PosHallOrdersService } from '../services/pos-hall-orders.service';

const WORK = 'pos.conversions.manage';
const SETTINGS = 'pos.manage';

const text = (value: Decimal | null) => (value === null ? null : value.toFixed());

function rowDto(row: ConversionRow): ConversionDto {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    postedAt: row.postedAt?.toISOString() ?? null,
  };
}

function detailDto(detail: ConversionDetail): ConversionDetailDto {
  return {
    ...rowDto(detail),
    note: detail.note,
    postedByName: detail.postedByName,
    cancelledAt: detail.cancelledAt?.toISOString() ?? null,
    arrived: detail.arrived,
    updatedAt: detail.updatedAt.toISOString(),
    inputs: detail.inputs.map((line) => ({
      ...line,
      orderedQty: text(line.orderedQty),
      qty: line.qty.toFixed(),
      price: text(line.price),
      postedQty: text(line.postedQty),
      unitCost: text(line.unitCost),
    })),
    groups: detail.groups.map((group) => ({
      id: group.id,
      productIds: group.productIds,
      outputs: group.outputs.map((output) => ({
        ...output,
        qty: output.qty.toFixed(),
        price: text(output.price),
        unitCost: text(output.unitCost),
      })),
    })),
    balance: {
      ordered: detail.balance.ordered.toFixed(0),
      converted: detail.balance.converted.toFixed(0),
      produced: detail.balance.produced.toFixed(0),
      difference: detail.balance.difference.toFixed(0),
    },
  };
}

/** The supermarket's conversions (ADR-0309): «Супермаркет → Хөрвүүлэлт». */
@ApiTags('pos')
@Controller('pos/conversions')
export class PosConversionsController {
  constructor(
    private readonly conversions: PosConversionsService,
    private readonly halls: PosHallOrdersService,
  ) {}

  /** Where each hall's orders go, and the choices (the halls and their transfer pipelines). */
  @Get('settings')
  @RequirePermission(WORK)
  @ApiOkResponse({ type: ConversionSettingsDto })
  async settings(): Promise<ConversionSettingsDto> {
    const [locations, options] = await Promise.all([
      this.conversions.locations(),
      this.conversions.locationOptions(),
    ]);
    return { locations, ...options };
  }

  @Put('settings/:warehouseId')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: ConversionSettingsDto })
  async setLocation(
    @CurrentUser() ctx: AuthContext,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: ConversionLocationRequestDto,
  ): Promise<ConversionSettingsDto> {
    await this.conversions.setLocation(ctx, warehouseId, body);
    return this.settings();
  }

  /**
   * «Одоо шалгах» (ADR-0330): every hall with «Автомат захиалга» on orders what fell to its
   * minimum now, and every hall with «Тасарсан бараа» on what sold and ran out (ADR-0361), as the
   * hourly job does; answers what each hall did.
   */
  @Post('settings/hall-min/run')
  @RequirePermission(SETTINGS)
  @Idempotent()
  @HttpCode(200)
  @ApiOkResponse({ type: [HallMinResultDto] })
  async runHallMin(): Promise<HallMinResultDto[]> {
    return this.halls.runAll();
  }

  @Get()
  @RequirePermission(WORK)
  @ApiOkResponse({ type: ConversionPageDto })
  async list(@Query() query: ConversionListQueryDto): Promise<ConversionPageDto> {
    const page = await this.conversions.list(query);
    return { data: page.data.map(rowDto), nextCursor: page.nextCursor };
  }

  /** «Захиалга илгээх»: the order on the board's hall pipeline, then the conversion order. */
  @Post()
  @RequirePermission(WORK)
  @Idempotent()
  @ApiOkResponse({ type: ConversionDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: ConversionCreateRequestDto,
  ): Promise<ConversionDetailDto> {
    const id = await this.conversions.create(ctx, {
      warehouseId: body.warehouseId,
      note: body.note ?? null,
      lines: body.lines.map((line) => ({
        productUnitId: line.productUnitId,
        qty: new Decimal(line.qty),
      })),
    });
    return detailDto(await this.conversions.get(id));
  }

  @Get(':id')
  @RequirePermission(WORK)
  @ApiOkResponse({ type: ConversionDetailDto })
  async get(@Param('id', ParseIntPipe) id: number): Promise<ConversionDetailDto> {
    return detailDto(await this.conversions.get(id));
  }

  /** What each ordered good was converted into, the whole order at once (OPEN only). */
  @Put(':id/groups')
  @RequirePermission(WORK)
  @ApiOkResponse({ type: ConversionDetailDto })
  async saveGroups(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ConversionGroupsRequestDto,
  ): Promise<ConversionDetailDto> {
    await this.conversions.saveGroups(
      ctx,
      id,
      body.groups.map((group) => ({
        productIds: group.productIds,
        outputs: group.outputs.map((output) => ({
          productId: output.productId,
          qty: new Decimal(output.qty),
        })),
      })),
    );
    return detailDto(await this.conversions.get(id));
  }

  /** «Хөрвүүлэлт батлах»: the goods leave the hall's floor and what they became arrives (CV). */
  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission(WORK)
  @Idempotent()
  @ApiOkResponse({ type: ConversionDetailDto })
  async post(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ConversionDetailDto> {
    await this.conversions.post(ctx, id);
    return detailDto(await this.conversions.get(id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WORK)
  @Idempotent()
  @ApiOkResponse({ type: ConversionDetailDto })
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ConversionDetailDto> {
    await this.conversions.cancel(ctx, id);
    return detailDto(await this.conversions.get(id));
  }
}
