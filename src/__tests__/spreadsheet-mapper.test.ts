import zlib from "zlib";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import {
  buildHeaderList,
  excelSerialToIsoDate,
  guessColumnMapping,
  inspectSpreadsheetInput,
  mapSpreadsheetRows,
  parseDelimitedTextWorkbook,
  parseSpreadsheetDate,
  parseXlsxWorkbook,
} from "@/lib/spreadsheet-mapper";
import {
  importMappedSpreadsheetAction,
  reverseImportBatchAction,
} from "@/actions/csv-parser";
import {
  getAccountsAction,
  getCategoriesAction,
  getTransactionsAction,
} from "@/actions/transactions";
import { store } from "@/lib/store";

/**
 * Minimal ZIP builder that creates genuine `.xlsx` archives with DEFLATE
 * compression and bit-3 data descriptors (compressedSize = 0 in local header)
 * matching Google Sheets & Excel streaming exports.
 */
function buildTestZip(files: Record<string, string>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8");
    const rawBuf = Buffer.from(content, "utf8");
    const compBuf = zlib.deflateRawSync(rawBuf);

    // Local file header (with bit 3 data descriptor flag -> size=0 in local header)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0008, 6); // bit 3 = data descriptor
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt32LE(0, 18); // compressedSize = 0
    localHeader.writeUInt32LE(0, 22); // uncompressedSize = 0
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const dataDescriptor = Buffer.alloc(16);
    dataDescriptor.writeUInt32LE(0x08074b50, 0);
    dataDescriptor.writeUInt32LE(0, 4); // crc placeholder
    dataDescriptor.writeUInt32LE(compBuf.length, 8);
    dataDescriptor.writeUInt32LE(rawBuf.length, 12);

    const cdEntry = Buffer.alloc(46);
    cdEntry.writeUInt32LE(0x02014b50, 0);
    cdEntry.writeUInt16LE(20, 4);
    cdEntry.writeUInt16LE(20, 6);
    cdEntry.writeUInt16LE(0x0008, 8);
    cdEntry.writeUInt16LE(8, 10); // deflate
    cdEntry.writeUInt32LE(compBuf.length, 20);
    cdEntry.writeUInt32LE(rawBuf.length, 24);
    cdEntry.writeUInt16LE(nameBuf.length, 28);
    cdEntry.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, compBuf, dataDescriptor);
    centralParts.push(cdEntry, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length + dataDescriptor.length;
  }

  const cdBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  const count = Object.keys(files).length;
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

describe("Custom Spreadsheet Column Mapper & XLSX Parser", () => {
  it("parses multi-sheet .xlsx archives with sharedStrings, date serial styles & bit-3 descriptors", () => {
    const xlsxBuffer = buildTestZip({
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets>
            <sheet name="Summary" sheetId="1" r:id="rId1"/>
            <sheet name="Transactions" sheetId="2" r:id="rId2"/>
          </sheets>
        </workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
          <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
        </Relationships>`,
      "xl/sharedStrings.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <si><t>Purchase Date</t></si>
          <si><t>Item</t></si>
          <si><t>Cost</t></si>
          <si><t>Category</t></si>
          <si><t>Woolworths &amp; Co</t></si>
          <si><t>Groceries</t></si>
        </sst>`,
      "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <cellXfs count="2">
            <xf numFmtId="0"/>
            <xf numFmtId="14"/>
          </cellXfs>
        </styleSheet>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Overview</t></is></c></row></sheetData></worksheet>`,
      "xl/worksheets/sheet2.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet><sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="B1" t="s"><v>1</v></c>
            <c r="C1" t="s"><v>2</v></c>
            <c r="D1" t="s"><v>3</v></c>
          </row>
          <row r="2">
            <c r="A2" s="1"><v>46295</v></c>
            <c r="B2" t="s"><v>4</v></c>
            <c r="C2"><v>89.45</v></c>
            <c r="D2" t="s"><v>5</v></c>
          </row>
        </sheetData></worksheet>`,
    });

    const wb = parseXlsxWorkbook(xlsxBuffer);
    expect(wb.sourceFormat).toBe("xlsx");
    expect(wb.sheetNames).toEqual(["Summary", "Transactions"]);

    const rows = wb.sheets["Transactions"];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(["Purchase Date", "Item", "Cost", "Category"]);
    expect(rows[1]).toEqual([
      excelSerialToIsoDate(46295),
      "Woolworths & Co",
      "89.45",
      "Groceries",
    ]);
  });

  it("auto-detects Google Sheets TSV paste, positive-expense flipping, and US MM/DD/YYYY dates", () => {
    const pasted = [
      "Purchase Date\tItem Details\tCost\tBudget Bucket\tShared?",
      "10/05/2026\tOrigin Electricity\t210.50\tUtilities\tYes",
      "10/06/2026\tColes Shop\t(115.00)\tGroceries\tNo",
    ].join("\n");

    const wb = parseDelimitedTextWorkbook(pasted);
    const sheetRows = wb.sheets["Sheet1"];
    const headers = buildHeaderList(sheetRows, 0);
    const guess = guessColumnMapping(headers, sheetRows.slice(1));

    expect(guess.dateColumn).toBe(0);
    expect(guess.descriptionColumn).toBe(1);
    expect(guess.amountColumn).toBe(2);
    expect(guess.signMode).toBe("invert_positive_to_expense");
    expect(guess.categoryColumn).toBe(3);
    expect(guess.householdColumn).toBe(4);

    const mapped = mapSpreadsheetRows({
      allRows: sheetRows,
      accountId: "acc-test",
      mapping: guess,
      headerRowIndex: 0,
      dateFormat: "us_mdy",
    });

    expect(mapped.rows).toHaveLength(2);
    expect(mapped.rows[0]).toMatchObject({
      date: "2026-10-05",
      amount: -210.5,
      categoryFromSheet: "Utilities",
      shareInHousehold: true,
    });
    expect(parseSpreadsheetDate("05/10/2026", "auto_au")).toBe("2026-10-05");
  });

  it("supports Type column sign mode and separate Expense/Income columns", () => {
    const csv = [
      "Date,Description,Type,Amount",
      "01/10/2026,Defence Pay,Income,3500.00",
      "02/10/2026,Rent Payment,Expense,1200.00",
    ].join("\n");
    const wb = inspectSpreadsheetInput({ pastedText: csv });
    const rows = wb.sheets["Sheet1"];
    const guess = guessColumnMapping(buildHeaderList(rows, 0), rows.slice(1));
    expect(guess.signMode).toBe("type_column");
    const mapped = mapSpreadsheetRows({
      allRows: rows,
      accountId: "acc-test",
      mapping: guess,
      headerRowIndex: 0,
    });
    expect(mapped.rows[0].amount).toBe(3500);
    expect(mapped.rows[1].amount).toBe(-1200);
  });

  it("imports custom spreadsheet with auto-created categories, Household link, and preserved historical balance", async () => {
    const accounts = await getAccountsAction();
    const targetAcc = accounts[0];
    const startingBalance = parseFloat(targetAcc.currentBalance);
    const beforeTxCount = (await getTransactionsAction()).length;

    const tsv = [
      "Date\tItem\tCost\tCategory\tNotes\tShared?",
      "15/10/2026\tVet Checkup\t145.00\tPet Care UnitTest\tAnnual vaccine\tYes",
      "16/10/2026\tDog Food\t65.00\tPet Care UnitTest\tBag of kibble\tNo",
    ].join("\n");

    const hhMembers = await store.getHouseholdMembers();
    const selfMember = hhMembers.find((m) => m.isSelf)!;

    const fd = new FormData();
    fd.append("accountId", targetAcc.id);
    fd.append("pastedText", tsv);
    fd.append("headerRowIndex", "0");
    fd.append("dateFormat", "auto_au");
    fd.append("autoCreateCategories", "true");
    fd.append("preserveAccountBalance", "true");
    fd.append("householdMemberId", selfMember.id);
    fd.append(
      "mapping",
      JSON.stringify({
        dateColumn: 0,
        descriptionColumn: 1,
        merchantColumn: -1,
        amountMode: "single",
        amountColumn: 2,
        signMode: "invert_positive_to_expense",
        typeColumn: -1,
        expenseColumn: -1,
        incomeColumn: -1,
        categoryColumn: 3,
        notesColumn: 4,
        householdColumn: 5,
      })
    );

    const res = await importMappedSpreadsheetAction(fd);
    expect(res.success).toBe(true);
    expect(res.importedCount).toBe(2);
    expect(res.createdCategoriesCount).toBe(1);
    expect(res.householdLinkedCount).toBe(1);

    // Balance must be completely untouched for historical import
    const afterAcc = (await getAccountsAction()).find((a) => a.id === targetAcc.id)!;
    expect(parseFloat(afterAcc.currentBalance)).toBeCloseTo(startingBalance, 2);

    // Category auto-created
    const cats = await getCategoriesAction();
    expect(cats.some((c) => c.name === "Pet Care UnitTest")).toBe(true);

    // Exactly 2 transactions added (no duplicate for Household link)
    const afterTxs = await getTransactionsAction();
    expect(afterTxs.length).toBe(beforeTxCount + 2);

    // Undo historical batch keeps balance unchanged
    const undoRes = await reverseImportBatchAction(res.batchId!);
    expect(undoRes.success).toBe(true);
    expect(undoRes.reversedCount).toBe(2);
    const afterUndoAcc = (await getAccountsAction()).find((a) => a.id === targetAcc.id)!;
    expect(parseFloat(afterUndoAcc.currentBalance)).toBeCloseTo(startingBalance, 2);
  });
});
