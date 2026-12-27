import fs from "fs";
import { Readable } from "stream";
import { toCountryCode } from "../normalize";
import { download, eachCsvRow, getJson, getText, matchingLines, readXlsx, readZip } from "../files";
import type { FirmRecord, FirmSource, FirmType } from "../types";

const ESMA = "https://registers.esma.europa.eu/solr/esma_registers_upreg/select";
const PAGE = 5000;

const esmaRows = async (q: string, fl: string): Promise<any[]> => {
  const rows: any[] = [];
  for (;;) {
    const { response } = await getJson(ESMA, { q, fl, rows: PAGE, start: rows.length, sort: "id asc", wt: "json" });
    rows.push(...response.docs);
    if (rows.length >= response.numFound) return rows;
    if (!response.docs.length) throw new Error("ESMA returned fewer entries than announced");
  }
};

const ESMA_SERVICES: Record<string, FirmType> = {
  "Portfolio Management": "portfolio_manager",
  "Investment advice": "financial_advisor",
  "Research and financial analysis": "research_firm",
};

/** Investment firms, fund managers and UCITS management companies of the EU and EEA. Branches are left out. */
const esma: FirmSource = {
  key: "eu_esma", label: "ESMA registers (EU/EEA)", regulated: true, priority: 20, namesUnique: true,
  minRecords: 7000, schedule: "weekly",
  load: async () => {
    const entities = await esmaRows(
      'type_s:parent AND ae_entityTypeCode:(MIF OR AIF OR UCI) AND ae_status:Active AND ae_officeType:"Head office"',
      "id,ae_entityTypeCode,ae_lei,ae_entityName,ae_homeMemberState,ae_headOfficeAddress,ae_website"
    );
    const services = new Map<string, Set<FirmType>>();
    for (const row of await esmaRows("entity_type:aeActivity AND ac_status:Active", "ac_serviceName,_root_")) {
      const type = ESMA_SERVICES[row.ac_serviceName];
      if (type) services.set(row._root_, (services.get(row._root_) ?? new Set()).add(type));
    }
    return entities.map((row): FirmRecord => {
      const types = [...(services.get(row.id) ?? [])];
      if (row.ae_entityTypeCode !== "MIF") types.push("asset_manager");
      return {
        sourceId: row.id, name: row.ae_entityName, country: toCountryCode(row.ae_homeMemberState),
        address: row.ae_headOfficeAddress, website: row.ae_website, lei: row.ae_lei,
        types: types.length ? types : ["broker_dealer"],
      };
    });
  },
};

const amf: FirmSource = {
  key: "fr_amf", label: "AMF portfolio management companies (France)", regulated: true, priority: 10, namesUnique: true,
  minRecords: 450, schedule: "weekly",
  load: async ({ dir }) => {
    const file = await download("https://www.data.gouv.fr/api/1/datasets/r/2220f808-8908-4afc-98e3-cf74a25678e2", dir, "amf.csv");
    const firms = new Map<string, FirmRecord>();
    // The file has one line per authorised activity.
    await eachCsvRow(fs.createReadStream(file), { delimiter: ";", escape: "\\" }, (row) => {
      if (row.statut !== "Vivant") return;
      const firm = firms.get(row.no_amf) ?? {
        sourceId: row.no_amf, name: row.entite_nom, country: toCountryCode(row.pays_siege) ?? "FR",
        website: row.site_internet, lei: row.lei, types: ["asset_manager"],
      };
      const add = (type: FirmType) => { if (!firm.types.includes(type)) firm.types.push(type); };
      if (/Conseil en investissement/i.test(row.libelle_activite)) add("financial_advisor");
      if (/Gestion des mandats/i.test(row.libelle_activite)) add("portfolio_manager");
      firms.set(row.no_amf, firm);
    });
    return [...firms.values()];
  },
};

const FINMA = "https://www.finma.ch";
/** FINMA sends the lists in English or German, whatever the page's language. */
const FINMA_COLUMNS: Record<string, string> = {
  City: "Ort", "Portfolio Manager": "Vermögensverwalter", "Fund management company": "Fondsleitung",
  "Managers of collective assets": "Verwalter von Kollektivvermögen",
};

const finma: FirmSource = {
  key: "ch_finma", label: "FINMA (Switzerland)", regulated: true, priority: 10, namesUnique: true,
  minRecords: 1200, schedule: "weekly",
  load: async ({ dir }) => {
    const page = await getText(`${FINMA}/en/finma-public/authorised-institutions-individuals-and-products/`);
    const read = async (list: string) => {
      const link = page.match(new RegExp(`href="(/[^"]*/xlsx/${list}\\.xlsx[^"]*)"`))?.[1];
      if (!link) throw new Error(`FINMA no longer links to ${list}.xlsx`);
      const rows = await readXlsx(await download(FINMA + link.replace(/&amp;/g, "&"), dir, `${list}.xlsx`));
      const start = rows.findIndex((row) => row[0] === "Name" && (row.includes("Ort") || row.includes("City")));
      if (start < 0) throw new Error(`${list}.xlsx has no header row`);
      return { header: rows[start].map((title) => FINMA_COLUMNS[title] ?? title), rows: rows.slice(start + 1).filter((row) => row[0]) };
    };
    const firms: FirmRecord[] = [];
    // FINMA gives no number, so the name and town identify the firm.
    const add = (list: string, columns: Record<string, FirmType>, { header, rows }: { header: string[]; rows: string[][] }) => {
      for (const column of ["Ort", ...Object.keys(columns)]) {
        if (!header.includes(column)) throw new Error(`${list}.xlsx has no column "${column}"`);
      }
      for (const row of rows) {
        const types = Object.entries(columns).filter(([column]) => row[header.indexOf(column)]).map(([, type]) => type);
        const city = row[header.indexOf("Ort")];
        if (types.length && city) firms.push({ sourceId: `${list}:${row[0]}|${city}`.slice(0, 255), name: row[0], country: "CH", city, types: [...new Set(types)] });
      }
    };
    add("vvtr", { Vermögensverwalter: "portfolio_manager", Trustee: "trustee" }, await read("vvtr"));
    // Firms that only represent foreign funds are left out.
    add("flvervt", { Fondsleitung: "asset_manager", "Verwalter von Kollektivvermögen": "asset_manager" }, await read("flvervt"));
    return firms;
  },
};

const UK_ACTIVITIES: Record<string, FirmType> = {
  "66300": "asset_manager", "66220": "insurance_broker", "64303": "private_equity",
};

const UK_LINE = new RegExp(`"(${Object.keys(UK_ACTIVITIES).join("|")}) - `);

/** Activity codes are declared by the companies themselves: they do not prove an FCA licence. */
const companiesHouse: FirmSource = {
  key: "gb_companies_house", label: "Companies House activity codes (United Kingdom)", regulated: false, priority: 60,
  namesUnique: true, minRecords: 10_000, schedule: "monthly",
  load: async ({ dir }) => {
    const base = "https://download.companieshouse.gov.uk/";
    const name = (await getText(`${base}en_output.html`)).match(/BasicCompanyDataAsOneFile-[\d-]+\.zip/)?.[0];
    if (!name) throw new Error("Companies House no longer links to the company file");
    const firms: FirmRecord[] = [];
    await readZip(await download(base + name, dir, "uk.zip"), (entry) => entry.endsWith(".csv"), (_, stream) =>
      eachCsvRow(Readable.from(matchingLines(stream, UK_LINE)), {}, (row) => {
        if (row.CompanyStatus !== "Active") return;
        const types = [1, 2, 3, 4].map((n) => UK_ACTIVITIES[row[`SICCode.SicText_${n}`]?.slice(0, 5)]).filter(Boolean);
        if (!types.length) return;
        firms.push({
          sourceId: row.CompanyNumber, name: row.CompanyName, country: "GB", city: row["RegAddress.PostTown"],
          address: [row["RegAddress.AddressLine1"], row["RegAddress.AddressLine2"], row["RegAddress.PostTown"], row["RegAddress.PostCode"]].filter(Boolean).join(", "),
          types: [...new Set(types)],
        });
      })
    );
    return firms;
  },
};

export default [esma, amf, finma, companiesHouse];
