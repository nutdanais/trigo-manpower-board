/* Acceptance run for "Bulk edit" on the Manpower List, the Host List and the Missions tab. The dialog asks first:
     Change existing: download the list, edit it, upload it, review, apply; rows that match nothing are never added.
     Add new: download a blank template, fill it in, upload it, review (ready / needs a fix / waiting for a host /
              already in the app), fix and upload again, then add; missions without an Etraq number get TMP numbers.
   The database holds exactly what the review promised.
     NODE_PATH=$(npm root -g) node tests/e2e/bulk-edit.e2e.js
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const h = require("./harness");
const ExcelJS = require("../../vendor/exceljs.min.js");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bulk-"));
/* a small table -> a real .xlsx file, the only thing the app accepts */
async function writeXlsx(file, sheet, rows2d) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  rows2d.forEach((r, i) => r.forEach((v, j) => { if (v !== "") ws.getCell(i + 1, j + 1).value = v; }));
  fs.writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));
}

(async () => {
  const env = await h.launch();
  try {
    const T = h.iso(new Date());
    const SRC = h.isWeekend(T) ? h.prevWorking(T) : T;
    const db = new h.FakeDb();
    h.seedBase(db, { src: SRC });
    Object.assign(db.t("hosts").find((x) => x.name === "Host Alpha"), { location: "Rayong", map_url: "https://maps.example/a", area_id: "area-1", note: "gate 3" });
    const a = await env.openAs(db, h.USERS.a);
    const p = a.page;
    await p.evaluate((d) => { state.date = d; return refreshAndRender(); }, SRC);
    const open = async (btn, mode) => {
      await p.click(btn);
      await p.waitForSelector("#modal-bulk:not(.hidden) #bulk-choose:not(.hidden)");
      await p.click(`.bulk-choice[data-mode=${mode}]`);
      await p.waitForSelector("#bulk-work:not(.hidden)");
    };
    const openEmp = async (mode = "change") => {
      await p.evaluate(() => { D().activeBoardId = EMPLIST_ID; return refreshAndRender(); });
      await open("#btn-emplist-bulk", mode);
    };
    const closeDlg = () => p.evaluate(() => closeModal());
    // the filter chips are the counts; a chip with nothing in it is not shown
    const chip = (k) => p.evaluate((key) => { const c = document.querySelector(`#bulk-preview .bulk-filter-${key} b`); return c ? Number(c.textContent) : 0; }, k);
    const rowsOf = (k) => p.locator(`#bulk-preview tr[data-kind=${k}]`).allInnerTexts();
    const verdict = () => p.locator("#bulk-preview .bulk-verdict").innerText();
    const upload = async (file) => {
      const before = await p.evaluate(() => bulk.uploads);
      await p.setInputFiles("#bulk-file", file);
      await p.waitForFunction((n) => bulk.uploads > n && !document.querySelector("#bulk-preview").classList.contains("hidden"), before);
    };
    const saveWb = async (wb, name) => { const f = path.join(TMP, name); fs.writeFileSync(f, Buffer.from(await wb.xlsx.writeBuffer())); return f; };
    const headOf = (ws, hr = 1) => ws.getRow(hr).values.slice(1).map((x) => String(x || ""));

    // ---- the dialog asks first ----
    await p.evaluate(() => { D().activeBoardId = EMPLIST_ID; return refreshAndRender(); });
    await p.click("#btn-emplist-bulk");
    await p.waitForSelector("#modal-bulk:not(.hidden)");
    assert.equal(await p.locator("#bulk-choose").isVisible(), true);
    assert.equal(await p.locator("#bulk-work").isVisible(), false);
    assert.equal(await p.locator("#btn-bulk-apply").isVisible(), false, "no Apply button before the job is chosen");
    assert.match(await p.locator("#bulk-choose").innerText(), /Add new people[\s\S]*Change people already in the app[\s\S]*10 people/);
    await p.click(".bulk-choice[data-mode=change]");
    assert.equal(await p.locator("#bulk-mode-tag").innerText(), "Change existing");
    await p.click("#btn-bulk-back");
    assert.equal(await p.locator("#bulk-choose").isVisible(), true);
    assert.equal(await p.locator(".bulk-choice.is-last").getAttribute("data-mode"), "change", "the last choice is marked");
    await closeDlg();
    console.log("ok - Bulk edit asks Add new or Change existing first, and Do something else goes back");

    // ---- employees, Change existing: Excel round trip ----
    await openEmp();
    assert.equal(await p.locator("#bulk-backup-row").isVisible(), true);
    assert.equal(await p.locator("#bulk-place").isVisible(), false);
    const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#btn-bulk-dl-xlsx")]);
    assert.match(dl.suggestedFilename(), /^manpower_edit_\d{4}-\d{2}-\d{2}\.xlsx$/);
    const xlsxPath = path.join(TMP, "emp.xlsx");
    await dl.saveAs(xlsxPath);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(fs.readFileSync(xlsxPath));
    const ws = wb.getWorksheet("Employees");
    assert.deepEqual(wb.worksheets.map((s) => s.name), ["Employees", "Lists", "Read me"]);
    assert.equal(ws.getCell("A1").value, "ID");
    assert.equal(ws.getCell("D1").value, "TRIGO ID");
    const rowOf = (name) => { for (let r = 2; r <= ws.rowCount; r++) if (ws.getCell(r, 2).value === name) return r; throw new Error("no row for " + name); };
    console.log("ok - the list downloads with an ID column, a Lists sheet and a Read me");

    // an untouched file changes nothing
    await upload(xlsxPath);
    assert.equal(await chip("update"), 0);
    assert.equal(await chip("same"), 10);
    assert.match(await verdict(), /Nothing to change/);
    assert.equal(await p.isDisabled("#btn-bulk-apply"), true);
    console.log("ok - an unedited list shows nothing to change and Apply stays off");

    // edit: rename, phone, move B to Board Two, deactivate C
    const rA = rowOf("Person A"), rB = rowOf("Person B"), rC = rowOf("Person C");
    ws.getCell(rA, 2).value = "Person A Renamed";
    ws.getCell(rA, 8).value = "081-000-0000";
    ws.getCell(rB, 12).value = "Board Two";
    ws.getCell(rC, 13).value = "Inactive";
    await upload(await saveWb(wb, "emp-edited.xlsx"));
    assert.equal(await chip("update"), 3);
    assert.equal(await chip("error"), 0);
    assert.match(await verdict(), /3 people will change/);
    const preview = await p.textContent("#bulk-preview");
    assert.match(preview, /Thai name:\s*Person A\s*→\s*Person A Renamed/);
    assert.match(preview, /Board:\s*Board One\s*→\s*Board Two/);
    assert.match(preview, /assignment on .* is cleared/);
    assert.match(preview, /1 will be set Inactive/);
    assert.match(await p.locator("#bulk-preview .bulk-file-line").innerText(), /emp-edited\.xlsx[\s\S]*10 rows/);
    assert.equal(await p.textContent("#btn-bulk-apply"), "Apply 3 changes");
    // backup is on by default: applying downloads it first
    const [backup] = await Promise.all([p.waitForEvent("download"), p.click("#btn-bulk-apply")]);
    assert.match(backup.suggestedFilename(), /^manpower_backup_before_import_.*\.xlsx$/);
    await p.waitForSelector("#modal-bulk", { state: "hidden" });
    const emps = db.t("employees");
    assert.equal(emps.find((e) => e.id === "e1").name_th, "Person A Renamed");
    assert.equal(emps.find((e) => e.id === "e1").phone, "081-000-0000");
    assert.equal(emps.find((e) => e.id === "e2").board_id, "b2");
    assert.equal(emps.find((e) => e.id === "e3").active, false);
    assert.equal(emps.find((e) => e.id === "e4").name_th, "Person D", "untouched people stay untouched");
    console.log("ok - Excel edits are reviewed, backed up and applied");

    // ---- fill in TRIGO IDs next to the names, by name; a bad file is fixed and uploaded again ----
    await openEmp();
    const [dl2] = await Promise.all([p.waitForEvent("download"), p.click("#btn-bulk-dl-xlsx")]);
    const p2 = path.join(TMP, "emp2.xlsx");
    await dl2.saveAs(p2);
    const wb3 = new ExcelJS.Workbook();
    await wb3.xlsx.load(fs.readFileSync(p2));
    const ws3 = wb3.getWorksheet("Employees");
    const rowOf3 = (name) => { for (let r = 2; r <= ws3.rowCount; r++) if (ws3.getCell(r, 2).value === name) return r; throw new Error("no row for " + name); };
    ws3.getCell(rowOf3("Person D"), 4).value = "t 505";
    ws3.getCell(rowOf3("Person E"), 4).value = "T505";
    const ids = await saveWb(wb3, "emp-ids.xlsx");
    await upload(ids);
    assert.equal(await chip("update"), 0, "the same TRIGO ID on two people is refused for both");
    assert.equal(await chip("error"), 2);
    assert.match((await rowsOf("error")).join("\n"), /TRIGO ID T505 would belong to more than one person/);
    assert.match(await verdict(), /Nothing will change yet\. 2 rows need a fix\./);
    // the file with the problems marked: a Problem column on the rows to fix
    const [marked] = await Promise.all([p.waitForEvent("download"), p.click("#btn-bulk-marked")]);
    assert.equal(marked.suggestedFilename(), "emp-ids_to_fix.xlsx");
    const mPath = path.join(TMP, "emp-ids_to_fix.xlsx");
    await marked.saveAs(mPath);
    const wbm = new ExcelJS.Workbook();
    await wbm.xlsx.load(fs.readFileSync(mPath));
    const wsm = wbm.getWorksheet("Employees");
    const probCol = headOf(wsm).indexOf("Problem") + 1;
    assert.ok(probCol > 0, "a Problem column is added");
    for (let r = 2; r <= wsm.rowCount; r++) if (wsm.getCell(r, 2).value === "Person E") assert.match(String(wsm.getCell(r, probCol).value), /T505/);
    // fix it in that same file and upload it again: the review says what was fixed
    for (let r = 2; r <= wsm.rowCount; r++) if (wsm.getCell(r, 2).value === "Person E") wsm.getCell(r, 4).value = "T506";
    await upload(await saveWb(wbm, "emp-ids_to_fix.xlsx"));
    assert.match(await p.locator("#bulk-preview .bulk-compare").innerText(), /Since the last upload: 2 fixed, 0 left to fix/);
    await p.waitForFunction(() => /TRIGO ID:\s*\(empty\)\s*→\s*T506/.test(document.querySelector("#bulk-preview").textContent));
    assert.equal(await chip("update"), 2);
    assert.deepEqual(await p.evaluate(() => bulk.plan.ignored), [], "the Problem column is not read back as data");
    await p.uncheck("#bulk-backup");
    await p.click("#btn-bulk-apply");
    await p.waitForSelector("#modal-bulk", { state: "hidden" });
    assert.deepEqual([db.t("employees").find((e) => e.id === "e4").trigo_id, db.t("employees").find((e) => e.id === "e5").trigo_id], ["T505", "T506"]);
    console.log("ok - TRIGO IDs are kept unique; the file with problems marked is fixed and uploaded again");

    // ---- employees, Change existing: a row that matches nobody is never added ----
    await openEmp();
    const chgPath = path.join(TMP, "emp-change.xlsx");
    await writeXlsx(chgPath, "Employees", [
      ["Name", "Contract type", "Board", "Service area", "Position"],
      ["Nobody Known", "On-call", "Board Two", "AREA1", "Technician"],
      ["Person E", "Permanent", "Board One", "AREA1", "Senior Inspector"],
    ]);
    await upload(chgPath);
    assert.equal(await chip("update"), 1);
    assert.equal(await chip("notfound"), 1);
    assert.match((await rowsOf("notfound")).join("\n"), /Nobody Known[\s\S]*Add new people/);
    await p.uncheck("#bulk-backup");
    await p.click("#btn-bulk-apply");
    await p.waitForSelector("#modal-bulk", { state: "hidden" });
    assert.equal(db.t("employees").some((e) => e.name_th === "Nobody Known"), false);
    assert.equal(db.t("employees").find((e) => e.id === "e5").position, "senior_inspector");
    console.log("ok - Change existing changes the people it finds and adds nobody");

    // ---- employees, Add new: the blank template, a bad row, someone already in the app ----
    await openEmp("add");
    assert.equal(await p.locator("#bulk-mode-tag").innerText(), "Add new");
    assert.equal(await p.locator("#bulk-backup-row").isVisible(), false, "nothing is overwritten, so no backup");
    const [dlb] = await Promise.all([p.waitForEvent("download"), p.click("#btn-bulk-dl-xlsx")]);
    assert.match(dlb.suggestedFilename(), /^new_people_template_\d{4}-\d{2}-\d{2}\.xlsx$/);
    const blankPath = path.join(TMP, "blank-people.xlsx");
    await dlb.saveAs(blankPath);
    const wbb = new ExcelJS.Workbook();
    await wbb.xlsx.load(fs.readFileSync(blankPath));
    const wsb = wbb.getWorksheet("Employees");
    const hb = headOf(wsb);
    assert.equal(hb.includes("ID"), false, "a blank template has no ID column");
    assert.equal(hb.includes("Status"), false);
    assert.ok(hb.includes("Thai name *") && hb.includes("Contract type *") && hb.includes("Board *"), "required columns are starred: " + hb.join("|"));
    assert.equal(wsb.getCell(2, 1).value, null, "no rows: it is blank");
    assert.ok(wbb.getWorksheet("Read me"));
    const fill = [["Brand New Person", "On-call", "Board Two", "Technician"], ["Bad Row", "Sometimes", "Board One", ""], ["Person E", "Permanent", "Board One", ""]];
    const cb = (l) => hb.indexOf(l) + 1;
    fill.forEach(([n, c, b, pos], i) => { wsb.getCell(2 + i, cb("Thai name *")).value = n; wsb.getCell(2 + i, cb("Contract type *")).value = c; wsb.getCell(2 + i, cb("Board *")).value = b; if (pos) wsb.getCell(2 + i, cb("Position")).value = pos; });
    await upload(await saveWb(wbb, "people-filled.xlsx"));
    assert.equal(await chip("create"), 1);
    assert.equal(await chip("error"), 1);
    assert.equal(await chip("exists"), 1);
    assert.match((await rowsOf("error")).join("\n"), /Bad Row[\s\S]*Contract type "Sometimes" must be Permanent or On-call/);
    assert.match((await rowsOf("exists")).join("\n"), /Person E[\s\S]*Already in the app/);
    assert.match(await verdict(), /1 person is ready to add\. 1 row needs a fix\./);
    // problems are listed first
    assert.equal(await p.locator("#bulk-preview tbody tr").first().getAttribute("data-kind"), "error");
    // a chip filters the rows
    await p.click("#bulk-preview .bulk-filter-create");
    assert.deepEqual(await p.locator("#bulk-preview tbody tr").evaluateAll((t) => t.map((x) => x.dataset.kind)), ["create"]);
    assert.equal(await p.textContent("#btn-bulk-apply"), "Add 1 person");
    await p.click("#btn-bulk-apply");
    await p.waitForSelector("#modal-bulk", { state: "hidden" });
    const created = db.t("employees").find((e) => e.name_th === "Brand New Person");
    assert.deepEqual([created.contract, created.board_id, created.position, created.added_on], ["oncall", "b2", "technician", T]);
    assert.equal(db.t("employees").filter((e) => e.name_th === "Person E").length, 1, "someone already in the app is not added twice");
    assert.equal(db.t("employees").some((e) => e.name_th === "Bad Row"), false);
    console.log("ok - Add new: a blank template, the bad row held back, someone already in the app left alone");

    // ---- hosts, Change existing ----
    await p.evaluate(() => { D().activeBoardId = HOSTLIST_ID; return refreshAndRender(); });
    await p.waitForFunction(() => allHostRows().length >= 2);
    await open("#btn-hostlist-bulk", "change");
    const hostPath = path.join(TMP, "hosts-edit.xlsx");
    await writeXlsx(hostPath, "Hosts", [
      ["Host name", "Status", "Location", "Google Maps link", "Service area", "Note"],
      ["Host Alpha", "Archived", "Rayong", "https://maps.example/a", "AREA1", "gate 3"],
      ["host beta", "Active", "Chonburi", "https://maps.example/b", "AREA1", ""],
      ["Hoost Gamma", "Active", "Bangkok", "javascript:alert(1)", "", ""],
      ["Totally New", "Active", "Phuket", "", "", "hello"],
    ]);
    await upload(hostPath);
    assert.equal(await chip("update"), 2);
    assert.equal(await chip("notfound"), 1);
    assert.equal(await chip("error"), 1);
    assert.match((await rowsOf("error")).join("\n"), /Google Maps link: link must start with http/);
    assert.match(await p.textContent("#bulk-preview"), /matched "Host Beta" \(capital letters differ\)/);
    await p.uncheck("#bulk-backup");
    await p.click("#btn-bulk-apply");
    await p.waitForSelector("#modal-bulk", { state: "hidden" });
    const hosts = db.t("hosts");
    assert.equal(hosts.find((x) => x.name === "Host Alpha").archived, true);
    assert.equal(hosts.find((x) => x.name === "Host Alpha").note, "gate 3", "unchanged columns keep their value");
    assert.deepEqual([hosts.find((x) => x.name === "Host Beta").location, hosts.find((x) => x.name === "Host Beta").map_url], ["Chonburi", "https://maps.example/b"]);
    assert.equal(hosts.some((x) => x.name === "Totally New"), false, "Change existing never adds a host");
    console.log("ok - hosts: matched by name, unsafe links refused, a new name is Not found");

    // ---- hosts, Add new ----
    await open("#btn-hostlist-bulk", "add");
    const [dlh] = await Promise.all([p.waitForEvent("download"), p.click("#btn-bulk-dl-xlsx")]);
    assert.match(dlh.suggestedFilename(), /^new_hosts_template_/);
    await upload(hostPath);
    assert.equal(await chip("create"), 1);
    assert.equal(await chip("exists"), 2);
    assert.equal(await p.textContent("#btn-bulk-apply"), "Add 1 host");
    await p.click("#btn-bulk-apply");
    await p.waitForSelector("#modal-bulk", { state: "hidden" });
    assert.equal(db.t("hosts").find((x) => x.name === "Totally New").location, "Phuket");
    assert.equal(db.t("hosts").find((x) => x.name === "Host Beta").location, "Chonburi", "a host already in the list is left alone");
    console.log("ok - hosts: Add new adds only the new one");

    // ---- only .xlsx is accepted ----
    await openEmp();
    assert.match(await p.getAttribute("#bulk-file", "accept"), /^\.xlsx,/);
    const csvPath = path.join(TMP, "emp.csv");
    fs.writeFileSync(csvPath, "Name,Contract type\nPerson A Renamed,Permanent\n");
    await p.setInputFiles("#bulk-file", csvPath);
    await p.waitForFunction(() => /CSV files are not accepted/.test(document.querySelector("#toast-stack").textContent));
    assert.equal(await p.locator("#bulk-preview:not(.hidden)").count(), 0);
    assert.equal(await p.isDisabled("#btn-bulk-apply"), true);
    await closeDlg();
    console.log("ok - a CSV is refused: the upload accepts the Excel file only");

    // ---- a viewer never sees the buttons ----
    const v = await env.openAs(db, h.USERS.v);
    await v.page.evaluate(() => { D().activeBoardId = EMPLIST_ID; return refreshAndRender(); });
    assert.equal(await v.page.locator("#btn-emplist-bulk").isVisible(), false);
    console.log("ok - a read-only role is not offered Bulk edit");

    assert.deepEqual(a.errors, [], "no console errors");
    console.log("all bulk edit checks passed");
  } finally {
    await env.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
