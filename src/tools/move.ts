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

const BUILD_HINT = { unknownRoute: 'move_task_to_location needs a Super Productivity Fork build with the move-to-project-menu feature' };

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
}
