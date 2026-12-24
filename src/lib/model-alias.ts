export function uniqueModelAlias(model: string, existingNames: Iterable<string>): string {
  const base = model.trim().replace(/[^a-zA-Z0-9._:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 110) || "model";
  const used = new Set(existingNames);
  let name = base;
  let suffix = 2;
  while (used.has(name)) {
    const tail = `-${suffix}`;
    name = `${base.slice(0, 128 - tail.length)}${tail}`;
    suffix += 1;
  }
  return name;
}
