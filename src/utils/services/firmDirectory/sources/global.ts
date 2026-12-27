import fs from "fs";
import path from "path";
import { nameKey, toCountryCode } from "../normalize";
import { eachCsvRow, getJson } from "../files";
import { FIRM_TYPES, type FirmRecord, type FirmSource, type FirmType } from "../types";

const WIKIDATA_CLASSES: Record<string, FirmType> = {
  Q1752459: "asset_manager", Q2563546: "asset_manager", Q4230006: "asset_manager", Q105611: "hedge_fund",
  Q751314: "family_office", Q5418962: "private_equity", Q182103: "pension_fund", Q1061648: "sovereign_wealth_fund",
  Q285759: "insurance_broker",
};

/** Few firms, but in countries without an open register, and with many websites. */
const wikidata: FirmSource = {
  key: "world_wikidata", label: "Wikidata (world)", regulated: false, priority: 80, namesUnique: false,
  minRecords: 400, schedule: "weekly",
  load: async () => {
    const query = `SELECT ?i ?name ?class ?country ?site ?lei WHERE {
      VALUES ?class { ${Object.keys(WIKIDATA_CLASSES).map((id) => `wd:${id}`).join(" ")} }
      ?i wdt:P31 ?class.
      FILTER NOT EXISTS { ?i wdt:P576 ?ended }
      OPTIONAL { ?i rdfs:label ?en. FILTER(LANG(?en) = "en") }
      OPTIONAL { ?i rdfs:label ?mul. FILTER(LANG(?mul) = "mul") }
      BIND(COALESCE(?en, ?mul) AS ?name) FILTER(BOUND(?name))
      OPTIONAL { ?i wdt:P17/wdt:P297 ?country }
      OPTIONAL { ?i wdt:P856 ?site }
      OPTIONAL { ?i wdt:P1278 ?lei }
    } ORDER BY ?i ?country ?site ?lei`;
    const { results } = await getJson("https://query.wikidata.org/sparql", { query, format: "json" });
    const firms = new Map<string, FirmRecord>();
    const id = (uri: string) => uri.split("/").pop() as string;
    for (const row of results.bindings) {
      const sourceId = id(row.i.value);
      const type = WIKIDATA_CLASSES[id(row.class.value)];
      const firm = firms.get(sourceId);
      if (firm) {
        if (!firm.types.includes(type)) firm.types.push(type);
        continue;
      }
      firms.set(sourceId, {
        sourceId, name: row.name.value, country: row.country?.value ?? null, website: row.site?.value, lei: row.lei?.value, types: [type],
      });
    }
    return [...firms.values()];
  },
};

const NORDIC_MODELS: Record<string, FirmType> = {
  "Wealth Manager": "wealth_manager", "Asset Manager": "asset_manager", "Family Office": "family_office",
  "Robo Advisors": "robo_advisor", "Independent Financial Advisors": "financial_advisor", Insurance: "insurance_broker",
};

/** The list researched by hand for the Nordic countries. */
const nordic: FirmSource = {
  key: "nordic_research", label: "Own Nordic research", regulated: true, priority: 5, namesUnique: true,
  minRecords: 500, schedule: "manual",
  load: async ({ file }) => {
    const firms = new Map<string, FirmRecord>();
    const source = file ?? path.resolve(process.cwd(), "exports/scr/organizationsFile.csv");
    await eachCsvRow(fs.createReadStream(source), {}, (row) => {
      const name = row.collectorParent; // "Entity" only holds the legal form
      const country = toCountryCode(row.ae_homeMemberState);
      if (!name || !country) return;
      const type = NORDIC_MODELS[row["Primary Business Model"]];
      const sourceId = `${country}:${nameKey(name)}`.slice(0, 255);
      firms.set(sourceId, {
        sourceId, name, country, address: row.ae_headOfficeAddress, website: row.Website, lei: row.ae_lei, types: type ? [type] : [],
      });
    });
    return [...firms.values()];
  },
};

/**
 * Any list prepared by hand, for registers without open data.
 * Columns: name, country, and optionally id, city, address, website, lei, types ("a|b").
 */
export const csvSource = (key: string, regulated: boolean): FirmSource => ({
  key, label: `File ${key}`, regulated, priority: 30, namesUnique: false, minRecords: 1, schedule: "manual",
  load: async ({ file }) => {
    if (!file) throw new Error("--file is required");
    const firms = new Map<string, FirmRecord>();
    let line = 1;
    await eachCsvRow(fs.createReadStream(file), {}, (row) => {
      line += 1;
      const country = toCountryCode(row.country);
      if (!row.name || !country) throw new Error(`Row ${line} needs a name and a known country`);
      const types = (row.types ?? "").split("|").map((type) => type.trim()).filter(Boolean);
      const unknown = types.find((type) => !FIRM_TYPES.includes(type as FirmType));
      if (unknown) throw new Error(`Row ${line} has the unknown type "${unknown}"`);
      const sourceId = (row.id || `${country}:${nameKey(row.name)}`).slice(0, 255);
      if (firms.has(sourceId)) throw new Error(`Row ${line} repeats ${sourceId}`);
      firms.set(sourceId, {
        sourceId, name: row.name, country, city: row.city, address: row.address, website: row.website, lei: row.lei, types: types as FirmType[],
      });
    });
    return [...firms.values()];
  },
});

export default [nordic, wikidata];
