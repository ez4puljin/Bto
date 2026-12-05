# ADR-0289: Each till has its own settings; the store's settings are the default it inherits

|           |                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                                          |
| Date      | 2026-12-05                                                                                        |
| Deciders  | Owner (2026-12-05: «Пос бүр дээр одоо байгаа посын тохиргоог тусад нь хийдэг байх ёстой»), Claude |
| Amends    | ADR-0063 #2 (the store's settings), ADR-0065 (the receipt's title, footer and e-Barimt codes), ADR-0111 (the till's payment types) |
| Relates   | ADR-0064 (the shift's hand-over), ADR-0124 (a till's cashiers and categories), ADR-0137 (a till's location), ADR-0141 (a till's receipt templates) |

## Context

The supermarket's settings were one row, `pos_settings`: the cash box a shift's cash is handed
into, the return window, whether a supervisor must approve, the receipt's title and closing line,
the store's e-Barimt district and default classification code, and how often the edge pulls its
snapshot. Every till offered every active payment type. The owner wants each till set on its own:
a till at the wholesale warehouse (ADR-0137) prints its own heading, hands its cash into its own
box, may sit in another district, and may not take every kind of payment.

## Decision

1. **The store row stays the default; a till overrides it field by field.** `pos_tills` gets
   seven nullable columns (migration `0158_pos_till_settings`): `handover_money_account_id`,
   `return_window_days`, `supervisor_required`, `receipt_title`, `receipt_footer`,
   `ebarimt_district_code`, `ebarimt_classification_code`. Null means «the store's value». The
   CHECKs are `pos_settings`' in `IS NULL OR …` form; the box has no foreign key (it is in
   `fin.money_accounts`) and the service checks it is an ACTIVE CASH money account.
   `snapshot_interval_sec` stays store-wide (it belongs to the edge, not a till).
2. **One resolver.** `effectiveTillSettings(store, till)` in `@tugeel/shared/pos` returns each
   field as `till ?? store`; the centre and the edge both use it.
3. **Payment types per till.** `pos_till_payment_types (till_id, payment_type_id)`: no rows means
   every active type. `PUT /pos/tills/:id/payment-types` refuses an unknown or INACTIVE type and a
   non-empty list without the active CASH type. When the payment types' list makes a new active
   CASH type, it is added to every till that has a list, so no till loses cash.
4. **The snapshot stays stable.** `snapshot.settings` keeps the store's values; each till in the
   snapshot carries only the keys it overrides (never the hand-over box, which is the centre's)
   and `paymentTypeIds` when it has a list. A store with no overrides keeps its snapshot hash.
5. **Whose till decides.** The edge's session, checkout, card attempts, receipts and e-Barimt use
   the values of the till at work; a return uses the till that takes it (its window, supervisor
   rule, receipt texts and district), and so does the centre's accept. The edge refuses a tender
   of a type the till does not offer; the centre does not (an edge may be behind), as with INACTIVE
   types. Passing the till to the supervisor check also applies that till's supervisor list
   (ADR-0124) to returns, voucher approvals and e-Barimt corrections.
6. **The hand-over box.** A shift's cash goes into the box the accountant chooses, else the till's
   own, else the store's; a closed box is a visible 422, never silently the store's. The shift
   tells the web its default box and the hand-over dialog preselects it.
7. **Screens.** «Посын тохиргоо» keeps the store card (relabelled as the default every till
   inherits), the payment types, the loyalty tiers and the edge servers; the tills become cards,
   each opening `/pos/settings/tills/:id`: its main facts, receipt templates, cashiers, the seven
   rules each with a «Дэлгүүрийн утга» switch, its payment types and a note that the printer is
   chosen in the till app.

## Consequences

- A till set to nothing behaves exactly as before; existing snapshots and tests keep their values.
- The e-Barimt district is read when a receipt is sent, not frozen when it is queued: a late
  retry after a till's district changed uses the new one. The classification code is frozen on
  the lines at the sale.
- A supervisor not on a till's supervisor list can no longer approve that till's returns,
  vouchers or e-Barimt corrections.

## Related

ADR-0063, ADR-0065, ADR-0111, ADR-0124, ADR-0137, docs/modules/pos.md §1, §4, §6.
