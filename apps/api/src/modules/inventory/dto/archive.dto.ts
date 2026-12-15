import { ApiProperty, ApiSchema } from '@nestjs/swagger';

/** One document in «Архив» (ADR-0362): it has left every ledger; this is what is kept of it. */
@ApiSchema({ name: 'ArchivedDocument' })
export class ArchivedDocumentDto {
  @ApiProperty() id: number;
  @ApiProperty({ description: "Which kind of document, e.g. 'GOODS_RECEIPT'" }) kind: string;
  @ApiProperty() docId: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) docDate: string | null;
  @ApiProperty({ type: String, nullable: true }) party: string | null;
  @ApiProperty({ type: String, nullable: true }) amount: string | null;
  @ApiProperty() reason: string;
  @ApiProperty() lines: number;
  @ApiProperty({ type: String, nullable: true }) archivedBy: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) archivedAt: string;
}
