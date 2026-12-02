// Moves the transitional FAQ topic into the native FAQ section.
//
// Members come in two shapes, and both are handled:
//
//  - A note is relabelled in place with a PATCH. It keeps its id, author,
//    comments and layout and only gains announcement:true +
//    announcement_kind:"faq".
//  - A work card cannot become an announcement, so its content is imported as
//    a new FAQ note that names the card it came from. The work card itself is
//    left exactly as it is: not rewritten, not archived, not deleted, and it
//    keeps its membership in the topic.
//
// Provenance, not the title, is what makes a re-run safe: an imported note
// carries the source card id in a stored `faq_source_id` field, so a second
// --apply sees it and skips instead of creating a copy. That field survives the
// two things an editable body cannot promise: the entry being archived (a body
// scan of the live library would miss it and import a second copy) and the body
// being edited (the human-readable marker line can be removed). The marker in
// the body stays as a readable trail and is still honoured for entries imported
// by an earlier version of this script, which are backfilled on the next run.
//
// Dry run is the default. Nothing is written unless --apply is given.
//
//   node scripts/migrate-faq-topic.mjs
//   node scripts/migrate-faq-topic.mjs --apply
//
// Environment: WHITEBOARD_URL, WHITEBOARD_API_KEY, WHITEBOARD_ACTOR.
import { randomUUID } from "node:crypto";
import { request } from "../agent/client.mjs";

const TOPIC_ID =
  "380cccda-e0bb-4488-9b75-407509b64704"; /* topic/whiteboard/faq-lessons-learned */
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const topicArg = args.find((a) => a.startsWith("--topic="));
const topicId = topicArg ? topicArg.slice("--topic=".length) : TOPIC_ID;
const TITLE_MAX = 240;
const BODY_MAX = 20000;

// The marker is the readable half of the provenance: it names the work card the
// content came from, right where a reader can see it. The authoritative half is
// the stored `faq_source_id` field the note is created with.
const provenanceFor = (id) => `来源：过渡专题工作卡 ${id}`;

const importedBody = (card) => {
  const tail = `\n\n---\n${provenanceFor(card.id)}；原工作卡保留在专题 ${topicId} 内，未作修改。`;
  const head = String(card.body || "").slice(0, BODY_MAX - tail.length);
  return `${head}${tail}`;
};

// Archived cards matter here: an imported entry the team archived must keep its
// provenance, otherwise a re-run reads an empty library and imports a second
// copy that later sits beside the restored original.
const board = await request("/api/board?archived=true");
const members = board.edges
  .filter((e) => e.relation === "contains" && e.source === topicId)
  .map((e) => board.cards.find((c) => c.id === e.target))
  .filter(Boolean);

const live = members.filter((c) => !c.archived_at);
const archived = members.filter((c) => c.archived_at);
const notes = live.filter((c) => c.kind === "note" && c.announcement !== true);
const alreadyFaq = live.filter(
  (c) =>
    c.kind === "note" &&
    c.announcement === true &&
    String(c.announcement_kind || "") === "faq",
);
const barNotes = live.filter(
  (c) =>
    c.kind === "note" &&
    c.announcement === true &&
    String(c.announcement_kind || "") !== "faq",
);

// An imported note is recognised by the source id it stores, so the work card
// can stay a work card and still be skipped on the next run — including when
// the imported entry is archived or its body no longer carries the marker.
// Entries imported before the field existed are found by their marker line and
// get the field on this run, so the same guarantees apply from then on.
const imported = new Map(); // work card id -> imported note (any state)
const legacy = new Map(); // work card id -> imported note without the field
for (const card of board.cards) {
  if (card.kind !== "note") continue;
  if (card.faq_source_id) imported.set(card.faq_source_id, card);
}
for (const card of board.cards) {
  if (card.kind !== "note" || card.faq_source_id) continue;
  for (const c of members) {
    if (c.kind === "note") continue;
    if (String(card.body || "").includes(provenanceFor(c.id))) {
      legacy.set(c.id, card);
      if (!imported.has(c.id)) imported.set(c.id, card);
    }
  }
}
const toImport = live.filter((c) => c.kind !== "note" && !imported.has(c.id));

console.log(
  `topic ${topicId}: ${members.length} member(s) — ` +
    `${notes.length} note(s) to relabel, ${toImport.length} card(s) to import, ` +
    `${alreadyFaq.length} note(s) already FAQ, ${imported.size} already imported, ` +
    `${barNotes.length} note(s) still in the bar, ${archived.length} archived`,
);
for (const [id, note] of imported) {
  const state = note.archived_at ? "archived" : "live";
  const how = legacy.has(id) ? ", provenance backfilled this run" : "";
  console.log(
    `  skip ${id} — already imported as note ${note.id} (${state}${how})`,
  );
}
for (const c of archived)
  console.log(`  skip ${c.id} kind=${c.kind} "${c.title}" — archived`);
for (const c of barNotes)
  console.log(
    `  skip ${c.id} "${c.title}" — already in the bar as an announcement; ` +
      `set announcement_kind:"faq" by hand if it belongs in the library`,
  );

if (!apply) {
  for (const [sourceId, note] of legacy)
    console.log(
      `  would backfill ${note.id} with source ${sourceId} ` +
        `(found by its body marker; the entry keeps its id and body)` +
        (note.archived_at ? " — archived, so it waits until restored" : ""),
    );
  for (const c of notes) console.log(`  would relabel ${c.id} "${c.title}"`);
  for (const c of toImport)
    console.log(
      `  would import ${c.id} kind=${c.kind} "${c.title}" as a FAQ note; ` +
        `the work card itself is left untouched`,
    );
  console.log("dry run; re-run with --apply to write");
} else {
  // Entries imported by an earlier version of this script carry only the body
  // marker. Record the source id on them so a later body edit cannot break the
  // mapping; the note keeps its id and its edited body.
  for (const [sourceId, note] of legacy) {
    // An archived card refuses edits (409 card_archived), and unarchiving
    // someone's archived entry just to write a field would undo their decision.
    // Its marker still identifies it, so leave it and say so; the field lands on
    // the next run after it is restored.
    if (note.archived_at) {
      console.log(
        `  kept ${note.id} on its body marker — archived, so the source field ` +
          `cannot be written until it is restored`,
      );
      continue;
    }
    const fresh = (await request(`/api/cards/${note.id}`)).card;
    await request(`/api/cards/${note.id}`, {
      method: "PATCH",
      operationId: randomUUID(),
      body: {
        expected_revision: fresh.revision,
        changes: { faq_source_id: sourceId },
      },
    });
    console.log(`  backfilled ${note.id} with source ${sourceId}`);
  }
  for (const c of notes) {
    const fresh = (await request(`/api/cards/${c.id}`)).card;
    await request(`/api/cards/${c.id}`, {
      method: "PATCH",
      operationId: randomUUID(),
      body: {
        expected_revision: fresh.revision,
        changes: { announcement: true, announcement_kind: "faq" },
      },
    });
    console.log(`  relabelled ${c.id} "${c.title}"`);
  }
  for (const c of toImport) {
    const created = await request("/api/cards", {
      method: "POST",
      operationId: randomUUID(),
      body: {
        kind: "note",
        title: String(c.title || "").slice(0, TITLE_MAX),
        project: c.project || "general",
        body: importedBody(c),
        announcement: true,
        announcement_kind: "faq",
        faq_source_id: c.id,
      },
    });
    console.log(
      `  imported ${c.id} as note ${created.card.id} "${created.card.title}"`,
    );
  }
  const after = (await request("/api/faqs")).faqs;
  console.log(`done; FAQ section now holds ${after.length} entr(ies)`);
}
