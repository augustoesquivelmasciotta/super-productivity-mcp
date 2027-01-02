import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { restRequest } from '../client/rest-client.js';

// «Move to project» as the app's menu does it: one place picked from the project > section > sub-section > task
// tree, and the task lands at the TOP of that place. It goes to the app's local REST API (POST /tasks/:id/move),
// which runs the app's own move, so what the menu refuses is refused here. move_task_to_section stays as it was:
// it keeps placing at the END of a section.

interface MoveAnswer {
  taskId: string;
  moved: boolean;
  projectId: string | null;
  parentId: string | null;
  sectionId: string | null;
}

interface UndoMoveAnswer {
  taskId: string;
  projectId: string | null;
  parentId: string | null;
}

interface MoveSectionAnswer {
  moved: boolean;
  section: object;
  siblingIds: string[];
}

const SECTION_BUILD_HINT = { unknownRoute: 'move_section needs a Super Productivity Fork build with the section-drag-nesting feature' };

const BUILD_HINT = { unknownRoute: 'move_task_to_location needs a Super Productivity Fork build with the move-to-project-menu feature' };

const UNDO_BUILD_HINT = { unknownRoute: 'undo_task_move needs a Super Productivity Fork build with the drag-nest-everywhere feature' };

const ok = (payload: object) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ success: true, ...payload }, null, 2) }],
});

const fail = (error: unknown) => ({
  content: [{ type: 'text' as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
});

export function setupMoveTools(server: McpServer) {
  server.registerTool(
    'move_task_to_location',
    {
      description:
        'Moves a task, with its subtasks, to the TOP of a place, as the app\'s "Move to project" menu does. Give ' +
        'exactly one place: parentTaskId (the first child of that task, in any project), or projectId (the top of ' +
        "the project's list of tasks in no section) with an optional sectionId (the top of that section or " +
        'sub-section of the project). A subtask given a project or section is first taken out of its parent. Refused, ' +
        'with nothing changed: a branch that holds a title moved to the Inbox, a repeating or issue-linked task moved ' +
        'under a task, a task moved into its own branch. A task already in that place is answered with moved: false. ' +
        "move_task_to_section keeps placing at the end of a section. Returns { taskId, moved, projectId, parentId, " +
        "sectionId } read from the app after the move. Goes through the app's local REST API, so the app must be running.",
      inputSchema: {
        taskId: z.string().min(1).describe('The task or subtask to move (full id)'),
        projectId: z.string().min(1).optional().describe('The project to move it to (full id)'),
        sectionId: z.string().min(1).optional().describe('A section or sub-section of that project (full id); needs projectId'),
        parentTaskId: z.string().min(1).optional().describe('The task to move it under (full id)'),
      },
    },
    async ({ taskId, projectId, sectionId, parentTaskId }) => {
      try {
        if ((projectId === undefined) === (parentTaskId === undefined)) {
          throw new Error('Give exactly one place: projectId (with an optional sectionId) or parentTaskId.');
        }
        if (sectionId !== undefined && projectId === undefined) {
          throw new Error('sectionId goes with projectId.');
        }
        const done = await restRequest<MoveAnswer>(
          'POST',
          `/tasks/${encodeURIComponent(taskId)}/move`,
          { ...(projectId !== undefined && { projectId }), ...(sectionId !== undefined && { sectionId }), ...(parentTaskId !== undefined && { parentTaskId }) },
          BUILD_HINT,
        );
        return ok({ ...done });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'undo_task_move',
    {
      description:
        'Takes back the last nest or un-nest of a task (a task put under another, or taken out of one), made in the ' +
        'app or by move_task_to_location, while the app stays open: the task goes back to its place, project, section, ' +
        'tags and date. Refused, with nothing changed, when there is no such move, when it was already undone, or when ' +
        'the tree changed since. Returns { taskId, projectId, parentId } read from the app afterwards. Goes through the ' +
        "app's local REST API, so the app must be running.",
      inputSchema: {
        taskId: z.string().min(1).describe('The task that was moved (full id)'),
      },
    },
    async ({ taskId }) => {
      try {
        const done = await restRequest<UndoMoveAnswer>(
          'POST',
          `/tasks/${encodeURIComponent(taskId)}/undo-move`,
          {},
          UNDO_BUILD_HINT,
        );
        return ok({ ...done });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'move_section',
    {
      description:
        "Moves a section of a project or of Today under another section of the same list, or to the top level, as dragging " +
        'its header does. parentSectionId is the new parent section (full id), or null for the top level. afterSectionId picks ' +
        'the place among the new siblings: a sibling\'s id puts it right after that sibling, null puts it first, and leaving it ' +
        "out puts it last. Its sub-sections and tasks go with it. Refused, with nothing changed (HTTP 409): a section moved into " +
        "itself or one of its sub-sections, a parent in another list (another project, or Today for a project's section and " +
        'the other way round), a section of a tag other than Today, an afterSectionId that is ' +
        "not one of the new siblings. An unknown section, parent or afterSectionId is answered with 404. A section already in " +
        'that place is answered with moved: false. Returns { moved, section, siblingIds } read from the app after the move. ' +
        "Goes through the app's local REST API, so the app must be running.",
      inputSchema: {
        sectionId: z.string().min(1).describe('The section to move (full id, from list_sections)'),
        parentSectionId: z.string().min(1).nullable().describe('The new parent section (full id), or null for the top level'),
        afterSectionId: z
          .string()
          .min(1)
          .nullable()
          .optional()
          .describe('A sibling in the new place to sit right after (full id); null to go first; omit to go last'),
      },
    },
    async ({ sectionId, parentSectionId, afterSectionId }) => {
      try {
        const done = await restRequest<MoveSectionAnswer>(
          'POST',
          `/sections/${encodeURIComponent(sectionId)}/move`,
          { parentSectionId, ...(afterSectionId !== undefined && { afterSectionId }) },
          SECTION_BUILD_HINT,
        );
        return ok({ ...done });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );
}
