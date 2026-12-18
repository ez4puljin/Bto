# ADR-0377: «Оргил» stops ordering every month while the accountant checks the settlements

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-18 |
| Decider | Owner (2026-12-18: «мөрөнгийн харилцагчдын апп ашиглахыг сар бүрийн 21 болгоход бүгд унтраалттай болно. Ороннутаг сарын бүрийн 1-нд унтраалттай болно … хэрэглэгч өөрийн бүртгэлээр ажилттай нэвтрэнэ гэхдээ ийм msg харна»); the rest are Claude's defaults |
| Amends | ADR-0079 #11 (the «Апп» card's switch), ADR-0101 (the settlement groups) |

## Context

The accountant checks every store's settlement once a month: «Мөрөн» (DAY_20) after the 20th, «Орон нутаг» (MONTH_END) after the month's last day. Until a store's account is checked it should not order from the customer app «Оргил». Closing the app (ADR-0079 #11) signs the store out everywhere, which the owner does not want here: the store signs in with its own account and is told why it cannot order and whom to call.

## Decision

1. A new state beside ACTIVE / DISABLED: the month's settlement hold, `customer_users.orders_held_at` (since when) and `orders_held_period` (the last hold applied, `DAY_20:2026-12`, `MONTH_END:2027-01`), migration `0230_customer_app_month_hold` (additive, two nullable columns).
2. The job `partners.monthHold` runs at 00:05 Ulaanbaatar time on the 1st and the 21st (`missed: 'once'`). On the 21st–25th it holds the active accounts of active DAY_20 customers for that month, on the 1st–5th those of MONTH_END customers (a run the worker missed at midnight still holds a few days late); any other day it holds nothing. An account already held for that period is never held again, so a store the office reopened stays open. A DISABLED account is not touched. One audit row `ORDERS_HELD` per account (system actor `customer-app-month-hold`).
3. A held store signs in, refreshes and reads as before; `/customer-app/me` answers `ordersHeld: true` and the app (APK and the web «Оргил») shows only the message «Нягтлан бүх харилцагчдын тооцоог нягталж байгаа …», the company's contacts with the accountant first (a tap calls), «Дахин шалгах» and «Гарах»; no tab, shop, cart or other screen. The app asks `/me` again every two minutes and when it comes back to the front. The server refuses an order of a held store with 409 `CUSTOMER_ORDERS_HELD`.
4. On the customer's «Апп» card the switch «Апп ашиглах» shows a held store off, labelled «Тооцоо нягтлах хаалт» with the time; turning it on (`POST …/app-account/enable`, right `partners.customer_app.manage`) lifts the hold at once (audit `ORDERS_RELEASED`). Turning a held store's switch off closes the app as before (sign-out everywhere); opening it again clears the hold too.

## Consequences

- Every Мөрөн store is held on the 21st and every countryside store on the 1st, whether or not it owes; the office reopens each one after checking.
- A store without an app account, or an inactive customer, is not affected.
- The rule lives in the job, not in a setting: changing the days is a code change.

## Related

ADR-0079, ADR-0101, ADR-0311, docs/modules/customer.md §5.
