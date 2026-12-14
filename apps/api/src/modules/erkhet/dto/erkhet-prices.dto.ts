import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { roundHalfUp } from '@tugeel/shared/money';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, Min } from 'class-validator';
import { queryIds } from '../../../common/pagination/page';
import type { ErkhetLastReceiptPrice } from '../services/erkhet-last-receipt-prices.service';

export class ErkhetLastReceiptPricesQueryDto {
  @ApiProperty({ type: [Number], maxItems: 50, description: 'Repeated: productIds=1&productIds=2' })
  @Transform(queryIds)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Min(1, { each: true })
  productIds: number[];
}

/** Erkhet's last 2026 receipt price of a product (ADR-0353): a reference, cost data. */
@ApiSchema({ name: 'ErkhetLastReceiptPrice' })
export class ErkhetLastReceiptPriceDto {
  @ApiProperty() productId: number;
  @ApiProperty({ description: 'The product’s code in Erkhet' }) erkhetCode: string;
  @ApiProperty({ description: 'Erkhet’s document number' }) docNumber: string;
  @ApiProperty({ type: String, format: 'date', description: 'The Erkhet receipt’s date' })
  date: string;
  @ApiProperty({ type: String, nullable: true }) partnerName: string | null;
  @ApiProperty({ type: String, nullable: true }) locationName: string | null;
  @ApiProperty({ description: 'Per base unit, two decimals' }) basePrice: string;
}

export function toErkhetLastReceiptPriceDto(
  price: ErkhetLastReceiptPrice,
): ErkhetLastReceiptPriceDto {
  return { ...price, basePrice: roundHalfUp(price.basePrice, 2).toFixed(2) };
}
