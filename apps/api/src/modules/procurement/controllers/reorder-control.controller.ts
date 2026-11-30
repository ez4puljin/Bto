import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../../identity';
import {
  type ReorderFiguresDto,
  ReorderPageDto,
  ReorderQueryDto,
} from '../dto/reorder-control.dto';
import { type ReorderFigures, ReorderControlService } from '../services/reorder-control.service';
import { READ } from '../services/support';

const figures = (row: ReorderFigures): ReorderFiguresDto => ({
  onHand: row.onHand.toFixed(),
  reserved: row.reserved.toFixed(),
  available: row.available.toFixed(),
  onTheWay: row.onTheWay.toFixed(),
  minQty: row.minQty === null ? null : row.minQty.toFixed(),
  monthlySales: row.monthlySales.toFixed(),
  daysLeft: row.daysLeft === null ? null : row.daysLeft.toFixed(1),
  status: row.status,
});

/** «Захиалах барааны хяналт» (ADR-0257): the reorder window, read-only. */
@ApiTags('procurement')
@Controller('procurement/reorder')
export class ReorderControlController {
  constructor(private readonly reorder: ReorderControlService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: ReorderPageDto })
  async list(@Query() query: ReorderQueryDto): Promise<ReorderPageDto> {
    const page = await this.reorder.list(query);
    return {
      ...page,
      refreshedAt: page.refreshedAt.toISOString(),
      data: page.data.map((row) => ({
        productId: row.productId,
        sku: row.sku,
        name: row.name,
        baseUnitName: row.baseUnitName,
        homeWarehouseId: row.homeWarehouseId,
        mainSupplierId: row.mainSupplierId,
        mainSupplierName: row.mainSupplierName,
        ...figures(row),
        locations: row.locations.map((line) => ({
          warehouseId: line.warehouseId,
          ...figures(line),
        })),
      })),
    };
  }
}
