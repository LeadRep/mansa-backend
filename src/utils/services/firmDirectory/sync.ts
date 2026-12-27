import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { QueryTypes, Transaction } from "sequelize";
import { database } from "../../../configs/database/database";
import { InvestmentFirmSync } from "../../../models/InvestmentFirm";
import { firmWebsite, nameKey, toLei, withNameTypes } from "./normalize";
import type { FirmRecord, FirmSource } from "./types";

/** A register that suddenly loses more than 30% of its firms is broken, not updated. */
const MIN_SHARE_KEPT = 0.7;
const CHUNK = 2000;
const LOCK = 726_001;

const text = (value: string | null | undefined): string | null => value?.replace(/\s+/g, " ").trim() || null;
const count = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isSafeInteger(Math.round(value)) && value >= 0 ? Math.round(value) : null;

export const prepare = (record: FirmRecord) => {
  const name = text(record.name);
  const sourceId = text(record.sourceId);
  if (!name || !sourceId) return null;
  const site = firmWebsite((record.website ?? "").split("\n"));
  const row = {
    source_id: sourceId, name, name_key: nameKey(name) || name.toLowerCase(), country: record.country,
    city: text(record.city), address: text(record.address), website: site?.website ?? null, domain: site?.domain ?? null,
    lei: toLei(record.lei), types: withNameTypes(name, record.types),
    // Some advisers type an amount in the wrong field. No firm has two million employees.
    employees: (count(record.employees) ?? Infinity) <= 2_000_000 ? count(record.employees) : null,
    aum_usd: count(record.aumUsd),
  };
  return { ...row, content_hash: crypto.createHash("sha256").update(JSON.stringify(row)).digest("hex") };
};

const FACTS = "name, name_key, country, city, address, website, domain, lei, types, employees, aum_usd";

/** Finds which firm each incoming row is about, and creates the firms not known yet. */
const matchFirms = async (source: FirmSource, run: (sql: string) => Promise<unknown>) => {
  await run(`UPDATE incoming i SET firm_id = s.firm_id FROM "InvestmentFirmSources" s
    WHERE s.source = $source AND s.source_id = i.source_id`);
  const byLei = `UPDATE incoming i SET firm_id = f.id
    FROM (SELECT DISTINCT ON (lei) lei, id FROM "InvestmentFirms" WHERE lei IS NOT NULL ORDER BY lei, "createdAt", id) f
    WHERE i.firm_id IS NULL AND f.lei = i.lei`;
  // A name must point to a single firm of the country, and two different LEIs are two firms.
  const byName = `UPDATE incoming i SET firm_id = f.id
    FROM (SELECT country, name_key, MIN(id::text)::uuid AS id, MIN(lei) AS lei FROM "InvestmentFirms"
          WHERE country IS NOT NULL GROUP BY country, name_key HAVING COUNT(*) = 1) f
    WHERE i.firm_id IS NULL AND f.country = i.country AND f.name_key = i.name_key
      AND (f.lei IS NULL OR i.lei IS NULL OR f.lei = i.lei)
      ${source.namesUnique ? "" : `
      AND NOT EXISTS (SELECT 1 FROM "InvestmentFirmSources" s WHERE s.firm_id = f.id AND s.source = $source)
      AND NOT EXISTS (SELECT 1 FROM incoming o WHERE o.country = i.country AND o.name_key = i.name_key AND o.source_id <> i.source_id)`}`;
  const create = (key: string, where: string) => run(`
    WITH fresh AS (
      SELECT DISTINCT ON (${key}) ${key} AS key, gen_random_uuid() AS id, name, name_key, country, lei
      FROM incoming WHERE firm_id IS NULL AND ${where} ORDER BY ${key}, source_id
    ), added AS (
      INSERT INTO "InvestmentFirms" (id, name, name_key, country, lei, types, regulated, status, "createdAt", "updatedAt")
      SELECT id, name, name_key, country, lei, '{}', false, 'active', NOW(), NOW() FROM fresh
    )
    UPDATE incoming i SET firm_id = fresh.id FROM fresh WHERE i.firm_id IS NULL AND ${where.replace(/\b(lei|country)\b/g, "i.$1")}
      AND fresh.key = ${key.replace(/\b(lei|country|name_key|source_id)\b/g, "i.$1")}`);

  await run(byLei);
  await run(byName);
  await create("lei", "lei IS NOT NULL");
  await run(byName);
  if (source.namesUnique) await create("country || '|' || name_key", "country IS NOT NULL");
  await create("source_id", "TRUE");
};

/** Computes each firm from what the registers say. Current entries come before ended ones, then the best register wins. */
const RECOMPUTE = `
  WITH ranked AS (
    SELECT s.*, (s.ended_at IS NOT NULL) AS over FROM "InvestmentFirmSources" s
    WHERE s.firm_id IN (SELECT firm_id FROM "InvestmentFirmSources" WHERE source = $source)
  ), best AS (
    SELECT firm_id,
      (ARRAY_AGG(name ORDER BY over, priority, source_id))[1] AS name,
      (ARRAY_AGG(name_key ORDER BY over, priority, source_id))[1] AS name_key,
      ${["country", "city", "address", "website", "domain", "lei", "employees", "aum_usd"]
        .map((column) => `(ARRAY_AGG(${column} ORDER BY over, priority, source_id) FILTER (WHERE ${column} IS NOT NULL))[1] AS ${column}`)
        .join(",\n      ")},
      COALESCE(BOOL_OR(regulated) FILTER (WHERE NOT over), FALSE) AS regulated,
      CASE WHEN BOOL_AND(over) THEN 'inactive' ELSE 'active' END AS status
    FROM ranked GROUP BY firm_id
  ), kinds AS (
    SELECT firm_id, ARRAY_AGG(DISTINCT type ORDER BY type) AS types
    FROM (SELECT firm_id, over, BOOL_AND(over) OVER (PARTITION BY firm_id) AS all_over, UNNEST(types) AS type FROM ranked) t
    WHERE all_over OR NOT over GROUP BY firm_id
  )
  UPDATE "InvestmentFirms" f SET
    name = b.name, name_key = b.name_key, country = b.country, city = b.city, address = b.address, website = b.website,
    domain = b.domain, lei = b.lei, employees = b.employees, aum_usd = b.aum_usd, regulated = b.regulated, status = b.status,
    types = COALESCE(k.types, '{}'), "updatedAt" = NOW()
  FROM best b LEFT JOIN kinds k USING (firm_id)
  WHERE f.id = b.firm_id AND (f.name, f.name_key, f.country, f.city, f.address, f.website, f.domain, f.lei, f.employees, f.aum_usd, f.regulated, f.status, f.types)
    IS DISTINCT FROM (b.name, b.name_key, b.country, b.city, b.address, b.website, b.domain, b.lei, b.employees, b.aum_usd, b.regulated, b.status::varchar, COALESCE(k.types, '{}'))`;

export type SyncCounts = { records: number; added: number; changed: number; ended: number };

/** Writes one complete list of a register. All or nothing. */
export const storeRecords = (source: FirmSource, records: FirmRecord[], { force = false } = {}): Promise<SyncCounts> =>
  database.transaction(async (transaction: Transaction) => {
    const select = async (sql: string, bind: Record<string, unknown> = {}): Promise<any> =>
      (await database.query(sql, { bind, transaction, type: QueryTypes.SELECT }))[0];
    const run = (sql: string, bind: Record<string, unknown> = sql.includes("$source") ? { source: source.key } : {}) =>
      database.query(sql, { bind, transaction });

    if (!(await select(`SELECT pg_try_advisory_xact_lock(${LOCK}) AS ok`)).ok) throw new Error("Another import is writing");

    const rows = new Map<string, NonNullable<ReturnType<typeof prepare>>>();
    for (const record of records) {
      const row = prepare(record);
      if (row) rows.set(row.source_id, row);
    }
    if (rows.size < source.minRecords && !force) {
      throw new Error(`Only ${rows.size} firms found, at least ${source.minRecords} expected. Nothing was changed`);
    }
    const open = Number((await select(
      `SELECT COUNT(*) AS n FROM "InvestmentFirmSources" WHERE source = $source AND ended_at IS NULL`, { source: source.key })).n);
    if (rows.size < open * MIN_SHARE_KEPT && !force) {
      throw new Error(`Only ${rows.size} of ${open} known firms are left in the register. Nothing was changed`);
    }

    await run(`CREATE TEMP TABLE incoming (
      source_id TEXT PRIMARY KEY, name TEXT, name_key TEXT, country TEXT, city TEXT, address TEXT, website TEXT, domain TEXT,
      lei TEXT, types TEXT[], employees INTEGER, aum_usd BIGINT, content_hash TEXT, firm_id UUID) ON COMMIT DROP`);
    const all = [...rows.values()];
    for (let start = 0; start < all.length; start += CHUNK) {
      await run(`INSERT INTO incoming SELECT * FROM jsonb_populate_recordset(NULL::incoming, $rows::jsonb)`,
        { rows: JSON.stringify(all.slice(start, start + CHUNK)) });
    }
    // Some regulators copied one firm's LEI to many others. Two names can be a new name and an old one, more cannot.
    await run(`UPDATE incoming SET lei = NULL WHERE lei IN
      (SELECT lei FROM incoming WHERE lei IS NOT NULL GROUP BY lei HAVING COUNT(DISTINCT name_key) > 2)`);
    await run("CREATE INDEX ON incoming (country, name_key)");
    await run("ANALYZE incoming");

    const { added, changed } = await select(`SELECT
        COUNT(*) FILTER (WHERE s.source_id IS NULL) AS added,
        COUNT(*) FILTER (WHERE s.content_hash <> i.content_hash OR s.ended_at IS NOT NULL) AS changed
      FROM incoming i LEFT JOIN "InvestmentFirmSources" s ON s.source = $source AND s.source_id = i.source_id`, { source: source.key });

    await matchFirms(source, run);
    await run(`INSERT INTO "InvestmentFirmSources" AS s
        (source, source_id, firm_id, ${FACTS}, regulated, priority, content_hash, first_seen_at, last_seen_at, "createdAt", "updatedAt")
      SELECT $source, source_id, firm_id, ${FACTS}, $regulated, $priority, content_hash, NOW(), NOW(), NOW(), NOW() FROM incoming
      ON CONFLICT (source, source_id) DO UPDATE SET
        ${FACTS.split(", ").map((column) => `${column} = EXCLUDED.${column}`).join(", ")},
        regulated = EXCLUDED.regulated, priority = EXCLUDED.priority, content_hash = EXCLUDED.content_hash,
        last_seen_at = NOW(), ended_at = NULL,
        "updatedAt" = CASE WHEN s.content_hash <> EXCLUDED.content_hash OR s.ended_at IS NOT NULL THEN NOW() ELSE s."updatedAt" END`,
      { source: source.key, regulated: source.regulated, priority: source.priority });
    const { n: ended } = await select(`WITH gone AS (
        UPDATE "InvestmentFirmSources" s SET ended_at = NOW(), "updatedAt" = NOW()
        WHERE source = $source AND ended_at IS NULL AND NOT EXISTS (SELECT 1 FROM incoming i WHERE i.source_id = s.source_id)
        RETURNING 1) SELECT COUNT(*) AS n FROM gone`, { source: source.key });
    // Without fresh statistics, Postgres plans the next query for an almost empty table and takes minutes.
    await run(`ANALYZE "InvestmentFirmSources"`);
    await run(`ANALYZE "InvestmentFirms"`);
    await run(RECOMPUTE);
    return { records: rows.size, added: Number(added), changed: Number(changed), ended: Number(ended) };
  });

/** Downloads one register and stores it. A failure leaves the previous data in place. */
export const syncSource = async (source: FirmSource, options: { file?: string; force?: boolean } = {}): Promise<SyncCounts> => {
  const sync = await InvestmentFirmSync.create({ source: source.key, status: "running", started_at: new Date() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "firm-directory-"));
  try {
    const counts = await storeRecords(source, await source.load({ dir, file: options.file }), { force: options.force });
    await sync.update({ ...counts, status: "done", finished_at: new Date() });
    return counts;
  } catch (error) {
    await sync.update({ status: "failed", error: String((error as Error)?.message ?? error).slice(0, 1000), finished_at: new Date() });
    throw error;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

export type FirmSchedule = "weekly" | "monthly";

/** The registers to read today: the monthly ones only on the first Sunday of the month. */
export const isDue = (source: FirmSource, date: Date): boolean =>
  source.schedule === "weekly" || (source.schedule === "monthly" && date.getDate() <= 7);
