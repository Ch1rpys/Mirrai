/**
 * The names the records mention, read from the person cards.
 *
 * Two miners need the same list before they can tell a term apart from
 * somebody the records mention (D11, B3.7): the address-history miner
 * (a cat's name is not a way of calling the user) and the lexicon miner
 * (a name is the people table's job, not a private word). The person
 * cards are where the people table itself is folded from, and they keep
 * the pet the table may not list.
 */
import { getPersonaById, listDistillationCards } from "../db";
import { isPersonName } from "@shared/people";

/**
 * Every distinct name/alias the person cards and the stored table hold.
 *
 * Card claims are enough on their own (they are what `aggregatePeople`
 * folds); the stored table adds aliases the fold wrote and covers old
 * personas whose cards were pruned. Failures are not fatal: a miner
 * without the list mines slightly worse, it does not stop.
 */
export async function loadEntityNames(personaId: number, userId: number): Promise<string[]> {
  const names = new Set<string>();
  try {
    const cards = await listDistillationCards(personaId, userId, { kind: "person" });
    for (const card of cards ?? []) {
      const claim = typeof card.claim === "string" ? card.claim.trim() : "";
      /**
       * The same name filter the people fold applies. A card for 「宝宝」
       * or 「猫猫」 is not a person's name: 「宝宝」 is the nickname two
       * people call each other (the human kept it as a private word), and
       * a species word is not a name at all.
       */
      if (claim && isPersonName(claim)) names.add(claim);
    }
  } catch {
    // The stored table below is the fallback.
  }
  try {
    const persona = await getPersonaById(personaId, userId);
    const people = (persona?.personaData as { people?: unknown } | null | undefined)?.people;
    if (Array.isArray(people)) {
      for (const person of people) {
        if (!person || typeof person !== "object") continue;
        const record = person as Record<string, unknown>;
        const name = typeof record.name === "string" ? record.name.trim() : "";
        if (name) names.add(name);
        if (Array.isArray(record.aliases)) {
          for (const alias of record.aliases) {
            if (typeof alias === "string" && alias.trim()) names.add(alias.trim());
          }
        }
      }
    }
  } catch {
    // No stored table: the cards are what there is.
  }
  return [...names];
}
