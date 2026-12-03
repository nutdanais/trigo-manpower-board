// node --test tests/*.test.js
// Every dialog is announced as one (dialog review, fix 13): each .modal root in index.html carries
// role="dialog", aria-modal="true" and an aria-labelledby that points at its title, so a new dialog
// can't ship without them. focusModal() in app.js also sets them when a dialog opens; this keeps the
// markup itself right, and the name clean (a title span, not the whole <h3> with its "Close" button).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const roots = [...html.matchAll(/<div class="modal[ "][^>]*>/g)].map((m) => m[0]);
const attr = (tag, name) => (new RegExp(`${name}="([^"]*)"`).exec(tag) || [])[1];

test("there are dialogs to check", () => {
  assert.ok(roots.length > 30, `found ${roots.length}`);
});

for (const tag of roots) {
  const id = attr(tag, "id");
  test(`#${id} is announced as a dialog with its title`, () => {
    assert.equal(attr(tag, "role"), "dialog", "role");
    assert.equal(attr(tag, "aria-modal"), "true", "aria-modal");
    const label = attr(tag, "aria-labelledby");
    assert.ok(label, "aria-labelledby");
    const el = new RegExp(`<(\\w+)[^>]*\\bid="${label}"[^>]*>([\\s\\S]*?)</\\1>`).exec(html);
    assert.ok(el, `#${label} exists`);
    // an <h3> may name its dialog only when it holds no Close button (which would join the name)
    assert.ok(el[1] !== "h3" || !/<button/.test(el[2]), `#${label} is the title itself, not the <h3> with its Close button`);
  });
}

test("Confirm is described by its message", () => {
  const tag = roots.find((t) => attr(t, "id") === "modal-confirm");
  assert.equal(attr(tag, "aria-describedby"), "confirm-message");
  assert.match(html, /id="confirm-message"/);
});
