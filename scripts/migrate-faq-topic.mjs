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
// carries the source card id in its body, so a second --apply sees it and skips
// instead of creating a copy.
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

// The marker lives in the imported note's body: it names the work card the
// content came from, and it is what a re-run looks for before importing again.
const provenanceFor = (id) => `来源：过渡专题工作卡 ${id}`;

const importedBody = (card) => {
  const tail = `\n\n---\n${provenanceFor(card.id)}；原工作卡保留在专题 ${topicId} 内，未作修改。`;
  const head = String(card.body || "").slice(0, BODY_MAX - tail.length);
  return `${head}${tail}`;
};

const board = await request("/api/board");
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

// An imported note is recognised by its provenance marker, so the work card can
// stay a work card and still be skipped on the next run.
const faqs = (await request("/api/faqs")).faqs;
const importedIds = new Set(
  live
    .filter((c) => c.kind !== "note")
    .filter((c) =>
      faqs.some((f) => String(f.body || "").includes(provenanceFor(c.id))),
    )
    .map((c) => c.id),
);
const toImport = live.filter(
  (c) => c.kind !== "note" && !importedIds.has(c.id),
);

console.log(
  `topic ${topicId}: ${members.length} member(s) — ` +
    `${notes.length} note(s) to relabel, ${toImport.length} card(s) to import, ` +
    `${alreadyFaq.length} note(s) already FAQ, ${importedIds.size} already imported, ` +
    `${barNotes.length} note(s) still in the bar, ${archived.length} archived`,
);
for (const c of archived)
  console.log(`  skip ${c.id} kind=${c.kind} "${c.title}" — archived`);
for (const c of barNotes)
  console.log(
    `  skip ${c.id} "${c.title}" — already in the bar as an announcement; ` +
      `set announcement_kind:"faq" by hand if it belongs in the library`,
  );

if (!apply) {
  for (const c of notes) console.log(`  would relabel ${c.id} "${c.title}"`);
  for (const c of toImport)
    console.log(
      `  would import ${c.id} kind=${c.kind} "${c.title}" as a FAQ note; ` +
        `the work card itself is left untouched`,
    );
  console.log("dry run; re-run with --apply to write");
} else {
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
      },
    });
    console.log(
      `  imported ${c.id} as note ${created.card.id} "${created.card.title}"`,
    );
  }
  const after = (await request("/api/faqs")).faqs;
  console.log(`done; FAQ section now holds ${after.length} entr(ies)`);
}
