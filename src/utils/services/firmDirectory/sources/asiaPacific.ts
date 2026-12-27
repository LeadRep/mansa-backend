import fs from "fs";
import { download, eachCsvRow, getText, readXlsx } from "../files";
import type { FirmRecord, FirmSource, FirmType } from "../types";

const JP_BUSINESSES: [RegExp, FirmType][] = [
  [/^investment\s*management/i, "asset_manager"],
  [/^investment\s*advisory/i, "financial_advisor"],
  [/^type i\s/i, "broker_dealer"],
  [/^type ii\s/i, "broker_dealer"],
];

const fsa: FirmSource = {
  key: "jp_fsa", label: "FSA financial instruments business operators (Japan)", regulated: true, priority: 10,
  namesUnique: true, minRecords: 1400, schedule: "weekly",
  load: async ({ dir }) => {
    const rows = await readXlsx(await download("https://www.fsa.go.jp/en/regulated/licensed/fibo.xlsx", dir, "fibo.xlsx"));
    const start = rows.findIndex((row) => row.includes("Registration numbers"));
    if (start < 0) throw new Error("fibo.xlsx has no header row");
    const header = rows[start];
    const at = (name: string) => {
      const index = header.indexOf(name);
      if (index < 0) throw new Error(`fibo.xlsx has no column "${name}"`);
      return index;
    };
    const [number, name, address] = [at("Registration numbers"), at("Name"), at("Address")];
    const businesses = header.flatMap((title, index) =>
      JP_BUSINESSES.filter(([pattern]) => pattern.test(title)).map(([, type]) => ({ index, type })));
    if (businesses.length !== JP_BUSINESSES.length) throw new Error("fibo.xlsx has other business columns than expected");
    return rows.slice(start + 1).filter((row) => row[number] && row[name]).map((row): FirmRecord => ({
      sourceId: row[number].replace(/\s+/g, " "), name: row[name].replace(/\s+/g, " "), country: "JP", address: row[address],
      types: [...new Set(businesses.filter(({ index }) => row[index]).map(({ type }) => type))],
    })).filter((firm) => firm.types.length);
  },
};

const ASIC = "https://data.gov.au/data/dataset/asic-afs-licensee";

/** data.gov.au refuses some automated requests. The TSV can then be downloaded by hand and passed as a file. */
const asic: FirmSource = {
  key: "au_asic", label: "ASIC licensees (Australia)", regulated: true, priority: 10, namesUnique: true,
  minRecords: 4000, schedule: "monthly",
  load: async ({ dir, file }) => {
    const find = async () => {
      const link = (await getText(ASIC)).match(/https?:\/\/[^"'\s]+\/afs_lic_\d+\.tsv/)?.[0];
      if (!link) throw new Error("data.gov.au no longer links to the licensee file");
      return download(link, dir, "asic.tsv");
    };
    const firms = new Map<string, FirmRecord>();
    await eachCsvRow(fs.createReadStream(file ?? (await find())), { delimiter: "\t" }, (row) => {
      if (!row.AFS_LIC_NUM || !row.AFS_LIC_NAME) return;
      firms.set(row.AFS_LIC_NUM, {
        sourceId: row.AFS_LIC_NUM, name: row.AFS_LIC_NAME, country: "AU", city: row.AFS_LIC_ADD_LOCAL, types: ["financial_advisor"],
      });
    });
    return [...firms.values()];
  },
};

export default [fsa, asic];
