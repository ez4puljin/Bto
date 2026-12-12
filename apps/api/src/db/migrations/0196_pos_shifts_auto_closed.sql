-- ADR-0346: a shift closed by the till server at its day's end without a count. Additive.
ALTER TABLE "pos_shifts" ADD COLUMN "auto_closed" boolean DEFAULT false NOT NULL;
