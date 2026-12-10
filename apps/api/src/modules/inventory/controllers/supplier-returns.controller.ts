import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { AppError } from '../../../common/errors/app-error';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  CreateSupplierReturnDto,
  SetSupplierReturnLocationDto,
  SupplierReturnContextDto,
  SupplierReturnDetailDto,
  SupplierReturnLineRequestDto,
  SupplierReturnListQueryDto,
  SupplierReturnPageDto,
  SupplierReturnPriceDto,
  SupplierReturnPriceQueryDto,
  UpdateSupplierReturnDto,
  UpdateSupplierReturnLineDto,
} from '../dto/supplier-returns.dto';
import { ReviseIssueDto } from '../dto/issues.dto';
import { revisionInput } from './issues.controller';
import {
  mayEnter,
  type SupplierReturnDetail,
  SupplierReturnsService,
} from '../services/supplier-returns.service';

const APPROVE = 'inventory.supplier_returns.approve';

/** `inventory.supplier_returns.enter` or `.approve`: either opens the menu (ADR-0328). */
function assertEnter(ctx: AuthContext): void {
  if (!mayEnter(ctx)) {
    throw new AppError('FORBIDDEN', 'missing permission inventory.supplier_returns.enter', {
      reason: 'PERMISSION',
      permission: 'inventory.supplier_returns.enter',
    });
  }
}

export function toSupplierReturnDto(row: SupplierReturnDetail): SupplierReturnDetailDto {
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    issuedOn: row.issuedOn,
    supplierId: row.recipientSupplierId,
    supplierName: row.recipientName ?? '',
    warehouseId: row.warehouseId,
    warehouseName: row.warehouseName,
    note: row.note,
    total: row.lines
      .reduce((sum, line) => sum.plus(line.returnAmount ?? 0), new Decimal(0))
      .toFixed(2),
    createdById: row.createdById,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
    postedByName: row.postedByName,
    postedAt: row.postedAt?.toISOString() ?? null,
    effectiveDate: row.effectiveDate,
    correctsIssueId: row.correctsIssueId,
    correctsIssueNumber: row.correctsIssueNumber,
    correctedByIssueId: row.correctedByIssueId,
    correctedByIssueNumber: row.correctedByIssueNumber,
    revisions: row.revisions.map((revision) => ({
      ...revision,
      createdAt: revision.createdAt.toISOString(),
    })),
    lines: row.lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      productSku: line.productSku,
      productName: line.productName,
      productUnitId: line.productUnitId,
      unitName: line.unitName,
      enteredQty: line.enteredQty.toFixed(),
      qtyBase: line.qtyBase.toFixed(),
      warehouseId: line.warehouseId,
      warehouseName: line.warehouseName,
      unitPrice: line.returnUnitPrice?.toFixed(2) ?? null,
      amount: line.returnAmount?.toFixed(2) ?? null,
      lastReceiptPrice: line.lastReceiptPrice?.toFixed(2) ?? null,
      createdById: line.createdById,
      createdByName: line.createdByName,
      createdAt: line.createdAt.toISOString(),
    })),
  };
}

/**
 * «Нийлүүлэгчийн буцаалт» (ADR-0328): sellers and keepers put goods from their own location on a
 * supplier return being recorded; the accountant and the floor organiser change quantities and
 * prices and approve it. The return prices are shown here to everyone who may enter lines (the
 * owner's ask: the line's amount shows before it is added).
 */
@ApiTags('inventory')
@Controller('supplier-returns')
export class SupplierReturnsController {
  constructor(private readonly returns: SupplierReturnsService) {}

  @Get('context')
  @Authenticated()
  @ApiOkResponse({ type: SupplierReturnContextDto })
  context(@CurrentUser() ctx: AuthContext): Promise<SupplierReturnContextDto> {
    assertEnter(ctx);
    return this.returns.context(ctx);
  }

  /** The caller's own location for the lines they add (the menu's settings). */
  @Put('location')
  @Authenticated()
  @ApiOkResponse({ type: SupplierReturnContextDto })
  setLocation(
    @CurrentUser() ctx: AuthContext,
    @Body() body: SetSupplierReturnLocationDto,
  ): Promise<SupplierReturnContextDto> {
    assertEnter(ctx);
    return this.returns.setLocation(ctx, body.warehouseId);
  }

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: SupplierReturnPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SupplierReturnListQueryDto,
  ): Promise<SupplierReturnPageDto> {
    assertEnter(ctx);
    const page = await this.returns.list(query);
    return {
      data: page.data.map((row) => ({
        ...row,
        total: row.total.toFixed(2),
        createdAt: row.createdAt.toISOString(),
        postedAt: row.postedAt?.toISOString() ?? null,
      })),
      nextCursor: page.nextCursor,
    };
  }

  @Get(':id')
  @Authenticated()
  @ApiOkResponse({ type: SupplierReturnDetailDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SupplierReturnDetailDto> {
    assertEnter(ctx);
    return toSupplierReturnDto(await this.returns.get(id));
  }

  /** The supplier's last receipt price of one unit of a product: the line's starting price. */
  @Get(':id/price')
  @Authenticated()
  @ApiOkResponse({ type: SupplierReturnPriceDto })
  async price(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: SupplierReturnPriceQueryDto,
  ): Promise<SupplierReturnPriceDto> {
    assertEnter(ctx);
    const price = await this.returns.price(id, query.productUnitId);
    return { unitPrice: price?.toFixed(2) ?? null };
  }

  @Post()
  @Authenticated()
  @Idempotent()
  @ApiCreatedResponse({ type: SupplierReturnDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: CreateSupplierReturnDto,
  ): Promise<SupplierReturnDetailDto> {
    assertEnter(ctx);
    return toSupplierReturnDto(
      await this.returns.create(ctx, { supplierId: body.supplierId, note: body.note ?? null }),
    );
  }

  @Patch(':id')
  @Authenticated()
  @ApiOkResponse({ type: SupplierReturnDetailDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateSupplierReturnDto,
  ): Promise<SupplierReturnDetailDto> {
    assertEnter(ctx);
    return toSupplierReturnDto(
      await this.returns.update(ctx, id, {
        ...(body.note === undefined ? {} : { note: body.note }),
        ...(body.issuedOn === undefined ? {} : { issuedOn: body.issuedOn }),
      }),
    );
  }

  /** A line from the caller's own location, at the supplier's last receipt price. */
  @Post(':id/lines')
  @Authenticated()
  @ApiCreatedResponse({ type: SupplierReturnDetailDto })
  async addLine(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SupplierReturnLineRequestDto,
  ): Promise<SupplierReturnDetailDto> {
    assertEnter(ctx);
    return toSupplierReturnDto(
      await this.returns.addLine(ctx, id, {
        productUnitId: body.productUnitId,
        enteredQty: new Decimal(body.enteredQty),
      }),
    );
  }

  /** The approver changes any line's quantity or price; a maker their own line's quantity. */
  @Patch('lines/:lineId')
  @Authenticated()
  @ApiOkResponse({ type: SupplierReturnDetailDto })
  async updateLine(
    @CurrentUser() ctx: AuthContext,
    @Param('lineId', ParseIntPipe) lineId: number,
    @Body() body: UpdateSupplierReturnLineDto,
  ): Promise<SupplierReturnDetailDto> {
    assertEnter(ctx);
    return toSupplierReturnDto(
      await this.returns.updateLine(ctx, lineId, {
        ...(body.enteredQty === undefined ? {} : { enteredQty: new Decimal(body.enteredQty) }),
        ...(body.unitPrice === undefined
          ? {}
          : { returnUnitPrice: body.unitPrice === null ? null : new Decimal(body.unitPrice) }),
      }),
    );
  }

  @Delete('lines/:lineId')
  @Authenticated()
  @ApiOkResponse({ type: SupplierReturnDetailDto })
  async removeLine(
    @CurrentUser() ctx: AuthContext,
    @Param('lineId', ParseIntPipe) lineId: number,
  ): Promise<SupplierReturnDetailDto> {
    assertEnter(ctx);
    return toSupplierReturnDto(await this.returns.removeLine(ctx, lineId));
  }

  /** Approved: every location's part leaves at once and the supplier's payable falls. */
  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @Idempotent()
  @ApiOkResponse({ type: SupplierReturnDetailDto })
  async approve(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SupplierReturnDetailDto> {
    return toSupplierReturnDto(await this.returns.approve(ctx, id));
  }

  /**
   * ADR-0335: the approver edits an approved return in place (quantities, prices, lines); the
   * changed locations post again and the supplier's credit follows; the edit is kept in its history.
   */
  @Post(':id/revise')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @Idempotent()
  @ApiOkResponse({ type: SupplierReturnDetailDto })
  async revise(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ReviseIssueDto,
  ): Promise<SupplierReturnDetailDto> {
    return toSupplierReturnDto(await this.returns.revise(ctx, id, revisionInput(body)));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: SupplierReturnDetailDto })
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SupplierReturnDetailDto> {
    assertEnter(ctx);
    return toSupplierReturnDto(await this.returns.cancel(ctx, id));
  }
}
