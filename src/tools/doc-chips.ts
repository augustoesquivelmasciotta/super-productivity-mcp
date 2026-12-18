import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { restRequest } from '../client/rest-client.js';

// A task's attachments and its document chips. The plugin bridge has no attachment API, and the chip's other half
// (the tracker's record) lives in the app's window, so these go to the app's own local REST API. Only a document
// chip is unlinked, never a plain attachment. An unlink is read back with the list and fails if the attachment is
// still there (#22).

interface TaskAttachment {
  id: string | null;
  type: string;
  title: string | null;
  path: string | null;
  icon: string | null;
  isDocChip: boolean;
  docChip: Record<string, unknown> | null;
}

interface UnlinkAnswer {
  taskId: string;
  attachmentId: string;
  title: string;
  path: string;
  recordDropped: boolean;
}

const VIA_REST = "Goes through the app's local REST API, so the app must be running.";
// Said when the app answers the route as unknown: the build predates this feature.
const BUILD_HINT = { unknownRoute: 'the attachment tools need Super Productivity Fork v20.3.2-35 or later' };

const attachmentsRoute = (taskId: string) => `/tasks/${encodeURIComponent(taskId)}/attachments`;

const listAttachments = (taskId: string) =>
  restRequest<TaskAttachment[]>('GET', attachmentsRoute(taskId), undefined, BUILD_HINT);

const ok = (payload: object) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ success: true, ...payload }, null, 2) }],
});

const fail = (error: unknown) => ({
  content: [{ type: 'text' as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
});

export function setupDocChipTools(server: McpServer) {
  server.registerTool(
    'list_task_attachments',
    {
      description:
        "Lists a task's attachments in their stored order (live tasks and subtasks; not archived tasks). Each has id, " +
        'type, title, path, icon and isDocChip; a document chip also has docChip {kind, path, turn, turnSince, ' +
        'isMissing, failure, isScript, flow (a script\'s chip only), related}, turn being yours, claude, done, failed ' +
        `or null when the chip has none. Read only. ${VIA_REST}`,
      inputSchema: {
        taskId: z.string().min(1).describe('The task or subtask (full id)'),
      },
    },
    async ({ taskId }) => {
      try {
        return ok({ taskId, attachments: await listAttachments(taskId) });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'unlink_doc_chip',
    {
      description:
        "Unlinks a document chip from a task, as the chip menu's Unlink does: the tracker's record is dropped and the " +
        'one attachment is removed (it syncs like any attachment edit). Only a document chip of that task: a plain ' +
        'link, file or image attachment, an attachment of another task and an archived task are refused with nothing ' +
        'changed. Get the attachment id from list_task_attachments (isDocChip true). Returns taskId, attachmentId, ' +
        `title, path and recordDropped. ${VIA_REST}`,
      inputSchema: {
        taskId: z.string().min(1).describe('The task or subtask the chip is on (full id)'),
        attachmentId: z.string().min(1).describe('The chip (full attachment id, from list_task_attachments)'),
      },
    },
    async ({ taskId, attachmentId }) => {
      try {
        const done = await restRequest<UnlinkAnswer>(
          'POST',
          `${attachmentsRoute(taskId)}/${encodeURIComponent(attachmentId)}/unlink`,
          undefined,
          BUILD_HINT,
        );
        let after: TaskAttachment[];
        try {
          after = await listAttachments(taskId);
        } catch (error: unknown) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new Error(`The app accepted the unlink but it could not be read back: ${reason}`);
        }
        if (after.some((a) => a.id === attachmentId)) {
          throw new Error(`Read-back failed: attachment ${attachmentId} is still on task ${taskId}.`);
        }
        return ok({ ...done });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );
}
