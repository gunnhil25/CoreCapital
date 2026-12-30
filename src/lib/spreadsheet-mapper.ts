import zlib from "zlib";
import { cleanMerchantName, computeDeduplicationHash } from "./csv-engine";

export type SpreadsheetDateFormat = "auto_au" | "us_mdy";
export type SpreadsheetAmountMode = "single" | "split_columns";
export type SpreadsheetSignMode =
  | "as_is"
  | "invert_positive_to_expense"
  | "type_column";

export interface SpreadsheetColumnMapping {
  dateColumn: number; // -1 = unmapped
  descriptionColumn: number; // -1 = unmapped
  merchantColumn: number; // -1 = unmapped
  amountMode: SpreadsheetAmountMode;
  amountColumn: number; // single mode
  signMode: SpreadsheetSignMode; // single mode
  typeColumn: number; // used when signMode === 'type_column'
  expenseColumn: number; // split_columns mode
  incomeColumn: number; // split_columns mode
  categoryColumn: number; // -1 = unmapped
  notesColumn: number; // -1 = unmapped
  householdColumn: number; // -1 = unmapped
}

export interface SpreadsheetWorkbook {
  sheetNames: string[];
  sheets: Record<string, string[][]>;
  sourceFormat: "xlsx" | "delimited";
}

export interface SpreadsheetHeaderInfo {
  index: number;
  label: string;
  sample: string;
}

export interface MappedSpreadsheetRow {
  rowNumber: number; // 1-based sheet row number
  date: string; // YYYY-MM-DD
  amount: number; // CoreCapital sign: negative = expense, positive = income
  merchant: string;
  cleanDescription: string;
  rawDescription: string;
  categoryFromSheet: string;
  notesFromSheet: string;
  shareInHousehold: boolean;
  deduplicationHash: string;
}

export interface MapSpreadsheetResult {
  rows: MappedSpreadsheetRow[];
  skippedRowsCount: number;
}

export function columnIndexToLetter(index: number): string {
  let n = index;
  let letters = "";
  while (n >= 0) {
    letters = String.fromCharCode((n % 26) + 65) + letters;
    n = Math.floor(n / 26) - 1;
  }
  return letters;
}

function columnLettersToIndex(letters: string): number {
  let result = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    result = result * 26 + (upper.charCodeAt(i) - 64);
  }
  return result - 1;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function getXmlAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}="([^"]*)"`, "i");
  const match = attrs.match(re);
  return match ? decodeXmlEntities(match[1]) : null;
}

/**
 * Extracts entries from a ZIP buffer reading sizes & offsets from the
 * Central Directory (handles bit-3 streaming data descriptors used by
 * Google Sheets and Excel `.xlsx` exports).
 */
function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  const minEocdSize = 22;
  if (buffer.length < minEocdSize) {
    throw new Error("Invalid XLSX file: file is too small.");
  }

  // Scan backwards for End of Central Directory signature 0x06054b50
  const maxSearchStart = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - minEocdSize; i >= maxSearchStart; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid XLSX file: ZIP directory not found.");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < totalEntries; i++) {
    if (cdOffset + 46 > buffer.length) break;
    if (buffer.readUInt32LE(cdOffset) !== 0x02014b50) break;

    const compressionMethod = buffer.readUInt16LE(cdOffset + 10);
    const compressedSize = buffer.readUInt32LE(cdOffset + 20);
    const fileNameLen = buffer.readUInt16LE(cdOffset + 28);
    const extraLen = buffer.readUInt16LE(cdOffset + 30);
    const commentLen = buffer.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buffer.readUInt32LE(cdOffset + 42);

    const entryName = buffer
      .subarray(cdOffset + 46, cdOffset + 46 + fileNameLen)
      .toString("utf8")
      .replace(/\\/g, "/");

    cdOffset += 46 + fileNameLen + extraLen + commentLen;

    if (entryName.endsWith("/")) continue;
    if (localHeaderOffset + 30 > buffer.length) continue;
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) continue;

    const rawSlice = buffer.subarray(dataStart, dataEnd);
    try {
      if (compressionMethod === 0) {
        entries.set(entryName, rawSlice);
      } else if (compressionMethod === 8) {
        entries.set(entryName, zlib.inflateRawSync(rawSlice));
      }
    } catch {
      // Skip unreadable entry
    }
  }

  return entries;
}

function parseSharedStrings(xml: string): string[] {
  const result: string[] = [];
  const siRegex = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/gi;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1];
    // Skip phonetic ruby text <rPh>...</rPh> if present
    const cleaned = inner.replace(/<rPh(?:\s[^>]*)?>[\s\S]*?<\/rPh>/gi, "");
    const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi;
    let tMatch: RegExpExecArray | null;
    let combined = "";
    while ((tMatch = tRegex.exec(cleaned)) !== null) {
      combined += decodeXmlEntities(tMatch[1]);
    }
    result.push(combined);
  }
  return result;
}

const BUILTIN_DATE_NUM_FMTS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

function isDateFormatCode(formatCode: string): boolean {
  // Strip quoted strings, escaped chars, and bracket tags like [Red] or [$-409]
  const stripped = formatCode
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "")
    .toLowerCase();
  return /[yd]/.test(stripped) || (stripped.includes("m") && stripped.includes("d"));
}

function parseDateStyleIndices(stylesXml: string): Set<number> {
  const dateStyleIndices = new Set<number>();
  const customFmtIsDate = new Map<number, boolean>();

  const numFmtRegex = /<numFmt\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = numFmtRegex.exec(stylesXml)) !== null) {
    const idStr = getXmlAttr(m[1], "numFmtId");
    const code = getXmlAttr(m[1], "formatCode");
    if (idStr && code) {
      const id = parseInt(idStr, 10);
      if (Number.isFinite(id)) {
        customFmtIsDate.set(id, isDateFormatCode(code));
      }
    }
  }

  const cellXfsMatch = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i);
  if (!cellXfsMatch) return dateStyleIndices;

  const xfRegex = /<xf\b([^>]*)(?:\/>|>[\s\S]*?<\/xf>)/gi;
  let idx = 0;
  while ((m = xfRegex.exec(cellXfsMatch[1])) !== null) {
    const numFmtIdStr = getXmlAttr(m[1], "numFmtId");
    const numFmtId = numFmtIdStr ? parseInt(numFmtIdStr, 10) : 0;
    if (BUILTIN_DATE_NUM_FMTS.has(numFmtId) || customFmtIsDate.get(numFmtId)) {
      dateStyleIndices.add(idx);
    }
    idx += 1;
  }

  return dateStyleIndices;
}

export function excelSerialToIsoDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 100000) return null;
  // Excel epoch offset (accounts for the 1900 leap-year bug): 25569 = 1970-01-01
  const utcMs = Math.round((serial - 25569) * 86_400 * 1000);
  const d = new Date(utcMs);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function parseWorksheetXml(
  xml: string,
  sharedStrings: string[],
  dateStyleIndices: Set<number>
): string[][] {
  const rows: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowContent = rowMatch[1];
    const rowCells: string[] = [];
    const cellRegex = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/gi;
    let cellMatch: RegExpExecArray | null;
    let sequentialCol = 0;

    while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] || "";

      const ref = getXmlAttr(attrs, "r");
      let colIdx = sequentialCol;
      if (ref) {
        const lettersMatch = ref.match(/^([A-Za-z]+)/);
        if (lettersMatch) {
          colIdx = columnLettersToIndex(lettersMatch[1]);
        }
      }
      sequentialCol = colIdx + 1;

      const cellType = getXmlAttr(attrs, "t") || "";
      const styleIdxStr = getXmlAttr(attrs, "s");
      const styleIdx = styleIdxStr ? parseInt(styleIdxStr, 10) : -1;

      let value = "";
      if (cellType === "inlineStr") {
        const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(inner)) !== null) {
          value += decodeXmlEntities(tMatch[1]);
        }
      } else {
        const vMatch = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/i);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : "";
        if (cellType === "s") {
          const ssIdx = parseInt(rawV, 10);
          value = Number.isFinite(ssIdx) ? sharedStrings[ssIdx] ?? "" : "";
        } else if (cellType === "b") {
          value = rawV === "1" ? "TRUE" : "FALSE";
        } else if (cellType === "str") {
          value = rawV;
        } else if (rawV && dateStyleIndices.has(styleIdx)) {
          const serial = parseFloat(rawV);
          const iso = excelSerialToIsoDate(serial);
          value = iso ?? rawV;
        } else {
          value = rawV;
        }
      }

      while (rowCells.length <= colIdx) rowCells.push("");
      rowCells[colIdx] = value.trim();
    }

    if (rowCells.some((c) => c.length > 0)) {
      rows.push(rowCells);
    }
  }

  return rows;
}

/**
 * Parses a multi-sheet `.xlsx` Excel / Google Sheets workbook buffer into
 * string matrices per worksheet using only Node built-ins (`zlib`).
 */
export function parseXlsxWorkbook(buffer: Buffer): SpreadsheetWorkbook {
  const entries = readZipEntries(buffer);
  const workbookXml = entries.get("xl/workbook.xml")?.toString("utf8");
  if (!workbookXml) {
    throw new Error("Invalid XLSX file: missing xl/workbook.xml.");
  }

  const relsXml = entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "";
  const relTargets = new Map<string, string>();
  const relRegex = /<Relationship\b([^>]*)\/?>/gi;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    const id = getXmlAttr(relMatch[1], "Id");
    const target = getXmlAttr(relMatch[1], "Target");
    if (id && target) {
      let normalized = target.replace(/\\/g, "/");
      if (normalized.startsWith("/")) {
        normalized = normalized.slice(1);
      } else if (!normalized.startsWith("xl/")) {
        normalized = `xl/${normalized.replace(/^\.\//, "")}`;
      }
      relTargets.set(id, normalized);
    }
  }

  const sharedStringsXml = entries.get("xl/sharedStrings.xml")?.toString("utf8") || "";
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];

  const stylesXml = entries.get("xl/styles.xml")?.toString("utf8") || "";
  const dateStyleIndices = stylesXml ? parseDateStyleIndices(stylesXml) : new Set<number>();

  const sheetNames: string[] = [];
  const sheets: Record<string, string[][]> = {};

  const sheetRegex = /<sheet\b([^>]*)\/?>/gi;
  let sheetMatch: RegExpExecArray | null;
  let sheetFallbackIdx = 1;
  while ((sheetMatch = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = sheetMatch[1];
    const name = getXmlAttr(attrs, "name") || `Sheet${sheetFallbackIdx}`;
    const rid =
      getXmlAttr(attrs, "r:id") || getXmlAttr(attrs, "id") || "";
    const targetPath =
      relTargets.get(rid) || `xl/worksheets/sheet${sheetFallbackIdx}.xml`;
    const sheetXml = entries.get(targetPath)?.toString("utf8");
    if (sheetXml) {
      sheetNames.push(name);
      sheets[name] = parseWorksheetXml(sheetXml, sharedStrings, dateStyleIndices);
    }
    sheetFallbackIdx += 1;
  }

  if (sheetNames.length === 0) {
    throw new Error("No worksheets found inside XLSX workbook.");
  }

  return {
    sheetNames,
    sheets,
    sourceFormat: "xlsx",
  };
}

function detectDelimiter(text: string): string {
  const sampleLines = text
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(0, 8);
  const candidates = ["\t", ",", ";"];
  let bestDelim = ",";
  let bestScore = -1;

  for (const delim of candidates) {
    let totalCount = 0;
    for (const line of sampleLines) {
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') i++;
          else inQuotes = !inQuotes;
        } else if (!inQuotes && ch === delim) {
          totalCount += 1;
        }
      }
    }
    if (totalCount > bestScore) {
      bestScore = totalCount;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

/**
 * Parses CSV, semicolon-delimited CSV, TSV, or direct clipboard paste from
 * Google Sheets / Excel. Handles quoted fields and escaped quotes.
 */
export function parseDelimitedTextWorkbook(rawText: string): SpreadsheetWorkbook {
  const text = rawText.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === '"') {
      if (inQuotes && next === '"') {
        currentField += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = "";
    } else if (!inQuotes && (ch === "\n" || (ch === "\r" && next === "\n") || ch === "\r")) {
      if (ch === "\r" && next === "\n") i += 1;
      currentRow.push(currentField.trim());
      if (currentRow.some((c) => c.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((c) => c.length > 0)) {
      rows.push(currentRow);
    }
  }

  return {
    sheetNames: ["Sheet1"],
    sheets: { Sheet1: rows },
    sourceFormat: "delimited",
  };
}

export function inspectSpreadsheetInput(input: {
  fileBuffer?: Buffer;
  fileName?: string;
  pastedText?: string;
}): SpreadsheetWorkbook {
  if (input.fileBuffer && input.fileBuffer.length > 0) {
    const isZipMagic =
      input.fileBuffer.length >= 4 &&
      input.fileBuffer[0] === 0x50 &&
      input.fileBuffer[1] === 0x4b &&
      input.fileBuffer[2] === 0x03 &&
      input.fileBuffer[3] === 0x04;
    const isXlsxName = (input.fileName || "").toLowerCase().endsWith(".xlsx");
    if (isZipMagic || isXlsxName) {
      return parseXlsxWorkbook(input.fileBuffer);
    }
    return parseDelimitedTextWorkbook(input.fileBuffer.toString("utf8"));
  }

  if (input.pastedText && input.pastedText.trim().length > 0) {
    return parseDelimitedTextWorkbook(input.pastedText);
  }

  throw new Error("Please upload a file (.xlsx, .csv, .tsv) or paste spreadsheet rows.");
}

export function suggestHeaderRowIndex(rows: string[][]): number {
  const limit = Math.min(rows.length, 10);
  for (let i = 0; i < limit; i++) {
    const row = rows[i];
    const nonEmpty = row.filter((c) => c.trim().length > 0);
    if (nonEmpty.length < 2) continue;
    const textLabelCount = nonEmpty.filter((c) => {
      const t = c.trim();
      if (/^[+-]?\$?[\d,]+(\.\d+)?$/.test(t)) return false;
      if (/^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(t)) return false;
      return /[a-zA-Z]/.test(t);
    }).length;
    if (textLabelCount >= 2 && textLabelCount >= Math.ceil(nonEmpty.length * 0.6)) {
      return i;
    }
  }
  return rows.length > 0 ? 0 : -1;
}

export function buildHeaderList(
  rows: string[][],
  headerRowIndex: number
): SpreadsheetHeaderInfo[] {
  const maxCols = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const headerRow =
    headerRowIndex >= 0 && headerRowIndex < rows.length ? rows[headerRowIndex] : [];
  const sampleRow =
    headerRowIndex + 1 < rows.length ? rows[headerRowIndex + 1] : [];

  const headers: SpreadsheetHeaderInfo[] = [];
  for (let idx = 0; idx < maxCols; idx++) {
    const rawLabel = (headerRow[idx] || "").trim();
    headers.push({
      index: idx,
      label: rawLabel || `Column ${columnIndexToLetter(idx)}`,
      sample: (sampleRow[idx] || "").trim(),
    });
  }
  return headers;
}

export function parseSpreadsheetAmount(cell?: string): number {
  if (!cell) return NaN;
  let cleaned = cell
    .replace(/\b(AUD|USD|NZD|GBP|EUR)\b/gi, "")
    .replace(/[$,\s]/g, "")
    .trim();
  if (!cleaned || cleaned === "-" || cleaned === "—") return NaN;

  let sign = 1;
  if (/^\(.+\)$/.test(cleaned)) {
    sign = -1;
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/CR$/i.test(cleaned)) {
    sign = 1;
    cleaned = cleaned.slice(0, -2).trim();
  } else if (/DR$/i.test(cleaned)) {
    sign = -1;
    cleaned = cleaned.slice(0, -2).trim();
  }

  if (!/^[+-]?\d+(\.\d+)?$/.test(cleaned)) return NaN;
  return parseFloat(cleaned) * sign;
}

export function parseSpreadsheetDate(
  rawCell: string | undefined,
  format: SpreadsheetDateFormat = "auto_au"
): string | null {
  if (!rawCell) return null;
  const trimmed = rawCell.trim();
  if (!trimmed) return null;

  // ISO YYYY-MM-DD (or ISO timestamp)
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }

  // Raw Excel serial number (e.g. 46295 -> 2026-09-30)
  if (/^\d{5}(\.\d+)?$/.test(trimmed)) {
    const serial = parseFloat(trimmed);
    if (serial >= 25569 && serial <= 65000) {
      return excelSerialToIsoDate(serial);
    }
  }

  // Slash / dash / dot delimited dates
  const parts = trimmed.split(/[/.-]/);
  if (parts.length === 3 && parts.every((p) => /^\d+$/.test(p.trim()))) {
    const p0 = parts[0].trim();
    const p1 = parts[1].trim();
    const p2 = parts[2].trim();

    if (p0.length === 4) {
      return `${p0}-${p1.padStart(2, "0")}-${p2.padStart(2, "0")}`;
    }

    const year = p2.length === 2 ? `20${p2}` : p2;
    const n0 = parseInt(p0, 10);
    const n1 = parseInt(p1, 10);
    let day = n0;
    let month = n1;
    if (format === "us_mdy") {
      if (n0 <= 12) {
        month = n0;
        day = n1;
      }
    } else if (n1 > 12 && n0 <= 12) {
      month = n0;
      day = n1;
    }

    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year.length === 4) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  // Textual date like "30 Dec 2026" or "Oct 5, 2026"
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, "0");
    const d = String(parsed.getDate()).padStart(2, "0");
    if (y >= 1990 && y <= 2100) return `${y}-${m}-${d}`;
  }

  return null;
}

function findHeaderIndex(headers: SpreadsheetHeaderInfo[], patterns: RegExp[]): number {
  for (const re of patterns) {
    const hit = headers.find((h) => re.test(h.label.trim().toLowerCase()));
    if (hit) return hit.index;
  }
  return -1;
}

export function guessColumnMapping(
  headers: SpreadsheetHeaderInfo[],
  sampleDataRows: string[][]
): SpreadsheetColumnMapping {
  const dateColumn = findHeaderIndex(headers, [
    /^date$/,
    /transaction\s*date/,
    /purchase\s*date/,
    /date/,
    /\bday\b/,
    /posted/,
  ]);

  const descriptionColumn = findHeaderIndex(headers, [
    /^description$/,
    /^item/,
    /detail/,
    /narrative/,
    /particular/,
    /desc/,
    /merchant/,
    /payee/,
    /title/,
    /name/,
  ]);

  const merchantRaw = findHeaderIndex(headers, [
    /^merchant$/,
    /vendor/,
    /\bshop\b/,
    /\bstore\b/,
    /payee/,
  ]);
  const merchantColumn = merchantRaw !== descriptionColumn ? merchantRaw : -1;

  const expenseCol = findHeaderIndex(headers, [
    /^debit/,
    /^expense/,
    /^outflow/,
    /^out$/,
    /withdrawal/,
    /\bspent\b/,
  ]);
  const incomeCol = findHeaderIndex(headers, [
    /^credit/,
    /^income/,
    /^inflow/,
    /^in$/,
    /deposit/,
  ]);

  const hasSplitColumns =
    expenseCol >= 0 && incomeCol >= 0 && expenseCol !== incomeCol;

  const amountColumn = hasSplitColumns
    ? -1
    : findHeaderIndex(headers, [
        /^amount/,
        /^cost/,
        /^price/,
        /^total/,
        /^value/,
        /aud/,
        /\$/,
        expenseCol >= 0 ? /.^/ : /debit/,
      ]);

  const typeColumn = findHeaderIndex(headers, [
    /^type$/,
    /direction/,
    /dr\s*\/\s*cr/,
    /\bkind\b/,
    /\bflow\b/,
  ]);

  const categoryColumn = findHeaderIndex(headers, [
    /^category$/,
    /budget\s*(group|bucket|cat)/,
    /category/,
    /\bcat\b/,
    /group/,
    /bucket/,
  ]);

  const notesColumn = findHeaderIndex(headers, [
    /^notes?$/,
    /memo/,
    /comment/,
    /remark/,
  ]);

  const householdColumn = findHeaderIndex(headers, [
    /household/,
    /shared/,
    /corenest/,
    /\bsplit\b/,
  ]);

  let signMode: SpreadsheetSignMode = "as_is";
  if (!hasSplitColumns && amountColumn >= 0) {
    const label = (headers.find((h) => h.index === amountColumn)?.label || "").toLowerCase();
    if (typeColumn >= 0) {
      signMode = "type_column";
    } else if (/cost|price|spent|expense|debit/.test(label)) {
      signMode = "invert_positive_to_expense";
    } else {
      const sampleNums = sampleDataRows
        .slice(0, 20)
        .map((r) => parseSpreadsheetAmount(r[amountColumn]))
        .filter((n) => Number.isFinite(n) && n !== 0);
      if (sampleNums.length >= 2 && sampleNums.every((n) => n > 0)) {
        signMode = "invert_positive_to_expense";
      }
    }
  }

  return {
    dateColumn,
    descriptionColumn,
    merchantColumn,
    amountMode: hasSplitColumns ? "split_columns" : "single",
    amountColumn,
    signMode,
    typeColumn,
    expenseColumn: hasSplitColumns ? expenseCol : -1,
    incomeColumn: hasSplitColumns ? incomeCol : -1,
    categoryColumn,
    notesColumn,
    householdColumn,
  };
}

function isTruthyHouseholdFlag(val?: string): boolean {
  if (!val) return false;
  const normalized = val.trim().toLowerCase();
  return ["yes", "y", "true", "1", "shared", "household", "split", "x", "both"].includes(
    normalized
  );
}

function isIncomeTypeCell(val?: string): boolean {
  if (!val) return false;
  const normalized = val.trim().toLowerCase();
  return /\b(income|credit|cr|in|inflow|salary|pay|wage|deposit|refund|allowance)\b/.test(
    normalized
  ) || normalized === "+";
}

export function mapSpreadsheetRows(params: {
  allRows: string[][];
  accountId: string;
  mapping: SpreadsheetColumnMapping;
  headerRowIndex: number;
  dateFormat?: SpreadsheetDateFormat;
  shareAllInHousehold?: boolean;
}): MapSpreadsheetResult {
  const {
    allRows,
    accountId,
    mapping,
    headerRowIndex,
    dateFormat = "auto_au",
    shareAllInHousehold = false,
  } = params;

  const dataStart = headerRowIndex >= 0 ? headerRowIndex + 1 : 0;
  const mappedRows: MappedSpreadsheetRow[] = [];
  const occurrenceCounts = new Map<string, number>();
  let skippedRowsCount = 0;

  for (let i = dataStart; i < allRows.length; i++) {
    const row = allRows[i];
    if (!row || row.every((c) => !c.trim())) continue;

    const rawDate = mapping.dateColumn >= 0 ? row[mapping.dateColumn] : "";
    const parsedDate = parseSpreadsheetDate(rawDate, dateFormat);
    if (!parsedDate) {
      skippedRowsCount += 1;
      continue;
    }

    let amount = 0;
    if (mapping.amountMode === "split_columns") {
      const expVal =
        mapping.expenseColumn >= 0
          ? parseSpreadsheetAmount(row[mapping.expenseColumn])
          : NaN;
      const incVal =
        mapping.incomeColumn >= 0
          ? parseSpreadsheetAmount(row[mapping.incomeColumn])
          : NaN;
      if (Number.isFinite(incVal) && incVal !== 0) {
        amount = Math.abs(incVal);
      } else if (Number.isFinite(expVal) && expVal !== 0) {
        amount = -Math.abs(expVal);
      }
    } else {
      const rawAmt =
        mapping.amountColumn >= 0
          ? parseSpreadsheetAmount(row[mapping.amountColumn])
          : NaN;
      if (Number.isFinite(rawAmt) && rawAmt !== 0) {
        if (mapping.signMode === "invert_positive_to_expense") {
          amount = rawAmt > 0 ? -rawAmt : Math.abs(rawAmt);
        } else if (mapping.signMode === "type_column" && mapping.typeColumn >= 0) {
          amount = isIncomeTypeCell(row[mapping.typeColumn])
            ? Math.abs(rawAmt)
            : -Math.abs(rawAmt);
        } else {
          amount = rawAmt;
        }
      }
    }

    if (!Number.isFinite(amount) || amount === 0) {
      skippedRowsCount += 1;
      continue;
    }

    amount = Math.round((amount + Number.EPSILON) * 100) / 100;

    const rawDescription = (
      (mapping.descriptionColumn >= 0 ? row[mapping.descriptionColumn] : "") ||
      (mapping.merchantColumn >= 0 ? row[mapping.merchantColumn] : "") ||
      (mapping.categoryColumn >= 0 ? row[mapping.categoryColumn] : "") ||
      ""
    ).trim();

    if (!rawDescription) {
      skippedRowsCount += 1;
      continue;
    }

    // Skip obvious Excel summary/total rows
    if (/^(grand\s+)?total\b/i.test(rawDescription) && !rawDate.trim()) {
      skippedRowsCount += 1;
      continue;
    }

    const cleaned = cleanMerchantName(rawDescription);
    const explicitMerchant =
      mapping.merchantColumn >= 0 ? (row[mapping.merchantColumn] || "").trim() : "";

    const categoryFromSheet =
      mapping.categoryColumn >= 0 ? (row[mapping.categoryColumn] || "").trim() : "";
    const notesFromSheet =
      mapping.notesColumn >= 0 ? (row[mapping.notesColumn] || "").trim() : "";
    const shareInHousehold =
      shareAllInHousehold ||
      (mapping.householdColumn >= 0 && isTruthyHouseholdFlag(row[mapping.householdColumn]));

    const tupleKey = `${parsedDate}|${amount.toFixed(2)}|${rawDescription.toLowerCase()}`;
    const occurrenceIdx = occurrenceCounts.get(tupleKey) ?? 0;
    occurrenceCounts.set(tupleKey, occurrenceIdx + 1);
    const hashDesc =
      occurrenceIdx === 0
        ? rawDescription
        : `${rawDescription} [occurrence:${occurrenceIdx + 1}]`;
    const deduplicationHash = computeDeduplicationHash(
      accountId,
      parsedDate,
      amount,
      hashDesc
    );

    mappedRows.push({
      rowNumber: i + 1,
      date: parsedDate,
      amount,
      merchant: explicitMerchant || cleaned.merchant,
      cleanDescription: cleaned.clean || rawDescription,
      rawDescription,
      categoryFromSheet,
      notesFromSheet,
      shareInHousehold,
      deduplicationHash,
    });
  }

  return { rows: mappedRows, skippedRowsCount };
}
