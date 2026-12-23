# Warranty tickets: design spec

**Date:** 23 Dec 2026 · **Status:** approved 23 Dec 2026 with changes (no due dates; email alerts built now); W1 + W4 and W2 built, W3 to come · **Backlog rows:** W1 to W4
**Branch:** `feat/ops-w1-warranty-tickets` (from `main`, separate from backorders PR #188)

## 1. Purpose

Give the office one place to register a warranty issue, attach everything about it, connect it to the
original order, assign it to someone and follow it through to a fix.

**It works if:**
- every warranty issue has a number, an importance and an owner;
- anyone in the office can open a ticket and see the whole story without asking around;
- nothing sits unnoticed: unassigned and urgent tickets are obvious;
- we can see what warranty costs us, by product.

The unused `service` table (0 rows, five basic columns) is not reused. It stays untouched; dropping it
later needs a separate yes from the owner.

## 2. Decisions

| # | Question | Decision | From |
|---|---|---|---|
| 1 | Who raises tickets | Staff only. No customer form or email inbox | Owner |
| 2 | Warranty coverage | Staff decide by hand | Owner |
| 3 | Types of fix | Site visit, workshop repair, parts sent, replacement / refund / credit | Owner |
| 4 | Technicians | Don't use tickets | Owner |
| 5 | Repair work | Tracked on the ticket only, no linked workorder | Owner |
| 6 | Customer contact | Logged in the ticket. The portal sends customers nothing | Owner |
| 7 | Alerts | In the portal, plus email to staff | Owner |
| 8 | Replacement / refund / credit | Superadmin approves | Owner |
| 9 | Importance | Urgent, High or Normal: a category only, with no dates or deadlines | Owner |
| 10 | Costs | Parts, freight and labour recorded on each fix step | Default, not yet confirmed (W3) |
| 11 | Email sender | Microsoft 365, one mailbox; the owner sets it up from `docs/WARRANTY_EMAIL_SETUP.md` | Owner |

**Accepted effects of decision 5:** the workshop does not see warranty jobs in its list, and parts used do
not come off stock. The ticket says so on workshop and parts steps, so staff know to tell the workshop and
adjust stock by hand.

## 3. Who can do what

| Action | Superadmin | Other office logins (admin, logistics, sales, staff) | Workshop logins (technician, workshop, WK) |
|---|---|---|---|
| See, create, edit, assign tickets; add notes, files and steps | Yes | Yes | No |
| Request a replacement, refund or credit | Yes | Yes | No |
| Approve or decline one | Yes | No | No |
| Delete a file | Yes | No | No |
| See the cost report | Yes | No | No |

Decided on the server from the signed login. Workshop logins get a 403 and no menu item. Tickets can be
assigned to any office login. Tickets, notes and history can never be deleted.

## 4. The ticket

**Number:** `WT-0001`, counting up, never reused.

### 4.1 Creating one
1. **Find the order.** Type an invoice number, workorder number or customer name. If several workorders match
   (38 invoices sit on more than one), the user picks. The ticket then fills in:
   - customer name, phone, email and address
   - sale date, delivery date and salesperson
   - every item: product, condition, quantity, serial number and lot numbers

   If the order was delivered in parts (8 workorders so far), every delivery date is listed, because the portal
   doesn't record which item went on which delivery. An order with no completed delivery shows "Not delivered yet".
2. **Tick the affected items** and how many of each. At least one item is required. Only about 1 in 6 sold items
   has a serial number recorded (264 of 1,520), so the serial can be typed on the ticket, now or later, from the
   customer's photo. That does not change the workorder.
3. **Order not in the portal** (records start May 2025): choose "Not in the system" and type the invoice
   number if known, the customer's name and contact, and the equipment.
4. **Describe it:** a short title (up to 120 characters) and a description with no practical limit.
5. **Set:** importance (Normal by default) and assignee (optional).
6. **Attach files** (from W2).

If an open ticket already covers the same item, a warning links to it. It does not block.

Contact and site details are copied onto the ticket and can be edited there without changing the customer
record. Selling prices and stock cost are never shown.

### 4.2 Status

`New` → `In progress` → `Waiting on customer` / `Waiting on parts` → `Resolved`

- An open ticket can move between In progress and the two Waiting statuses freely, but not back to New.
- Assigning a New ticket moves it to In progress.
- **Resolving needs:** a warranty decision, a short resolution note, and every fix step done, cancelled or
  declined. The screen lists whatever is missing.
- **Reopening** a Resolved ticket needs a reason and returns it to In progress.

### 4.3 Warranty decision

Not decided (default), **Covered**, **Not covered** or **Goodwill**. The last three need a reason. The sale and
delivery dates sit beside the choice. Changing it later is allowed and recorded.

### 4.4 Importance

Urgent, High or Normal. It sorts every list (Urgent first, then oldest) and has no dates attached.

### 4.5 History

One timeline, newest first: notes, calls and emails logged by staff (each marked Note, Call or Email), files,
steps, and every change of status, assignee, importance, decision and approval, with who and when.
Entries can't be edited or deleted; a correction is a new note.

## 5. Files (W2)

- **Types:** photos (jpg, jpeg, png, heic, heif, webp), videos (mp4, mov, m4v), documents (pdf, doc, docx, xls,
  xlsx, csv, txt). Everything else is refused.
- **Limit:** 300 MB each. Several can be added at once, on a new or existing ticket.
- **Storage:** SharePoint, through the existing dispatch-evidence upload. The browser uploads straight to
  SharePoint; the portal stores only the link details. Folder:
  `<existing evidence folder>/Warranty tickets/WT-0001 - <invoice>`. No new settings or permissions.
- **Creating with files:** the ticket is saved first, then files upload with progress. A failed file can be
  retried and never loses the ticket.
- Uploads carry on while the user moves around the portal; closing or reloading the tab warns.
- Photos and videos open in the existing viewer. Documents open in a new tab from a short-lived Microsoft link, so
  staff don't need a SharePoint login. Nothing uploaded is served from the portal's own address.
- A resolved ticket still takes files. Adding and deleting are both in the history.

## 6. Fix steps and approvals (W3)

A ticket can have any number of steps:

| Step | Records |
|---|---|
| Site visit | Planned date, technician, site address, visit notes |
| Workshop repair | Pickup date, technician, work done, return date |
| Parts sent | Parts, sent date, carrier, tracking number |
| Replacement | What is being sent, reason, workorder number if one is made |
| Refund / Credit | Amount, reason |

- Every step has a planned date, notes, a done tick with a date, and optional costs for parts, freight and
  labour (AUD, GST inclusive).
- **Replacement, refund and credit** start as *Requested*. A superadmin approves or declines, with a reason
  when declining. A step can't be marked done until approved. Changing the amount or the replacement after
  approval sends it back to Requested.
- A superadmin may approve their own request; the history shows both names.
- **The portal never pays or refunds anyone.** Staff do that in the usual system, then tick the step done.

**Cost report (superadmin):** tickets and cost by product, by month and by type of fix. Cost = parts + freight +
labour. Refund and credit amounts are shown in their own column, not added in.

## 7. Screens

- **Warranty** in the main menu, with the count of my open tickets, red when any is urgent.
- **Ticket list:** My tickets, Unassigned, Urgent, All open, Resolved. Search by ticket number, invoice,
  customer, product or serial number. Search covers resolved tickets too.
- **Ticket page:** details, decision and steps on the left, history with an "Add note" box on the right; one
  column on a phone.
- **Dashboard:** My tickets, Urgent and Unassigned cards. Superadmins also see Waiting for approval.
- **Workorder page:** a "Raise warranty ticket" button and any tickets for that order.
- **Customer journey:** tickets appear in the timeline.

Brand Red `#B50B1D` for main buttons, Inter, Australian English, and the portal's existing contrast and phone
layout rules.

## 8. Email alerts to staff (W4)

- **When:** a ticket is assigned to you, by someone else or by yourself. With W3, also a superadmin when an approval is requested.
- **Content:** ticket number, title, importance and a link. No customer contact details.
- **How:** Microsoft 365, from one mailbox. Exchange lets the portal's existing Microsoft app send as that
  mailbox only (an Exchange application role, not the Entra Mail.Send permission, which would allow every mailbox).
- **Safety:** off until switched on. The Preview never sends. A failed email never blocks saving; it is
  recorded and retried by the daily job, up to 5 times. A superadmin can see whether alerts are on and send a test.
- Everything else works fully without it.

**Needed from the owner to switch it on:** a mailbox, and the steps in `docs/WARRANTY_EMAIL_SETUP.md`.

## 9. Technical design

**Migration:** `0030_warranty_tickets.sql` with `_down`. 0022, 0028 and 0029 are taken by unmerged PRs. If another
migration merges first, take the next free number. Later stages add their own migrations. Additive, Neon dev
only until merge, and the code must work before it is applied (menu hidden, API answers "not ready").

| Table | Holds | Stage |
|---|---|---|
| `warranty_tickets` | Number, title, description, status, importance, decision and reason, links to workorder and customer, typed invoice number, copied contact details, assignee, resolution, created / updated / resolved by and at | W1 |
| `warranty_ticket_items` | Ticket, link to workorder item (optional), SKU, name, condition, quantity, serial number, lot numbers, copied when added | W1 |
| `warranty_ticket_events` | Append-only history: type, text, old and new value, user, time | W1 |
| `warranty_ticket_files` | Ticket, SharePoint ids, name, size, type, uploaded and deleted by and at | W2 |
| `warranty_ticket_folders` | Each ticket's SharePoint folder id, so a later invoice change never splits it | W2 |
| `warranty_ticket_steps` | Ticket, type, dates, technician, tracking, amount, costs, approval state, who and when | W3 |
| `warranty_ticket_emails` | Alerts waiting or sent: ticket, recipient, state, attempts | W4 |

- Status, priority, decision and step types are text columns with CHECK constraints.
- Item details are copied so a later change to the order never rewrites the ticket. Deleting is never
  cascaded from orders or customers.
- Every change writes its history entry in the same transaction.
- **Two people editing:** each save says what the fields it changes looked like when they were opened. It is refused
  only if someone else has changed one of those same fields; their version is then shown and what was typed is kept.
  Notes always save, because they only add.

**API:** one path, `/api/warranty?resource=…` (two-part paths don't work on this Vercel setup): `list`, `ticket`,
`find-order`, `counts`; later `upload-session`, `complete`, `file`, `step`, `approve`, `report`.

**Code:** `lib/warranty/` with one file per job (`tickets`, `rules`, `files`, `steps`, `emails`); screens in
`src/pages/warranty/`. The SharePoint upload helpers in `lib/dispatchEvidence.js` are shared, not copied, and
dispatch evidence keeps behaving as it does now.

**No effect on:** stock, the website, workorder status or deliveries.

## 10. Testing

- Rules tested on their own: allowed status moves, two people editing, what blocks resolving, and
  approval resets.
- Access tested for every action and every role, including workshop logins.
- Real queries run on the dev database inside a transaction that is rolled back.
- Component tests for create, list, ticket page and steps. File uploads tested against a mock SharePoint,
  then once on the Preview's test folder.
- Checked on a phone width as well as desktop.

## 11. Build order

| Stage | Delivers | Depends on |
|---|---|---|
| **W1 + W4** (one PR) | Tickets, order link, importance, assignment, decision, history, list, dashboard, workorder button, staff email alerts | — |
| **W2** | Photos, videos and documents | W1 |
| **W3** | Fix steps, approvals, costs, cost report | W1 |

Each stage is its own branch and PR with a Preview, and is useful by itself. In W1, a ticket is resolved with a
decision and a resolution note, because steps don't exist yet.

## 12. Not included

Customer form, email-to-ticket, emails or texts to customers, automatic warranty periods, linked repair
workorders, automatic stock changes, technician access, and customer satisfaction surveys. Any can be added
later without rebuilding this.
