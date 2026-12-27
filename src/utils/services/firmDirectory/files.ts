import axios from "axios";
import { parse } from "csv-parse";
import fs from "fs";
import path from "path";
import sax from "sax";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import yauzl from "yauzl";

const headers = () => ({ "User-Agent": process.env.FIRM_DIRECTORY_USER_AGENT?.trim() || "FirmDirectoryBot/1.0" });

/** The addresses are fixed in the code, never typed by a user. */
export const getText = async (url: string, params?: Record<string, string | number>): Promise<string> => {
  const response = await axios.get<string>(url, {
    params, headers: headers(), timeout: 120_000, responseType: "text", transformResponse: (body) => body,
  });
  return response.data;
};

export const getJson = async <T = any>(url: string, params?: Record<string, string | number>): Promise<T> =>
  JSON.parse(await getText(url, params));

export const download = async (url: string, dir: string, name: string): Promise<string> => {
  const file = path.join(dir, name);
  const response = await axios.get<Readable>(url, {
    headers: headers(), responseType: "stream", timeout: 60_000, signal: AbortSignal.timeout(30 * 60_000),
  });
  if (/text\/html/i.test(String(response.headers["content-type"]))) {
    response.data.destroy();
    throw new Error(`${new URL(url).hostname} returned a web page instead of the file`);
  }
  await pipeline(response.data, fs.createWriteStream(file));
  return file;
};

/** Calls onEntry for each file of a zip that the filter accepts, one after the other. */
export const readZip = async (
  file: string,
  filter: (name: string) => boolean,
  onEntry: (name: string, stream: Readable) => Promise<void>
): Promise<void> => {
  const zip = await yauzl.openPromise(file);
  try {
    for await (const entry of zip.eachEntry()) {
      if (filter(entry.fileName)) await onEntry(entry.fileName, await zip.openReadStreamPromise(entry));
    }
  } finally {
    zip.close();
  }
};

/** Passes on the first line and the lines that match. For files with one record per line, it saves parsing the rest. */
export async function* matchingLines(stream: Readable, pattern: RegExp): AsyncGenerator<string> {
  stream.setEncoding("utf8");
  let rest = "";
  let first = true;
  for await (const chunk of stream) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() as string;
    const kept = lines.filter((line, index) => (first && index === 0) || pattern.test(line));
    if (lines.length) first = false;
    if (kept.length) yield `${kept.join("\n")}\n`;
  }
  if (rest && (first || pattern.test(rest))) yield rest;
}

export type Row = Record<string, string>;

export const eachCsvRow = async (
  stream: Readable,
  { delimiter = ",", encoding = "utf8", quote = '"' as string | false, escape = '"' } = {} as {
    delimiter?: string; encoding?: BufferEncoding; quote?: string | false; escape?: string;
  },
  onRow: (row: Row) => void
): Promise<void> => {
  stream.setEncoding(encoding);
  const parser = parse({
    delimiter, quote, escape, bom: true, trim: true, relax_column_count: true, relax_quotes: true, skip_empty_lines: true,
    columns: (names: string[]) => names.map((name) => name.trim()),
  });
  stream.on("error", (error) => parser.destroy(error));
  for await (const row of stream.pipe(parser)) onRow(row as Row);
};

/** Streams XML, so that a large file never sits in memory. Text is given with the tag it belongs to. */
export const eachXmlNode = async (
  stream: Readable,
  encoding: BufferEncoding,
  on: { open?: (tag: string, attributes: Record<string, string>) => void; text?: (tag: string, text: string) => void; close?: (tag: string) => void }
): Promise<void> => {
  const parser = sax.parser(true);
  const path: string[] = [];
  let text = "";
  parser.onerror = (error) => { throw error; };
  parser.onopentag = (node) => {
    path.push(node.name);
    text = "";
    on.open?.(node.name, node.attributes as Record<string, string>);
  };
  parser.ontext = (value) => { text += value; };
  parser.onclosetag = (name) => {
    if (text) on.text?.(name, text);
    text = "";
    path.pop();
    on.close?.(name);
  };
  stream.setEncoding(encoding);
  for await (const chunk of stream) parser.write(chunk as string);
  if (path.length) throw new Error("The XML file is incomplete");
  parser.close();
};

const columnIndex = (reference: string): number =>
  [...reference.replace(/\d+/g, "")].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

/** The cells of a workbook's first sheet, by row. Empty cells are "". */
export const readXlsx = async (file: string): Promise<string[][]> => {
  const shared: string[] = [];
  const rows: string[][] = [];
  let current = "";
  await readZip(file, (name) => name === "xl/sharedStrings.xml", (_, stream) =>
    eachXmlNode(stream, "utf8", {
      open: (tag) => { if (tag === "si") current = ""; },
      // <rPh> holds pronunciation, in <t> too, but Japanese files in English do not use it.
      text: (tag, text) => { if (tag === "t") current += text; },
      close: (tag) => { if (tag === "si") shared.push(current); },
    })
  );
  await readZip(file, (name) => name === "xl/worksheets/sheet1.xml", (_, stream) => {
    let row: string[] = [];
    let column = -1;
    let type = "";
    return eachXmlNode(stream, "utf8", {
      open: (tag, attributes) => {
        if (tag === "row") { row = []; column = -1; }
        if (tag === "c") { column = attributes.r ? columnIndex(attributes.r) : column + 1; type = attributes.t ?? ""; }
      },
      text: (tag, text) => {
        if (tag === "v") row[column] = type === "s" ? shared[Number(text)] ?? "" : text;
        if (tag === "t") row[column] = (row[column] ?? "") + text;
      },
      close: (tag) => { if (tag === "row") rows.push(Array.from(row, (cell) => (cell ?? "").trim())); },
    });
  });
  return rows;
};
