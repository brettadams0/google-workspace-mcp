import { drive as driveApi } from '@googleapis/drive';
import { z } from 'zod';
import { apiOptions, text } from './shared.js';

export async function createFile(auth, { name, content, mimeType = 'text/plain', parentFolderId }) {
  const drive = driveApi({ version: 'v3', ...apiOptions(auth) });
  const res = await drive.files.create({
    requestBody: { name, parents: parentFolderId ? [parentFolderId] : undefined },
    media: { mimeType, body: content },
    fields: 'id, name, webViewLink',
  });
  return res.data;
}

export function registerDriveTools(server, getClient) {
  server.registerTool(
    'drive_create_file',
    {
      title: 'Create Drive file',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        'Creates a text file in Drive. Access is limited to files created by this app.',
      inputSchema: {
        name: z.string().describe('Include the extension. Drive permits duplicates.'),
        content: z.string().describe('Plain text.'),
        mimeType: z
          .string()
          .optional()
          .describe('Default: "text/plain". For a Google Doc, use "application/vnd.google-apps.document".'),
        parentFolderId: z
          .string()
          .optional()
          .describe('ID after "/folders/". Defaults to My Drive root.'),
      },
    },
    async ({ name, content, mimeType, parentFolderId }) => {
      const file = await createFile(await getClient(), { name, content, mimeType, parentFolderId });
      return text(`Created: ${file.name} (${file.id})\n${file.webViewLink ?? ''}`);
    }
  );
}
