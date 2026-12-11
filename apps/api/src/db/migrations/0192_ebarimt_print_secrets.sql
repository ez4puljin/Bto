-- ADR-0340 (owner 2026-12-11 «Сугалааг санд хадгалах»): a wholesale receipt's lottery and QR data,
-- sealed (AES-256-GCM), for every later print. Adds only (ADR-0298).
ALTER TABLE "ebarimt_receipts" ADD COLUMN "print_secrets_sealed" text;
