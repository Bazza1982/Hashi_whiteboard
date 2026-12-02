// Moves the transitional FAQ topic into the native FAQ section.
//
// The section is a label on ordinary notes, so migration is a PATCH per member:
// the note keeps its id, author, comments and layout, and only gains
// announcement:true + announcement_kind:"faq". Cards that are not notes (work,
// topic, image) cannot become announcements, so they are reported and left
// untouched instead of being rewritten or deleted.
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

const board = await request("/api/board");
const members = board.edges
  .filter((e) => e.relation === "contains" && e.source === topicId)
  .map((e) => board.cards.find((c) => c.id === e.target))
  .filter(Boolean);

const notes = members.filter(
  (c) => c.kind === "note" && !c.archived_at && c.announcement !== true,
);
const already = members.filter(
  (c) => c.announcement === true && c.announcement_kind === "faq",
);
const blocked = members.filter(
  (c) => c.kind !== "note" && !c.archived_at && c.announcement !== true,
);

console.log(
  `topic ${topicId}: ${members.length} member(s), ${notes.length} to migrate, ` +
    `${already.length} already FAQ, ${blocked.length} not convertible`,
);
for (const c of blocked)
  console.log(
    `  skip ${c.id} kind=${c.kind} "${c.title}" — only notes can become FAQ; move its content by hand if it should be kept`,
  );

if (!apply) {
  for (const c of notes) console.log(`  would convert ${c.id} "${c.title}"`);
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
    console.log(`  converted ${c.id} "${c.title}"`);
  }
  const faqs = (await request("/api/faqs")).faqs;
  console.log(`done; FAQ section now holds ${faqs.length} entr(ies)`);
}
