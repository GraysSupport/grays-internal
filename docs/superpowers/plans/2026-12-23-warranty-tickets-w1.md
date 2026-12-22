# Warranty tickets W1 Implementation Plan

**Goal:** Office staff can create, find, assign, work and resolve warranty tickets linked to an order, with full history.
**Spec:** `docs/superpowers/specs/2026-12-23-warranty-tickets-design.md` (W1 only: no files, fix steps, costs or email).
**Architecture:** three new tables, one API path (`/api/warranty?resource=…`), pure rules in their own file, three screens.
**Built inline by the author of the spec**, so tasks name interfaces rather than repeating the code.

## Global constraints
- Migration `0030_warranty_tickets.sql` + `_down`, additive, Neon dev only. Before it: menu hidden, API answers `ready: false`.
- Workshop logins (technician, workshop, WK): 403 on every resource, no menu item. No prices anywhere.
- One path segment. Roles from the signed login only. Every change writes history in the same transaction.
- Brand Red `#B50B1D` primary buttons, Australian English, contrast smoke, phone width.

## Tasks (each: failing test → code → green)
1. **Rules** `lib/warranty/rules.js` (pure): `addBusinessDays(date, n)`, `dueFor(priority, from)`, `missingToResolve(ticket)`,
   `planUpdate(ticket, changes, { today })` → `{ set, events }` or throws `TicketRefused(status, message, missing?)`, `cleanNew(body)`.
2. **Database** `0030_warranty_tickets.sql` / `_down`, `lib/migrationVersions.js`.
3. **Server** `lib/warranty/tickets.js` (SQL) and `lib/warranty/index.js` (`handleWarranty(req, res, { getClient })`), routed in `api/[...path].js`.
   GET `counts | list | ticket | find-order | order | for-workorder | people`; POST `ticket | note`; PATCH `ticket` with `version`.
4. **Journey** `lib/customerJourney.js`: tickets in the customer timeline.
5. **Screens** `src/pages/warranty/{index,new,[id]}.js`, `src/utils/warranty.js`, `src/components/WarrantyForWorkorder.js`; menu, dashboard cards, routes.
6. **Prove** on Neon dev in rolled-back transactions, browser check, code review, PR.
