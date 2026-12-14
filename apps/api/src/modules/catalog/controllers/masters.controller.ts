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
} from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, Authenticated, CurrentUser, RequirePermission } from '../../identity';
import {
  CategoryDto,
  CategoryImageDto,
  CategoryListDto,
  CreateCategoryDto,
  CreateFreightClassDto,
  CreateUomDto,
  FreightClassDto,
  FreightClassListDto,
  UomDto,
  UomListDto,
  UpdateCategoryDto,
  UpdateFreightClassDto,
  UpdateUomDto,
} from '../dto/masters.dto';
import { CategoriesService } from '../services/categories.service';
import { FreightClassesService } from '../services/freight-classes.service';
import { UomsService } from '../services/uoms.service';
import { toCategoryDto, toFreightClassDto, toUomDto } from './mappers';

const MANAGE = 'catalog.products.manage';
/** The customer app's home (ADR-0092 #9): banners, shown segments and category pictures. */
const HOME = 'customer.home.manage';

@ApiTags('catalog')
@Controller('uoms')
export class UomsController {
  constructor(private readonly uoms: UomsService) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: UomListDto })
  async list(): Promise<UomListDto> {
    return { data: (await this.uoms.list()).map(toUomDto), nextCursor: null };
  }

  @Post()
  @RequirePermission(MANAGE)
  @ApiCreatedResponse({ type: UomDto })
  async create(@CurrentUser() ctx: AuthContext, @Body() body: CreateUomDto): Promise<UomDto> {
    return toUomDto(await this.uoms.create(ctx, body));
  }

  @Patch(':id')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: UomDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateUomDto,
  ): Promise<UomDto> {
    return toUomDto(await this.uoms.update(ctx, id, body));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(MANAGE)
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.uoms.remove(ctx, id);
  }
}

@ApiTags('catalog')
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: CategoryListDto })
  async list(): Promise<CategoryListDto> {
    return { data: (await this.categories.list()).map(toCategoryDto), nextCursor: null };
  }

  @Post()
  @RequirePermission(MANAGE)
  @ApiCreatedResponse({ type: CategoryDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: CreateCategoryDto,
  ): Promise<CategoryDto> {
    const row = await this.categories.create(ctx, body);
    return toCategoryDto({ ...row, productCount: 0, childCount: 0, imageUrl: null });
  }

  /** A top category's picture in «Bto300» (ADR-0092 #6), replacing an earlier one. */
  @Put(':id/image')
  @RequirePermission(HOME)
  @ApiOkResponse({ type: CategoryDto })
  async setImage(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: CategoryImageDto,
  ): Promise<CategoryDto> {
    await this.categories.setImage(ctx, id, body.imageFileId);
    return this.view(id);
  }

  @Delete(':id/image')
  @HttpCode(204)
  @RequirePermission(HOME)
  @ApiNoContentResponse()
  async removeImage(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.categories.removeImage(ctx, id);
  }

  @Patch(':id')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: CategoryDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateCategoryDto,
  ): Promise<CategoryDto> {
    await this.categories.update(ctx, id, body);
    return this.view(id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(MANAGE)
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.categories.remove(ctx, id);
  }

  private async view(id: number): Promise<CategoryDto> {
    const view = (await this.categories.list()).find((row) => row.id === id);
    if (!view) throw new Error(`category ${id} vanished`);
    return toCategoryDto(view);
  }
}

/** Freight classes of products and their cost per tonne (ADR-0355). */
@ApiTags('catalog')
@Controller('freight-classes')
export class FreightClassesController {
  constructor(private readonly classes: FreightClassesService) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: FreightClassListDto })
  async list(): Promise<FreightClassListDto> {
    const [rows, withoutClass] = await Promise.all([
      this.classes.list(),
      this.classes.countWithout(),
    ]);
    return { data: rows.map(toFreightClassDto), nextCursor: null, withoutClass };
  }

  @Post()
  @RequirePermission(MANAGE)
  @ApiCreatedResponse({ type: FreightClassDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: CreateFreightClassDto,
  ): Promise<FreightClassDto> {
    return toFreightClassDto({ ...(await this.classes.create(ctx, body)), productCount: 0 });
  }

  @Patch(':id')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: FreightClassDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateFreightClassDto,
  ): Promise<FreightClassDto> {
    await this.classes.update(ctx, id, body);
    const view = (await this.classes.list()).find((row) => row.id === id);
    if (!view) throw new Error(`freight class ${id} vanished`);
    return toFreightClassDto(view);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(MANAGE)
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.classes.remove(ctx, id);
  }
}
