# Hand-over: Missions module, after phase 1

This is the brief for the Missions work still to do after phase 1 (merged in PR #106,
release 2026-11-09c). A session should be able to do each batch from this document and the
code alone, with no earlier conversation.

The work is cut into **three batches**. **One batch = one branch = one pull request.** Do them
in this order: **A → B → C**. Batch C has open questions for the admin team; do not start it
until they are answered (section 6).

| Batch | What | Size |
|---|---|---|
| A | Edit Mission asks "This day only / From this day on" (decision D2) | small |
| B | Phase 2: the job details (15 columns after the 8 Dec meeting, engineer input) | large |
| C | Phase 3: admin and invoicing (13 columns after the 8 Dec meeting), the monthly suffix, the workbook import and export | large |

---

## 0. The flow (read this first)

1. **One session per batch, starting from `main`.** Paste this prompt:

   > Read `design/handover-missions-phase-2-3.md` and build **Batch A** only.
   > Follow its rules and its "Done when" list, then open a draft PR.

2. **Review in the same session**: `/code-review medium`, fix what it finds, re-run the tests, push.
3. **You** open the Netlify deploy preview with `/?demo`, try it, and merge.

When a choice is genuinely open, the session uses the default written here and lists it under
"Choices made" in the PR description. It asks the user only when this brief says to.

---

## 0b. Meeting decisions, 8 December 2026 (read this before Batch B or C)

The admin team went through all 41 columns of the workbook on `design/mission-list-integration.html`.
**36 are kept and 5 are dropped** (a dropped column is left out of the app **and** out of the export).
Where the team kept a column, the suggestion in the guide stands unless a remark below changes it.

| Phase | Columns | Dropped | Kept |
|---|---|---|---|
| P1 (built) | 8: B C F Q AD R S T | none | 8 |
| P2 (Batch B) | 17 | **K** Defect category, **Y** Work Instruction Rev. | 15 |
| P3 (Batch C) | 16 | **W** MO/PO/QT type, **AN** PO status, **AO** PO number | 13 |

Remarks that change a field (they override the suggestion in sections 4 and 5):

| Col | Field | Decision |
|---|---|---|
| V | MO/PO/QT status | A **free-text** input (not the Received / Waiting dropdown), **once per mission** (answer 3 of 8 Dec); the Admin may edit it per suffix |
| X | Work Instruction status | Kept as a dropdown with **Uploaded**, **Waiting**, **N/A** (not "Received") |
| AK | Document sent to finance | **Tick boxes with a remark at the end** |
| AE | Rate for customer (rate/hour) | **Several rows, each with its unit** (answer 11) |
| AG | Rate/price | Renamed **"Rate/Piece"**; asked for **only when Invoicing type (AF) is "Piece price"**; several rows, each with its unit (answer 11) |

Kept against the original suggestion: D DATA ENTRY (was "Ask in meeting"), A Month, B, S, T and U
(were "Automatic"): they stay visible and exported, and nobody types them. D is kept as the
workbook's value, with no meaning attached (answer 1, section 6).

Consequences of the drops:

- Phase 2 has **no Defect category list** and **no Work Instruction revision**: no `defect` or
  `wi_rev` kind in `mission_lists`, no Settings list for them.
- Phase 3 has **no PO number and no PO status**, so no "Waiting PO" reminder, and no MO/PO/QT type
  (the tick boxes of AK carry which documents went to finance).
- The Export in the workbook's column order leaves these five columns out.

---

## 1. Where phase 1 left things

Read these first:

- `README.md` → **📋 Missions tab** (the user-facing behaviour, in full).
- `design/mission-list-integration.html` → the admins' Mission List workbook review, the 41-column
  guide marked P1 / P2 / P3, the team's remarks, and the Phase 1 section.
  Rendered: https://claude.ai/artifact/FgoWqnxdzAYHburRML9Pj2
- `design/mission-register-proposal.html` → the register idea and decisions D1–D5, Q1–Q5.
  Rendered: https://claude.ai/artifact/3kas2xib4WMjUG8rEuR9Uc

What exists:

| Piece | Where |
|---|---|
| `mission_register` (one row per board + number + shift; status open / closed; opened_on, last_on, closed_*, source 'board' / 'list'; the latest day's host, customer, times, engineer, PPE, remark) | `supabase/migration-2026-11-09-mission-register.sql`, also in `schema.sql` |
| Triggers on `missions`: `sync_mission_register` (after insert / update), `skip_closed_mission` (before insert), `forget_unused_mission` (after delete) | same file |
| `mission_number_history` (old_number → new_number, valid_from, entered_by, entered_at) | same file |
| RPCs `close_mission`, `reopen_mission`, `renumber_missions` (security definer, check `can()`) | same file |
| Role `siteadmin` (rank 35); areas `missions` (Engineer and up, Site Admin; view for Viewer) and `missionadmin` (Manager, Admin, Site Admin) | same file |
| The rules for a mission number (PREFIX.YY.NNNN, suffix refused, new-year check, alert from 8 January, the old number shown for 14 days) | `mission-number.js` |
| cloud side: `loadMissionRegister`, `registerFor`, `isClosedOn`, `closeMission`, `reopenMission`, `renumberMissions`, `addMissionsFromRegister`, `applyMissionImport`, `previousNumber`, `numberChain`, `recentOldNumber`; carry over skips closed missions in `_carrySource` | `cloud.js` |
| Missions tab (`MISSIONS_ID`, `renderMissionList`, `missionRows`, Close / Reopen / Add to board, New-year numbers, `checkMissionNumberUse`) | `app.js` |
| Bulk edit for missions (`MISSION_COLUMNS`, `planMissions`, `missionTable`) | `bulk-edit.js` |
| The fake backend (tests and `/?demo`): register triggers, RPCs, `_can` | `demo/fake-db.js` |
| Demo examples: Site Admin sample account (`?demo&role=siteadmin`), closed mission Chonburi 209, renumbered Ayutthaya AYTTH.YY.0302 | `demo/seed.js`, `demo/demo.js` |
| Tests | `tests/sql/mission-register.test.sh`, `tests/mission-number.test.js`, `tests/e2e/missions-tab.e2e.js`, `tests/e2e/demo-mode.e2e.js` |

Decisions already made (do not reopen them):

- **No Customer list** in the app: Etraq controls customer codes. The customer is the company name typed as today.
- **No monthly suffix and no monthly routine in phase 1.** The suffix (.AA, .AB…) stays in the admins' workbook.
- **Numbers are unique company-wide**, except one mission running on several boards (same number on two boards = the same mission). Day and Night of one mission share a number.
- **Number format** `PREFIX.YY.NNNN`, validated. Numbers come from Etraq (Finance / ERP / customer); the app never suggests one.
- **Etraq** is the name everyone knows; write "Etraq", never "ERP".
- **Engineers can also enter** Customer contact, Host contact and the Work Instruction status / Rev. (team remarks).
- Close is for Engineer and up; Reopen and new-year numbers for Site Admin, Manager and Admin.
- **The column decisions of 8 Dec** (section 0b): five columns dropped, five fields changed by remarks.

---

## 2. Rules for every batch

- Work with the existing stack: plain JS, no build step, no new libraries. `app.js` is large; keep new code in clearly named functions next to the Missions tab code.
- **A database change is a new migration** `supabase/migration-YYYY-MM-DD-<name>.sql`, safe to re-run, also copied into `schema.sql` (as phase 1 did, before "Seed data"). Until it has run, the app must work as before: probe the new table / column in `cloud._loadFeatures` and hide the feature.
- **Test it against Postgres**: a `tests/sql/<name>.test.sh` like `tests/sql/mission-register.test.sh` (start Postgres with `service postgresql start`; `PGHOST=/var/run/postgresql`).
- **Keep the demo working** (CLAUDE.md): imitate every new table, column, RPC and trigger in `demo/fake-db.js`, add examples to `demo/seed.js`, and run `node tests/e2e/demo-mode.e2e.js`. In the PR, link `<deploy-preview>/?demo` and say what the demo does not prove (real SQL and migration, row-level security, live sync, real data).
- **Thai for every new string** in `i18n-th.js`. A string with a number or a name in it is a pattern: it goes in the **second** object of `I18N.add({...}, {...})`.
- Permissions: one `can()` area per thing a role may or may not do; enforce it in the database (RLS or a security-definer RPC), not only in the UI.
- Run all tests before the PR: `node --test tests/*.test.js`, every `tests/e2e/*.e2e.js` (`NODE_PATH=$(npm root -g)`), and the `tests/sql` scripts you touched. Then `node bump-version.js`.
- Light-mode HTML for any design page; publish it as an Artifact and commit it under `design/` (CLAUDE.md).

---

## 3. Batch A: "This day only / From this day on" (decision D2)

Today the register follows the **latest** day's details (the `sync_mission_register` trigger). An
engineer covering for one day, edited on that day's card, quietly becomes the register's engineer
if that day is the latest one.

Build: when Edit Mission changes the host, customer, shift times, engineer, PPE or remark of a
mission that has later days already planned, or that is the latest day, Save asks:

- **This day only**: save the day; the register keeps its details (the trigger must not copy them).
- **From this day on**: save this day **and every later day already planned** for the same board + number + shift (confirmed and forecast), and the register.

Default (no question) when nothing that the register holds changed, or on a forecast date.

Suggested design: a column `missions.detail_scope` is not needed. Instead add an RPC
`update_mission_from(p_mission_id, p_fields jsonb, p_scope text)` that updates the days and sets
the register explicitly, and make the trigger skip the detail copy when a session flag
(`set_config('app.register_keep','on',true)`) is set. Mirror it in `demo/fake-db.js`.

**Done when**
- Both choices work on a confirmed day; locked later days are not changed (say which were skipped).
- Carry over after "This day only" brings the register's details, not the one-off.
- SQL test, unit or e2e test, demo, Thai, README (Missions tab section) updated.

---

## 4. Batch B: phase 2, the job details (15 columns after the 8 Dec decisions)

The columns (letters are the workbook's; full evidence per column is in the guide on
`design/mission-list-integration.html`):

| Col | Column | Entry | Owner | Notes |
|---|---|---|---|---|
| E | Customer code | typed, checked: 6 digits, `P` + 9 digits, or `TH` + 6 digits (TH added 10 Dec) | Admin | no Customer list (team decision) |
| J | Prescriber | typed, defaults to the customer | Engineer | |
| G | Part number | a list: one part per line, each with an optional note | Engineer | cells held several parts and notes |
| H | Part name | text beside each part | Engineer | |
| I | Problem / activity description | long text | Engineer | |
| K | ~~Defect category~~ | **dropped 8 Dec: do not build** | | |
| L | System | dropdown (Settings list) | Engineer | |
| M | Sub-system | dropdown that depends on System | Engineer | 70 System / Sub-system pairs |
| N | Mission type | dropdown, default "INSPECTION - corrective sorting & basic rework / containment" | Engineer | same value in 333 / 338 |
| P | Type of operation | dropdown: Sort, Rework, Sort & Rework, Other, and Reflash as its own value (answer of 10 Dec: follow the workbook's list) | Engineer | |
| O | Breakpoint | quantity + unit, or TBC | Engineer | 179 / 338 were TBC. **Once per mission** (answer 3 of 8 Dec); when the suffix comes, the Admin may edit it per suffix |
| Z | Agreed pace (pcs/hr) | number or N/A; allow one per part | Engineer | some cells held two paces |
| AA | Wished pace (pcs/hr) | same | Engineer | |
| AB | Customer contact | names + emails on the mission | Engineer or Admin | carried to the next year with the mission |
| AC | Host contact | names + emails on the Host list record | Engineer or Admin | shared by every mission at the host |
| X | Work Instruction status | dropdown: **Uploaded, Waiting, N/A** (8 Dec) | Engineer or Admin | default not stated: see section 6 |
| Y | ~~Work Instruction Rev.~~ | **dropped 8 Dec: do not build** | | |

Suggested design (defaults; list them under "Choices made"):

- **Storage**: columns on `mission_register` (one set per board + number + shift), except Host contact on `hosts`. The lookup lists in one table `mission_lists (kind, value, parent, sort, active)` (kind = system / subsystem / mission_type / operation; the Work Instruction status has three fixed values, so it needs no list), edited in **Settings → Mission lists** (Admin, Manager). Seed it from the workbook's own lists (the category sheets; their values are in the workbook, ask the user for the file again if needed: it is not in the repo).
- **Where they are edited**: a click on a row of the Missions tab opens a side panel (like Edit Employee) with the phase 1 fields read-only and the job details editable. Keep it out of the board's mission form, which stays short for planners.
- **Bulk edit**: add the columns to `MISSION_COLUMNS`, with dropdowns from the lists.
- **Permissions**: the `missions` area (edit) covers these fields.

**Done when**
- Every column can be entered in the side panel and in Bulk edit, with the lists from Settings.
- The Missions tab can show the main ones (customer code, part, type of operation) as optional columns.
- Migration + SQL test, fake-db + demo examples, Thai, README, e2e test.

---

## 5. Batch C: phase 3, admin and invoicing (the open points are answered; see section 6 for the two still open)

| Col | Column | Entry | Notes |
|---|---|---|---|
| D | DATA ENTRY (IN USED / UNUSED) | **keep the value as it is** (answer 1): a two-value dropdown with the workbook's labels, imported as is, no rule attached | the meaning stays unknown (the Rule sheet calls it "Customer Type") |
| V | MO/PO/QT status | **free text, once per mission** (answer 3); the Admin may edit it per suffix | |
| W | ~~MO/PO/QT type~~ | **dropped 8 Dec** | |
| AK | Document sent to finance | tick boxes (MO signed, PO, QT, Cost estimate) **and a remark at the end** (8 Dec) | the exact boxes: see section 6 |
| AN | ~~PO status~~ | **dropped 8 Dec** | |
| AO | ~~PO number~~ | **dropped 8 Dec** (so no "Waiting PO" reminder) | |
| AE | Rate for customer | **several rows, each with amount, currency (THB, USD, EUR, CNY, RMB) and its unit** (per hour, per piece, per day…) (answer 11) | **restricted** |
| AF | Invoicing type | Hourly, Piece price, Credit hours, Not to be invoiced | |
| AG | **Rate/Piece** (renamed 8 Dec) | several rows, each with amount, currency and unit; **asked only when Invoicing type = Piece price** | **restricted** |
| AH | Management fee / day | dropdown | |
| AI | Transportation and additional cost | text | |
| AJ | Rate profile in Etraq | dropdown | |
| AL | Risk analysis | default "Yes: 1 audit per shift per day" | same in 338 / 338 |
| AM | Remark | a notes log per mission; "URGENT INV CASE" / "INV process follow customer schedule" become an Invoice timing dropdown | |
| A, U + the suffix | Month, Continue / Close at month end, the monthly suffix | **the suffix comes in the next phase** (answer 2); confirmed as Phase 3 and **built as C2** | |

Design constraints:

- **Rates and contacts must not be readable by every role.** RLS hides rows, not columns, so put
  the commercial fields in their own table (`mission_commercial`, one row per register row) with a
  read policy on a new area `missioncommercial` (Admin, Manager, Site Admin).
- For the suffix: **every column is once per mission** (answer 3); suffix **periods** under a mission (suffix, start, end,
  created-in-Etraq tick) hold the values the Admin edited for that suffix, if any, a monthly routine screen (design: `design/mission-list-integration.html`,
  "Monthly suffix"), and the January run asking for the new-year numbers (reuse `renumber_missions`).
- **The one-off import** of the admins' workbook (group the rows into missions, rows → suffix
  periods, "last year" numbers → `mission_number_history`) with a preview before anything is saved,
  and an **Export in the workbook's column order** for the Etraq double-check.

**Done when**: built from the answers in section 6 (the suffix part waits for the confirmation there).

### Batch C is cut in three; C1 and C2 are built

On 10 Dec 2026 the user chose to build **C1 only: the admin and invoicing fields** (this PR). The other two parts follow in their own PRs.

| Part | What | Status |
|---|---|---|
| **C1** | The admin and invoicing columns: D, V, AK, AE, AF, AG, AH, AI, AJ, AL, AM (and the Invoice timing dropdown). Migration `supabase/migration-2026-12-10-mission-admin.sql`. | **Built** (PR 182) |
| **C2** | The monthly suffix: periods under a mission, the monthly routine screen, the January new-year run, columns A and U. Migration `supabase/migration-2026-12-11-mission-suffix.sql`. | **Built** (11 Dec 2026) |
| C3a | The Export in the workbook's column order | Built (`mission-workbook.js`, the Missions toolbar's Export button, which asks for the workbook layout or the editable list, 10 Dec) |
| C3b | The one-off workbook import with a preview | Built, with an Update mode added on 10 Dec (no duplicate-on-another-board option: a mission is one mission) (`mission-import.js`, the Import workbook button on the Missions toolbar, 10 Dec; run `supabase/migration-2026-12-13-mission-previous-number.sql` to save last year's numbers). Admin and Manager run it; new missions go on the Missions list only, on one board and shift picked in the preview, finished ones as Closed; an existing mission is only filled where empty; the 5 missions that skip a month keep their periods and are warned about. Tested on invented rows: not yet tried on the real workbook |

**What C1 chose, where the brief left room** (list these in the PR; change them here first if the team disagrees):

- **Three places for the fields, not one `mission_commercial` table.** The plain admin fields (D, V, AK, AF, AJ, AL and the Invoice timing) are columns on `mission_register`, like the job details, and are shown and edited with the new area **`missioncommercial`** ("Mission admin and rates": Admin, Manager and Site Admin edit; Engineer and Viewer none). The rates are in `mission_rates` (one row per register row: Rate for customer AE, Rate/Piece AG), and the AM notes log in `mission_notes`; both follow the same area, so the database does not send them to a role without it.
- **Management fee (AH) and transportation (AI) have a right of their own** (answered 10 Dec: "Engineer can see, add ability to roles setting, so can change later"). They are in `mission_fees` (one row per register row) under the new area **`missionfees`** ("Mission fee and transport"): Admin, Manager and Site Admin edit, **Engineer views**, Viewer none. Because it is its own row in Settings → Users & roles, the team can change it per role later. The Viewer's "none" is my default, since only the Engineer was named.
- **Rates keyed by register row** (`register_id`), so a new-year renumber and a merge move them with the mission. The app reads the rates of the most recently changed row of the number and writes them for every row.
- **Rate units** (answer to the open point 3): currency and unit are two boxes; currencies THB, USD, EUR, CNY, RMB; units per hour, per day, per piece, per month, fixed. Rate/Piece is asked for only when Invoicing type is Piece price (rows already saved are kept and still shown when reading).
- **Lists**: Invoice timing starts with URGENT INV CASE and INV process follow customer schedule. **Management fee and Rate profile start empty**: the category sheet's values are not known here, so the team types or pastes them in Settings → Mission lists (Management fee is offered as suggestions while typing; Rate profile is a dropdown, and a Bulk edit cell takes any text while its list is empty).
- **Bulk edit** has the admin columns, including the rates, only for a role that may change them, and the fee and transport columns only for a role with the Mission fee and transport edit right. Rates are lines such as `Inspector: 210 THB/hour`.
- **Not in C1**: the new columns on the Missions tab list, the suffix (C2) and the import and export (C3).


**What C2 chose, where the brief left room** (answers of 11 Dec 2026: scope "Core routine"; a new suffix "normally by month, but the admin can create one in the middle of the month"; "every open month"; the crew sees the yearly number; list these in the PR):

- **The suffix is the Admin team's, not the crew's.** The board, the worksheet and LINE keep the yearly number (BANGN.26.0007). The full number with the suffix (BANGN.26.0007.AC) is shown only on the Suffix tab, the Monthly suffix screen and the copy list for Etraq.
- **Periods in `mission_suffixes`**, keyed by mission **number** (a mission is one number across boards and shifts): suffix (AA to ZZ, AZ then BA), month, from and to (the open one has no end; one open period per number), **plan** (Continue or Close at month end, column U) and the **Created in Etraq** tick with who and when. Everybody signed in reads them; the area **`missionadmin`** ("Mission admin and rates"), the right that already enters the new-year numbers, starts and changes them (Admin, Manager, Site Admin; an Engineer or Viewer reads only).
- **Normally by month, and by hand when needed.** The **Monthly suffix** screen lists every open mission for the due month (from the 24th, the next month): Continue gives the next suffix; Close asks for the last working day and closes the mission on every board and shift (the same `close_mission`). It starts everything **in one go, all or nothing**, and a second run adds nothing. A mission that opens later in the month starts on its first day; one that opens in a later month is not due yet. **New suffix now** (the mission's Suffix tab) starts the next suffix on a chosen date, ends the one in force the day before, and keeps an optional reason (for example a new PO). A mission that already has a suffix in Etraq types its first one.
- **Every open month, no skipping** (the user's answer). The workbook has 5 missions that skip a month and then continue; **C3 must decide what the import does with those gaps** (the periods are kept as they are in the workbook, but the app expects one for each open month from then on).
- **Values stay once per mission.** The Admin changing a value (rate, breakpoint, MO/PO/QT status …) **for one suffix only** is not built ("core routine"); the table has no per-suffix values to fill in. Say so before the team relies on it.
- **Kept in step by the database**: closing a mission ends its suffix (the plan becomes Close); reopening reopens it; a new-year number ends the old suffix the day before and the new number starts again at AA; a corrected or merged number moves its periods, or drops the old one if the surviving number has its own.
- **On the Missions list**: optional **Suffix** and **Continue / Close at month end** columns (switch them on in the column menu).
- **Not in C2**: the one-off workbook import and the Export in the workbook's column order (C3).

**Required fields for a new mission** (asked on 10 Dec 2026, built on its own branch after C2): "set which columns are mandatory for the Engineer when opening a new mission, in the Settings menu." The team's answers: the list offers the form's own fields **and** the job details; it is checked for **new missions only**; and it has **a right of its own** in Users & roles.

- **Settings → Required fields** (migration `supabase/migration-2026-12-12-mission-required-fields.sql`): a tick per field, saved at once. Offered: PPE and Remark (the form's two optional fields) and the 13 Phase 2 job details (customer code, prescriber, customer contact, problem / activity, part number, part name, system, sub-system, mission type, type of operation, breakpoint, agreed pace, wished pace). Not offered: the admin and invoicing details, the fee and transport, and the Work Instruction status and host contact (the first always has a value, the second belongs to the host); an Engineer cannot see the money, so it cannot be asked of one.
- **The right `missionrequired`** ("Mission required fields"): Admin and Manager edit, everyone else views, changeable per role. Everybody signed in **reads** the list (the form needs it).
- **The New mission form** shows a box for each ticked job detail and refuses to save until it is filled in, saving the job details on the new mission. A ticked Sub-system brings its System along. A field whose list of choices is empty is not asked for. A copy of a mission, or a second shift of a number that already has the value, starts with it.
- **Enforced by the form, not by the database.** The job details are saved by a second call after the mission, and Bulk edit, the import and the missions already open must never be blocked. Say so if the team expects a hard rule.

---

## 6. The open points: answers of 8 Dec 2026

The user answered all 12 points on the meeting page. **Batch B can start now. Batch C can start apart
from the suffix and the points under "Still open" below.** Use the answers as written; list them
under "Choices made" in the PR.

| # | Open point | Answer | What it means for the build |
|---|---|---|---|
| 1 | D DATA ENTRY (IN USED / UNUSED): what does it mean? | "Just keep the value." | A plain field holding the workbook's value (two-value dropdown, imported as is). No rule, no meaning attached. |
| 2 | Does the monthly suffix come into the app? | "In next phase." | The suffix is not in Batch B. Assumed to be Batch C (Phase 3); see "Still open". |
| 3 | Which columns change per suffix? | "All columns change once per mission. Admin might edit them by each suffix if needed." | **Every column is once per mission**, including V and O (earlier "per suffix" is replaced). When the suffix exists, the Admin may edit the values per suffix. |
| 4 | Who may see rates and contacts? | The suggestion | Rates (AE, AF, AG, AH, AI, AJ): Admin, Manager, Site Admin. Contacts (AB, AC): every role that can edit missions. |
| 5 | Who keeps the lookup lists in Settings? | The suggestion | Admin and Manager (System, Sub-system, Mission type, Type of operation, Management fee, Rate profile in Etraq). |
| 6 | Import date, the side-by-side month, the 34 missions last copied before October | The suggestion | Import after Batch C is in the admins' hands; run January's suffixes and the year-end numbers in both places; retire the workbook in February. The 34 missions are checked at import time. |
| 7 | Export layout | The suggestion | Same column order, English headers, the five dropped columns left out, with a note on the file. |
| 8 | Name one admin owner | The suggestion ("You name one") | **Supattra J.** (named 10 Dec) tries the screens and signs off the import preview. |
| 9 | X Work Instruction status: default and old values | The suggestion | New missions start on **Waiting**; the import maps Received to **Uploaded**. |
| 10 | AK Document sent to finance: which tick boxes | The suggestion | Four boxes (MO signed, PO, QT, Cost estimate) and one remark after them. |
| 11 | AE and AG: how are the lines built? | "Multiple row input with its unit." | AE and AG both take several rows; each row has an amount, a currency and its unit (per hour, per piece, per day…). I read "its unit" as the unit of the rate; see "Still open". |
| 12 | Data in the dropped columns | The suggestion | K, Y, W, AN and AO are not imported; the workbook is kept read-only. |

**Still open** (neither blocks Batch B):

1. ~~**Which phase is "the next phase" for the suffix?**~~ **Answered 10 Dec: Phase 3 / Batch C** (built as C2, after C1).
2. ~~**The name of the admin owner** to try the screens and sign off the import preview (point 8).~~ **Answered 10 Dec: Supattra J.**
3. ~~**The list of units** for AE and AG rows.~~ **Answered 10 Dec: use the default** (currency and unit are two boxes; units per hour, per day, per piece, per month, fixed).

Taken as accepted, because the team kept the column with no remark: the suggestions for E, J, G, H,
I, L, M, N, P, Z, AA, AB, AC (section 4) and AF, AH, AI, AJ, AL, AM (section 5, including the
notes log and the Invoice timing dropdown on AM). If the user disagrees with any, it changes here first.

Note: the admins' workbook (`2026_BANGN_Mission_List_*.xlsx`) holds customer names, contacts and
rates. It is not in the repo and must not be committed; ask the user to upload it again when a batch
needs it, and keep anything derived from it out of design pages (counts only, as phase 1 did).
