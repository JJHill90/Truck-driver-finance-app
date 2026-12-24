const { HAULAGE_PR_NUMBER, formatVersionLabel } = require("./lib/version");
const { listPatchNotes, currentPatchNote } = require("./lib/suite-patch-notes");
const { renderPatchNotesPage, formatNoteDate } = require("./lib/suite-patch-notes-page");

describe("suite patch notes", () => {
  it("opens with the current shipped version and keeps newer releases first", () => {
    const notes = listPatchNotes();
    expect(notes.length).toBeGreaterThan(1);
    expect(currentPatchNote().prNumber).toBe(HAULAGE_PR_NUMBER);
    expect(currentPatchNote().version).toBe(formatVersionLabel(HAULAGE_PR_NUMBER));
    expect(currentPatchNote().version).toBe("Version 5.20");
    for (let i = 1; i < notes.length; i += 1) {
      expect(notes[i - 1].prNumber).toBeGreaterThan(notes[i].prNumber);
      expect(notes[i].items.length).toBeGreaterThan(0);
      expect(notes[i].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(notes[i].version).toBe(formatVersionLabel(notes[i].prNumber));
    }
  });

  it("renders the Updates page with point-form notes and the support contact", () => {
    const html = renderPatchNotesPage();
    expect(html).toMatch(/rel="canonical" href="https:\/\/gotaxationsuite\.com\/updates"/);
    expect(html).toMatch(/href="\/updates" aria-current="page"/);
    expect(html).toMatch(/<h2>Version 4\.19<\/h2>/);
    expect(html).toMatch(/individual tax return labels/);
    expect(html).toMatch(/<h2>Version 4\.18<\/h2>/);
    expect(html).toMatch(/green text under each field/);
    expect(html).toMatch(/<h2>Version 4\.17<\/h2>/);
    expect(html).toMatch(/Expected income on your profile/);
    expect(html).toMatch(/<h2>Version 4\.16<\/h2>/);
    expect(html).toMatch(/Add receipt puts the photo/);
    expect(html).toMatch(/<h2>Version 4\.15<\/h2>/);
    expect(html).toMatch(/live scan picture focuses/);
    expect(html).toMatch(/<h2>Version 4\.14<\/h2>/);
    expect(html).toMatch(/full preview/);
    expect(html).toMatch(/guessed focus distance/);
    expect(html).toMatch(/<h2>Version 4\.13<\/h2>/);
    expect(html).toMatch(/does not report focus/);
    expect(html).toMatch(/<h2>Version 4\.12<\/h2>/);
    expect(html).toMatch(/focuses on the page inside the amber frame/);
    expect(html).toMatch(/Tap the page if it looks soft/);
    expect(html).toMatch(/<h2>Version 4\.11<\/h2>/);
    expect(html).toMatch(/same day and amount/);
    expect(html).toMatch(/<h2>Version 4\.10<\/h2>/);
    expect(html).toMatch(/keeps the photo or PDF/);
    expect(html).toMatch(/<h2>Version 4\.09<\/h2>/);
    expect(html).toMatch(/still a prompt/);
    expect(html).toMatch(/<h2>Version 4\.08<\/h2>/);
    expect(html).toMatch(/saved on the server disk/);
    expect(html).toMatch(/<h2>Version 4\.07<\/h2>/);
    expect(html).toMatch(/Invoice and receipt photos stay on the server/);
    expect(html).toMatch(/<h2>Version 4\.06<\/h2>/);
    expect(html).toMatch(/<h2>Version 4\.02<\/h2>/);
    expect(html).toMatch(/<li>Add receipt, Edit and Delete/);
    expect(html).toMatch(/id="support-contact-form"/);
    expect(html).toMatch(/mailto:support@gotaxationhub\.com/);
    expect(html).toMatch(/id="support-send"/);
    expect(html).toMatch(/href="\/support"/);
    expect(html).toMatch(/welcome-suite/);
    expect(html).not.toMatch(/Driver Hub/i);
    expect(html).not.toMatch(/Taxation Hub/i);
    expect(html).not.toMatch(/Fuel Hub/i);
    expect(formatNoteDate("2026-11-03")).toBe("3 November 2026");
  });
});
