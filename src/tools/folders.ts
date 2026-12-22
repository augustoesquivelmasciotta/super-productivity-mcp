import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { restRequest } from '../client/rest-client.js';

// The sidebar's project folders. The plugin bridge has no folder API, so these go to the app's own local REST
// API. Every write is read back with GET /folders and fails on a mismatch. There is no delete tool on purpose.

interface FolderNode {
  type: 'folder';
  id: string;
  name: string;
  isExpanded: boolean;
  isWorkingDaysOnly?: boolean;
  children: TreeNode[];
}

interface ProjectNode {
  type: 'project';
  id: string;
  title: string;
  isHiddenFromMenu: boolean;
}

type TreeNode = FolderNode | ProjectNode;

interface Folder {
  id: string;
  name: string;
  parentFolderId: string | null;
  isWorkingDaysOnly?: boolean;
}

const VIA_REST = "Goes through the app's local REST API, so the app must be running.";
const BUILD_HINT = { unknownRoute: 'project folders need Super Productivity Fork v20.3.2-12 or later' };

const listTree = () => restRequest<TreeNode[]>('GET', '/folders', undefined, BUILD_HINT);

/** The node with that type and id, and the id of the folder it sits directly in (null = the root). */
function findNode(
  nodes: TreeNode[],
  type: TreeNode['type'],
  id: string,
  parentId: string | null = null,
): { node: TreeNode; parentId: string | null } | undefined {
  for (const node of nodes) {
    if (node.type === type && node.id === id) return { node, parentId };
    if (node.type === 'folder') {
      const found = findNode(node.children ?? [], type, id, node.id);
      if (found) return found;
    }
  }
  return undefined;
}

/** Reads the tree after a write the app accepted; a failure here does not mean the write did not happen. */
async function readBack(): Promise<TreeNode[]> {
  try {
    return await listTree();
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`The app accepted the change but it could not be read back: ${reason}`);
  }
}

const ok = (payload: object) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ success: true, ...payload }, null, 2) }],
});

const fail = (error: unknown) => ({
  content: [{ type: 'text' as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
});

const folderName = z
  .string()
  .refine((name) => name.trim().length > 0, 'name must not be empty')
  .describe('Name of the folder');

export function setupFolderTools(server: McpServer) {
  server.registerTool(
    'list_folders',
    {
      description:
        "Lists the sidebar's project tree: folders ({type: 'folder', id, name, isExpanded, isWorkingDaysOnly, children}) and projects " +
        "({type: 'project', id, title, isHiddenFromMenu}), in sidebar order. Archived projects and the Inbox are not " +
        `in it. ${VIA_REST}`,
      inputSchema: {},
    },
    async () => {
      try {
        return ok({ folders: await listTree() });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'create_folder',
    {
      description:
        'Creates a project folder at the end of the root, or at the end of parentFolderId. With isWorkingDaysOnly: true ' +
        `every project in it stays out of Today, the Planner and the Schedule on non-working days. Returns its id, name, ` +
        `parentFolderId and isWorkingDaysOnly. ${VIA_REST}`,
      inputSchema: {
        name: folderName,
        parentFolderId: z
          .string()
          .min(1)
          .optional()
          .describe('Folder to create it in (full id, from list_folders). Omit for the root'),
        isWorkingDaysOnly: z
          .boolean()
          .optional()
          .describe('Fork: true to create the folder switched on "only on working days" (a build with the working-days-only feature)'),
      },
    },
    async ({ name, parentFolderId, isWorkingDaysOnly }) => {
      try {
        const folder = await restRequest<Folder>(
          'POST',
          '/folders',
          {
            name,
            ...(parentFolderId !== undefined && { parentFolderId }),
            ...(isWorkingDaysOnly !== undefined && { isWorkingDaysOnly }),
          },
          BUILD_HINT,
        );
        const found = findNode(await readBack(), 'folder', folder.id);
        if (
          !found ||
          (found.node as FolderNode).name !== folder.name ||
          found.parentId !== (parentFolderId ?? null)
        ) {
          throw new Error(
            `Read-back failed: folder ${folder.id} is not in the tree as '${folder.name}' under ` +
              `${parentFolderId ?? 'the root'}.`,
          );
        }
        if (isWorkingDaysOnly === true && !(found.node as FolderNode).isWorkingDaysOnly) {
          throw new Error(`Read-back failed: folder ${folder.id} is not switched on "only on working days".`);
        }
        return ok({ ...folder });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'rename_folder',
    {
      description: `Renames a project folder. Returns its id, name and parentFolderId. ${VIA_REST}`,
      inputSchema: {
        folderId: z.string().min(1).describe('The folder (full id, from list_folders)'),
        name: folderName,
      },
    },
    async ({ folderId, name }) => {
      try {
        const folder = await restRequest<Folder>(
          'PATCH',
          `/folders/${encodeURIComponent(folderId)}`,
          { name },
          BUILD_HINT,
        );
        const found = findNode(await readBack(), 'folder', folderId);
        if (!found || (found.node as FolderNode).name !== folder.name) {
          throw new Error(`Read-back failed: folder ${folderId} does not read back as '${folder.name}'.`);
        }
        return ok({ ...folder });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'set_folder_working_days_only',
    {
      description:
        'Fork: switches "only on working days" on or off for a project folder. On, every project in it (at any depth) ' +
        'stays out of Today, the Planner and the Schedule on Saturdays, Sundays and Argentine national holidays; nothing is ' +
        'moved and the tasks show again on the next working day. The name and the contents of the folder do not change. ' +
        'Needs a build of the fork with the working-days-only feature. Returns its id, name, parentFolderId and ' +
        `isWorkingDaysOnly, read back from the tree. ${VIA_REST}`,
      inputSchema: {
        folderId: z.string().min(1).describe('The folder (full id, from list_folders)'),
        isWorkingDaysOnly: z.boolean().describe('true to switch it on, false to switch it off'),
      },
    },
    async ({ folderId, isWorkingDaysOnly }) => {
      try {
        const folder = await restRequest<Folder>(
          'PATCH',
          `/folders/${encodeURIComponent(folderId)}`,
          { isWorkingDaysOnly },
          BUILD_HINT,
        );
        const found = findNode(await readBack(), 'folder', folderId);
        if (!found || !!(found.node as FolderNode).isWorkingDaysOnly !== isWorkingDaysOnly) {
          throw new Error(
            `Read-back failed: folder ${folderId} does not read back with isWorkingDaysOnly ${isWorkingDaysOnly}.`,
          );
        }
        return ok({ ...folder });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'move_project_to_folder',
    {
      description:
        'Puts a project at the end of a folder, or at the end of the root with folderId null. A project already ' +
        `directly there does not move. Returns projectId and folderId. ${VIA_REST}`,
      inputSchema: {
        projectId: z.string().min(1).describe('The project (full id, from list_projects or list_folders)'),
        folderId: z
          .string()
          .min(1)
          .nullable()
          .describe('The destination folder (full id, from list_folders), or null for the root'),
      },
    },
    async ({ projectId, folderId }) => {
      try {
        const moved = await restRequest<{ projectId: string; folderId: string | null }>(
          'POST',
          `/projects/${encodeURIComponent(projectId)}/folder`,
          { folderId },
          BUILD_HINT,
        );
        const found = findNode(await readBack(), 'project', projectId);
        if (!found || found.parentId !== folderId) {
          throw new Error(
            `Read-back failed: project ${projectId} does not sit directly in ${folderId ?? 'the root'}.`,
          );
        }
        return ok({ ...moved });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );
}
