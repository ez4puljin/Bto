# ADR-0387: a stage hidden from a position, except the pipeline's own keepers

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-23 |
| Decider | Owner (2026-12-23: «Борлуулалтын самбаруудын Захиалга болон Нярав хяналт шат аль агуулахын нярав харагддаггүй болго. гэрээтийн нярав бол гэрээтийн борлуулалтын самбарын бүх шатыг харах боломжтой байна.»); the mechanism is Claude's |
| Amends | ADR-0056 #1, ADR-0057 #2 (a manager sees every stage) |

## Context

A stage's VIEW lists who sees it, and a holder of `sales.boards.manage` sees everything. The keepers' position holds that right (the owner chose to keep it), so VIEW could not close a stage to them, and naming every other position in VIEW would hide the stage from each position made later.

## Decision

1. A stage gets a fourth right, HIDE («Огт харахгүй»): the roles named do not see the stage, its orders (board, list, order page, picking work, print) nor move a card into it, `sales.boards.manage` or a MANAGE role included. Everyone else is as before.
2. Someone with several roles is closed out only when all of them are named.
3. A pipeline may name a warehouse (`keeper_warehouse_id`, «Бүх шатыг харах агуулахын нярав»). Whoever's write scope names that warehouse sees all its stages. A person without any scope is not its keeper.
4. A save that carries no HIDE or no `keeperWarehouseId` keeps what was there.

## Consequences

**Positive.** Set per stage on «Самбарын тохиргоо»; keepers keep their other rights.

**Negative.** An order sent back to a hidden stage leaves the keepers' picking work until it is moved on. A keeper with `sales.boards.manage` can still open the settings and take the tick off.

## Related

ADR-0056, ADR-0057, ADR-0126, docs/modules/sales.md.
