// Exercises the core logic against the real Trello account.
// Run: TRELLO_API_KEY=.. TRELLO_TOKEN=.. node selftest.mjs
import { listBoards, listCustomFields, findCards, getCard } from "./trello.mjs";

const BOARD = process.env.TEST_BOARD || "Stellar Kiosk";

console.log("== list_boards (count) ==");
const boards = await listBoards();
console.log(boards.length, "boards");

console.log("\n== list_custom_fields ==");
console.log(JSON.stringify(await listCustomFields(BOARD), null, 2));

console.log("\n== find_cards: AI Ready = Claude kiosk ==");
const found = await findCards({ board: BOARD, fieldName: "AI Ready", value: "Claude kiosk" });
console.log(JSON.stringify(found, null, 2));

if (found.cards[0]) {
  console.log("\n== get_card (first match) ==");
  const card = await getCard(found.cards[0].url);
  console.log(JSON.stringify({ name: card.name, customFields: card.customFields, description: card.description }, null, 2));
}
console.log("\nOK");
