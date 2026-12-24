-- ADR-0396: «Ээлжийн хуваарьтай», who stands on the shift roster. Only adds; nobody is on it until
-- HR switches the card on, so no shift already typed changes. Hand-added: this comment.
ALTER TABLE "hr_employees" ADD COLUMN "on_roster" boolean DEFAULT false NOT NULL;
