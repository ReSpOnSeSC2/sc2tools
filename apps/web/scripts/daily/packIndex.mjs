import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function readIndex(path, parseIndex, parsePack) {
  let contents;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { version: 1, days: {}, practice: [] };
  }
  const index = parseIndex(JSON.parse(contents));
  if (!index) throw new Error("Existing Daily index is invalid.");
  for (const digest of new Set([...index.practice, ...Object.values(index.days)])) {
    const pack = join(dirname(path), "packs", digest, "pack.json");
    if (!parsePack(JSON.parse(await readFile(pack, "utf8")))) {
      throw new Error("Existing index contains an invalid Daily pack.");
    }
  }
  return index;
}

export async function publishIndex(path, index, previousDays, utcDay) {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, JSON.stringify(index, null, 2) + "\n", { flag: "wx" });
    // Evaluate the UTC cutoff at promotion. Building a pack can run across midnight.
    const today = utcDay(Date.now());
    for (const [day, digest] of Object.entries(previousDays)) {
      if (Number(day) <= today && index.days[day] !== digest) {
        throw new Error("A recorded UTC day that has started must keep its published pack.");
      }
    }
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
