import fs from "fs";
import zlib from "zlib";
import { toCountryCode } from "../normalize";
import { download, eachCsvRow, eachXmlNode, getJson, readZip } from "../files";
import type { FirmRecord, FirmSource, FirmType } from "../types";

const IAPD = "https://reports.adviserinfo.sec.gov/reports/CompilationReports/";

/** Services that advisers tick in item 5.G of Form ADV. */
const ADV_SERVICES: Record<string, FirmType> = {
  Q5G1: "financial_advisor", Q5G2: "wealth_manager", Q5G3: "asset_manager", Q5G4: "asset_manager",
  Q5G5: "asset_manager", Q5G7: "manager_selection",
};
const STATE_LISTED = ["ACTIVE", "APPROVED", "CONDREST", "LIMITED", "TERMREQUEST"];

type UsFirm = FirmRecord & { listed: boolean; exempt: boolean; websites: string[] };

export const readIapd = async (stream: NodeJS.ReadableStream, onFirm: (firm: FirmRecord) => void): Promise<void> => {
  let firm: UsFirm | null = null;
  await eachXmlNode(stream as any, "latin1", {
    open: (tag, a) => {
      if (tag === "Firm") {
        firm = { sourceId: "", name: "", country: null, types: [], listed: false, exempt: false, websites: [] };
      }
      if (!firm) return;
      const add = (type: FirmType) => { if (!firm!.types.includes(type)) firm!.types.push(type); };
      if (tag === "Info") { firm.sourceId = a.FirmCrdNb; firm.name = a.LegalNm || a.BusNm; }
      if (tag === "MainAddr") {
        firm.city = a.City;
        firm.address = [a.Strt1, a.Strt2, a.City, a.State, a.PostlCd].filter(Boolean).join(", ");
        // State files leave the country out for some American firms.
        firm.country = a.Cntry ? toCountryCode(a.Cntry) : "US";
      }
      if (tag === "Rgstn") { firm.listed = true; firm.exempt = a.FirmType === "ERA"; }
      if (tag === "Rgltr" && STATE_LISTED.includes(a.St)) firm.listed = true;
      if (tag === "Item5A" && a.TtlEmp) firm.employees = Number(a.TtlEmp);
      if (tag === "Item5F" && a.Q5F2C) firm.aumUsd = Number(a.Q5F2C);
      if (tag === "Item5G") for (const [question, type] of Object.entries(ADV_SERVICES)) if (a[question] === "Y") add(type);
      if (tag === "Item6A" && a.Q6A6 === "Y") add("insurance_broker");
    },
    text: (tag, text) => { if (firm && tag === "WebAddr") firm.websites.push(text); },
    close: (tag) => {
      if (tag !== "Firm" || !firm) return;
      const { listed, exempt, websites, ...record } = firm;
      firm = null;
      if (!listed || !record.sourceId || !record.name) return;
      // Exempt advisers run private funds and do not fill in item 5.G.
      if (!record.types.length) record.types.push(exempt ? "asset_manager" : "financial_advisor");
      onFirm({ ...record, website: websites.join("\n") });
    },
  });
};

/** Advisers registered with the SEC or with a state, including foreign firms with American clients. */
const iapd: FirmSource = {
  key: "us_iapd", label: "SEC and state investment advisers (United States)", regulated: true, priority: 10,
  namesUnique: false, minRecords: 35_000, schedule: "weekly",
  load: async ({ dir }) => {
    const { files } = await getJson<{ files: { name: string }[] }>(`${IAPD}CompilationReports.manifest.json`);
    const firms = new Map<string, FirmRecord>();
    for (const feed of ["IA_FIRM_STATE_Feed", "IA_FIRM_SEC_Feed"]) {
      const name = files.map((file) => file.name).find((file) => file.startsWith(feed));
      if (!name) throw new Error(`The SEC no longer publishes ${feed}`);
      const file = await download(IAPD + name, dir, `${feed}.xml.gz`);
      const xml = fs.createReadStream(file).on("error", (error) => xml.destroy(error)).pipe(zlib.createGunzip());
      // A firm can be in both files. The SEC file is read last and wins.
      await readIapd(xml, (firm) => firms.set(firm.sourceId, firm));
    }
    return [...firms.values()];
  },
};

const CVM = "https://dados.cvm.gov.br/dados/";
const CVM_LISTS: [string, string, FirmType][] = [
  ["ADM_CART/CAD/DADOS/cad_adm_cart.zip", "cad_adm_cart_pj.csv", "asset_manager"],
  ["CONSULTOR_VLMOB/CAD/DADOS/cad_consultor_vlmob.zip", "cad_consultor_vlmob_pj.csv", "financial_advisor"],
  ["AGENTE_AUTON/CAD/DADOS/cad_agente_auton.zip", "cad_agente_auton_pj.csv", "financial_advisor"],
];

/** Companies only. The lists of private persons are not read. */
const cvm: FirmSource = {
  key: "br_cvm", label: "CVM (Brazil)", regulated: true, priority: 10, namesUnique: true, minRecords: 1500, schedule: "weekly",
  load: async ({ dir }) => {
    const firms = new Map<string, FirmRecord>();
    for (const [url, csv, type] of CVM_LISTS) {
      const file = await download(CVM + url, dir, `${csv}.zip`);
      await readZip(file, (name) => name === csv, (_, stream) =>
        eachCsvRow(stream, { delimiter: ";", encoding: "latin1", quote: false }, (row) => {
          if (row.SIT !== "EM FUNCIONAMENTO NORMAL") return;
          const known = firms.get(row.CNPJ);
          if (known) {
            if (!known.types.includes(type)) known.types.push(type);
            known.website ||= row.SITE_ADMIN;
            return;
          }
          firms.set(row.CNPJ, {
            sourceId: row.CNPJ, name: row.DENOM_SOCIAL, country: "BR", city: row.MUN, website: row.SITE_ADMIN,
            address: [row.LOGRADOURO, row.COMPL, row.MUN, row.UF].filter(Boolean).join(", "), types: [type],
          });
        })
      );
    }
    return [...firms.values()];
  },
};

export default [iapd, cvm];
