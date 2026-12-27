import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '../../../common/auth/public.decorator';
import { invalid } from '../../../common/errors/app-error';
import {
  Authenticated,
  type AuthContext,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import { addDays } from '@tugeel/shared/time';
import {
  LABEL_CHANGES_MAX_DAYS,
  PickPrintRequestDto,
  PickPrintResultDto,
  PriceLabelChangesDto,
  PriceLabelChangesQueryDto,
  PriceLabelPendingDto,
  PriceLabelEscPosDto,
  PriceLabelEscPosRequestDto,
  PriceLabelItemDto,
  PriceLabelPrintRequestDto,
  PriceLabelPrintResultDto,
  PriceLabelSearchQueryDto,
  PriceLabelSheetDto,
  PriceLabelSheetRequestDto,
  PriceLabelTillDto,
  PriceLabelTillQueryDto,
  PrintBridgeDoneRequestDto,
  PrintBridgeNextDto,
  PrintJobDto,
  PrintStationChoiceDto,
  PrintStationCreatedDto,
  PrintStationCreateRequestDto,
  PrintStationDto,
  PrintStationUpdateRequestDto,
  TransferPaperDto,
  TransferPapersQueryDto,
  TransferPapersTakeRequestDto,
  WarehousePrinterDto,
} from '../dto/printing.dto';
import {
  changeDto,
  itemDto,
  jobDto,
  stationChoiceDto,
  stationDto,
  warehousePrinterDto,
} from '../dto/printing.mappers';
import { LabelFollowUpService } from '../services/label-follow-up.service';
import { PickPrintsService } from '../services/pick-prints.service';
import { PriceLabelsService } from '../services/price-labels.service';
import { PrintJobsService } from '../services/print-jobs.service';
import { PrintStationsService } from '../services/print-stations.service';
import { TransferPapersPrintService } from '../services/transfer-papers.service';
import { WarehousePrintersService } from '../services/warehouse-printers.service';

/**
 * Price labels from the staff app (ADR-0226). The routes are `@Authenticated()`: the right to print
 * is to be named as a cashier of a till (PRINT_NO_TILL otherwise), checked by the service.
 */
@ApiTags('printing')
@Controller()
export class PriceLabelsController {
  constructor(
    private readonly labels: PriceLabelsService,
    private readonly jobs: PrintJobsService,
    private readonly followUp: LabelFollowUpService,
  ) {}

  /**
   * «Үнийн өөрчлөлт» (ADR-0288): the products whose price changed in the days asked (at most
   * 92), each with its newest change and whether its label was printed since.
   */
  @Get('price-labels/changes')
  @RequirePermission('pricing.labels.followup')
  @ApiOkResponse({ type: PriceLabelChangesDto })
  async changes(@Query() query: PriceLabelChangesQueryDto): Promise<PriceLabelChangesDto> {
    if (query.dateTo < query.dateFrom) {
      throw invalid('dateTo', 'range', 'dateTo is before dateFrom');
    }
    if (addDays(query.dateFrom, LABEL_CHANGES_MAX_DAYS) < query.dateTo) {
      throw invalid('dateTo', 'range', `at most ${LABEL_CHANGES_MAX_DAYS} days`);
    }
    const { counts, rows, truncated } = await this.followUp.changes(query);
    return { counts, rows: rows.map(changeDto), truncated };
  }

  /** The till's products whose price changed lately and whose label nobody printed since. */
  @Get('price-labels/pending')
  @Authenticated()
  @ApiOkResponse({ type: [PriceLabelPendingDto] })
  async pending(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PriceLabelTillQueryDto,
  ): Promise<PriceLabelPendingDto[]> {
    return (await this.followUp.pendingFor(ctx, query.tillId)).map((one) => ({
      ...itemDto(one.item),
      changedAt: one.changedAt,
      oldPrice: one.oldPrice,
    }));
  }

  /** The caller's tills; PRINT_NO_TILL (403) without one. */
  @Get('price-labels/tills')
  @Authenticated()
  @ApiOkResponse({ type: [PriceLabelTillDto] })
  async tills(@CurrentUser() ctx: AuthContext): Promise<PriceLabelTillDto[]> {
    return (await this.labels.tillsOf(ctx)).map(({ id, code, name, storeName }) => ({
      id,
      code,
      name,
      storeName,
    }));
  }

  /**
   * The office's label sheet (owner 2026-12-12): ticked or scanned products at the till's prices
   * today, as its «Үнэ шалгах» shows them; PRINT_NO_TILL / PRINT_TILL_NOT_YOURS (403) as above.
   */
  @Post('price-labels/sheet')
  @Authenticated()
  @HttpCode(200)
  @ApiOkResponse({ type: PriceLabelSheetDto })
  async sheet(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PriceLabelSheetRequestDto,
  ): Promise<PriceLabelSheetDto> {
    const { till, date, labels, missing } = await this.labels.sheet(
      ctx,
      body.tillId,
      body.productIds,
    );
    return {
      till: { id: till.id, code: till.code, name: till.name, storeName: till.storeName },
      date,
      labels: labels.map(itemDto),
      missing,
    };
  }

  /** Up to 30 products the till sells, at its prices today; `q` empty answers nothing. */
  @Get('price-labels/products')
  @Authenticated()
  @ApiOkResponse({ type: [PriceLabelItemDto] })
  async products(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PriceLabelSearchQueryDto,
  ): Promise<PriceLabelItemDto[]> {
    const q = query.q?.trim() ?? '';
    if (q.length === 0) {
      await this.labels.till(ctx, query.tillId);
      return [];
    }
    return (await this.labels.search(ctx, query.tillId, q)).map(itemDto);
  }

  /** One product by a barcode (or its code); PRINT_PRODUCT_NOT_FOUND (404) if not sold there. */
  @Get('price-labels/barcode/:code')
  @Authenticated()
  @ApiOkResponse({ type: PriceLabelItemDto })
  async barcode(
    @CurrentUser() ctx: AuthContext,
    @Param('code') code: string,
    @Query() query: PriceLabelTillQueryDto,
  ): Promise<PriceLabelItemDto> {
    return itemDto(await this.labels.byCode(ctx, query.tillId, code));
  }

  /** The labels' ESC/POS bytes for the phone's Bluetooth printer; nothing is stored. */
  @Post('price-labels/escpos')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: PriceLabelEscPosDto })
  async escPos(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PriceLabelEscPosRequestDto,
  ): Promise<PriceLabelEscPosDto> {
    const { data, labels } = await this.labels.escPos(ctx, body, body.widthDots);
    return { data: data.toString('base64'), labels };
  }

  /** The printers a staff member with a till may send labels to. */
  @Get('print-stations')
  @Authenticated()
  @ApiOkResponse({ type: [PrintStationChoiceDto] })
  async stations(@CurrentUser() ctx: AuthContext): Promise<PrintStationChoiceDto[]> {
    return (await this.labels.stationsFor(ctx)).map(stationChoiceDto);
  }

  /** Queues the labels on a printer; poll GET /print-jobs/{jobId}. */
  @Post('price-labels/print')
  @Authenticated()
  @Idempotent()
  @ApiCreatedResponse({ type: PriceLabelPrintResultDto })
  async print(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PriceLabelPrintRequestDto,
  ): Promise<PriceLabelPrintResultDto> {
    const { job, labels } = await this.labels.print(ctx, body);
    return { jobId: job.id, labels };
  }

  /** A job the caller made (or any, with `pos.manage`). */
  @Get('print-jobs/:id')
  @Authenticated()
  @ApiOkResponse({ type: PrintJobDto })
  async job(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<PrintJobDto> {
    return jobDto(await this.jobs.get(ctx, id));
  }
}

/** The board's pick lists on the warehouses' own printers, and how those stand (ADR-0410). */
@ApiTags('printing')
@Controller('printing')
export class PickPrintsController {
  constructor(
    private readonly prints: PickPrintsService,
    private readonly printers: WarehousePrintersService,
    private readonly papers: TransferPapersPrintService,
  ) {}

  /**
   * Sends each warehouse's part of the orders' pick lists (or of a batch's sheets) to its own
   * printer; the parts no printer takes come back in `left` for the browser. The caller prints what
   * they see of the orders, as on their own paper.
   */
  @Post('pick-lists')
  @RequirePermission('sales.orders.read')
  @Idempotent()
  @ApiCreatedResponse({ type: PickPrintResultDto })
  pickLists(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PickPrintRequestDto,
  ): Promise<PickPrintResultDto> {
    return this.prints.print(
      ctx,
      body.batchId === undefined
        ? { orderIds: body.orderIds ?? [] }
        : { batchId: body.batchId, warehouseId: body.warehouseId ?? null },
    );
  }

  /** The warehouse lead's «Агуулахын принтер»: every warehouse, its printer and today's slips. */
  @Get('warehouses')
  @RequirePermission('sales.boards.overview')
  @ApiOkResponse({ type: [WarehousePrinterDto] })
  async warehouses(): Promise<WarehousePrinterDto[]> {
    return (await this.printers.list()).map(warehousePrinterDto);
  }

  /**
   * The hall movements' papers of the open orders, newest first, and where each stands (ADR-0411);
   * `waiting`: the ones the warehouse lead's PC is to print: the main load's movement documents, and
   * what an urgent order's warehouse printer did not print.
   */
  @Get('transfer-papers')
  @RequirePermission('sales.boards.overview')
  @ApiOkResponse({ type: [TransferPaperDto] })
  transferPapers(
    @CurrentUser() ctx: AuthContext,
    @Query() query: TransferPapersQueryDto,
  ): Promise<TransferPaperDto[]> {
    return this.papers.list(ctx, query.waiting ?? false);
  }

  /** The caller prints these: answers the ones nobody took before, so none comes out twice. */
  @Post('transfer-papers/take')
  @HttpCode(200)
  @RequirePermission('sales.boards.overview')
  @ApiOkResponse({ type: [TransferPaperDto] })
  takeTransferPapers(
    @CurrentUser() ctx: AuthContext,
    @Body() body: TransferPapersTakeRequestDto,
  ): Promise<TransferPaperDto[]> {
    return this.papers.take(ctx, body.ids);
  }
}

/** The office's «Систем → Принтер» (ADR-0226 #6): `pos.manage`, the right over the store's tills. */
@ApiTags('printing')
@Controller('printing/stations')
export class PrintStationsController {
  constructor(
    private readonly stations: PrintStationsService,
    private readonly labels: PriceLabelsService,
  ) {}

  @Get()
  @RequirePermission('pos.manage')
  @ApiOkResponse({ type: [PrintStationDto] })
  async list(): Promise<PrintStationDto[]> {
    await this.stations.probe();
    return (await this.stations.list()).map(stationDto);
  }

  /** A BRIDGE station's key comes back this once and is never stored in the replay. */
  @Post()
  @RequirePermission('pos.manage')
  @Idempotent({ storeWithout: ['key'] })
  @ApiCreatedResponse({ type: PrintStationCreatedDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PrintStationCreateRequestDto,
  ): Promise<PrintStationCreatedDto> {
    const { station, key } = await this.stations.create(ctx, {
      name: body.name,
      kind: body.kind === 'bridge' ? 'BRIDGE' : 'NETWORK',
      host: body.host ?? null,
      port: body.port ?? null,
      ...(body.widthDots ? { widthDots: body.widthDots } : {}),
      ...(body.warehouseIds ? { warehouseIds: body.warehouseIds } : {}),
    });
    return { station: stationDto(station), key };
  }

  @Put(':id')
  @RequirePermission('pos.manage')
  @ApiOkResponse({ type: PrintStationDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PrintStationUpdateRequestDto,
  ): Promise<PrintStationDto> {
    return stationDto(
      await this.stations.update(ctx, id, {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.host !== undefined ? { host: body.host } : {}),
        ...(body.port !== undefined ? { port: body.port } : {}),
        ...(body.widthDots !== undefined ? { widthDots: body.widthDots } : {}),
        ...(body.status !== undefined
          ? { status: body.status === 'active' ? 'ACTIVE' : 'DISABLED' }
          : {}),
        ...(body.warehouseIds !== undefined ? { warehouseIds: body.warehouseIds } : {}),
      }),
    );
  }

  /** A BRIDGE station's new key (the old one stops); shown this once. */
  @Post(':id/key')
  @HttpCode(200)
  @RequirePermission('pos.manage')
  @ApiOkResponse({ type: PrintStationCreatedDto })
  async newKey(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<PrintStationCreatedDto> {
    const { station, key } = await this.stations.newKey(ctx, id);
    return { station: stationDto(station), key };
  }

  /** «Туршиж хэвлэх»: one sample; poll GET /print-jobs/{id}. */
  @Post(':id/test')
  @RequirePermission('pos.manage')
  @Idempotent()
  @ApiCreatedResponse({ type: PrintJobDto })
  async test(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<PrintJobDto> {
    return jobDto(await this.labels.test(ctx, id));
  }
}

/**
 * The print bridge on a Windows PC (`tools/print-bridge`, ADR-0226 #4). Not a staff member: the
 * routes are `@Public()` for the global guard and take the station's key as
 * `Authorization: Bearer bps_<station>_<secret>` (PRINT_KEY_INVALID, 401, otherwise).
 */
@ApiTags('printing')
@Public()
@Controller('print-bridge')
export class PrintBridgeController {
  constructor(
    private readonly stations: PrintStationsService,
    private readonly jobs: PrintJobsService,
    private readonly labels: PriceLabelsService,
  ) {}

  /** The station's next job, waiting up to about 25 s for one; `job: null` when none came. */
  @Get('next')
  @ApiHeader({ name: 'Authorization', description: 'Bearer bps_<station>_<secret>' })
  @ApiHeader({
    name: 'X-Printer-Name',
    required: false,
    description: 'The Windows printer the bridge writes to (shown in the office)',
  })
  @ApiHeader({
    name: 'X-Printer-State',
    required: false,
    description: 'How the bridge finds that printer: OK, OFFLINE, NO_PAPER, ERROR or MISSING',
  })
  @ApiOkResponse({ type: PrintBridgeNextDto })
  async next(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-printer-name') printerName: string | undefined,
    @Headers('x-printer-state') printerState: string | undefined,
    @Req() request: Request,
  ): Promise<PrintBridgeNextDto> {
    const station = await this.stations.authenticate(bearer(authorization), {
      name: printerName ?? null,
      state: printerState ?? null,
    });
    const hangUp = new AbortController();
    request.once('close', () => hangUp.abort());
    const job = await this.jobs.next(station, hangUp.signal);
    return {
      job: job ? { id: job.id, labels: job.labels, data: job.payload.toString('base64') } : null,
    };
  }

  /** One sample on the bridge's own printer: the installer shows that paper comes out (ADR-0410). */
  @Post('test')
  @ApiHeader({ name: 'Authorization', description: 'Bearer bps_<station>_<secret>' })
  @ApiCreatedResponse({ type: PrintJobDto })
  async test(@Headers('authorization') authorization: string | undefined): Promise<PrintJobDto> {
    const station = await this.stations.authenticate(bearer(authorization));
    return jobDto(await this.labels.test({ userId: station.createdBy }, station.id));
  }

  /** The bridge's report on a job it took. */
  @Post('jobs/:id/done')
  @HttpCode(200)
  @ApiHeader({ name: 'Authorization', description: 'Bearer bps_<station>_<secret>' })
  @ApiOkResponse({ type: PrintJobDto })
  async done(
    @Headers('authorization') authorization: string | undefined,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PrintBridgeDoneRequestDto,
  ): Promise<PrintJobDto> {
    const station = await this.stations.authenticate(bearer(authorization));
    return jobDto(await this.jobs.finish(station, id, { ok: body.ok, message: body.message }));
  }
}

function bearer(header: string | undefined): string {
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
}
