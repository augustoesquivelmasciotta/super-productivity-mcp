import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SuperProductivityClient } from "../client/sp-client.js";

const day = z
  .string()
  .regex(/^(today|\d{4}-\d{2}-\d{2})$/)
  .describe("\"today\" or a date, YYYY-MM-DD");

const reply = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

const fail = (error: unknown) => ({
  content: [
    { type: "text" as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` },
  ],
  isError: true,
});

// The day calls of the fork (day-view-meta-category B5): all three go through the bridge plugin.
export function setupDayTools(server: McpServer, client: SuperProductivityClient) {
  server.registerTool(
    "get_day",
    {
      description:
        "Fork: a day as the app draws it, Today or a planner day, as a tree. Returns {day, isToday, areas, laterToday, overdue, done, scheduled}. areas come in drawn order (the rows under no divider, then each divider, empty ones included), each with items: a task {type: \"task\", task} or a moment block {type: \"card\", momentId, cardId, name, isCollapsed, tasks}. Each task has id, title, isDone, projectId, parentId, path, sectionId, momentId, cardId, dayAnchorId, subTasks (real subtasks drawn in its row) and children (tasks nested under it in the block, any depth). What is set only on the screen (sort, group by, highlighted only, collapsed rows) is not applied. It writes nothing. Calendar events and repeat projections are not tasks and are not returned, so time this answer leaves empty is not necessarily free. Needs a build of the fork with day-view-meta-category-b5 (PluginAPI.getDay).",
      inputSchema: { day: day.default("today") },
    },
    async ({ day }) => {
      try {
        return reply(await client.getDay(day));
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "set_day_order",
    {
      description:
        "Fork: puts the given tasks together, in the given order, first in their list or right after afterTaskId, in ONE change; the rest keep their order. Without sectionId: the rows under no divider of that day. With sectionId: that Today divider's list (the same on every day). With momentId and cardId (both, and no sectionId): the order inside that block, which stays where it is. Returns {day, sectionId, taskIds} with the whole list after the change. Refused, with nothing changed: a past day, an unknown task, divider or block, a task or afterTaskId that is not in that list, a block whose tasks are filed in different dividers. An order that is already that one writes nothing. Needs a build of the fork with day-view-meta-category-b5 (PluginAPI.setDayOrder).",
      inputSchema: {
        day,
        taskIds: z.array(z.string().min(1)).min(1).describe("The tasks, in the order wanted (full ids)"),
        sectionId: z.string().min(1).optional().describe("A Today divider (section id)"),
        afterTaskId: z.string().min(1).optional().describe("Put them right after this task; absent = first"),
        momentId: z.string().min(1).optional().describe("With cardId: order inside this moment's block"),
        cardId: z.string().min(1).optional().describe("With momentId: the block's card (\"default\" is the day's default card)"),
      },
    },
    async ({ day, taskIds, sectionId, afterTaskId, momentId, cardId }) => {
      try {
        const options = {
          ...(sectionId !== undefined ? { sectionId } : {}),
          ...(afterTaskId !== undefined ? { afterTaskId } : {}),
          ...(momentId !== undefined ? { momentId } : {}),
          ...(cardId !== undefined ? { cardId } : {}),
        };
        return reply(await client.setDayOrder(day, taskIds, Object.keys(options).length ? options : undefined));
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "set_task_moment_parent",
    {
      description:
        "Fork: nests tasks under another task inside their moment block, as Tab does in the day views, at any depth, as one change per task (all validated first, so a refusal writes nothing); parentTaskId null puts them back at block level. It only changes how the block is drawn: the real parent, project, moment, block and order do not change. Returns {success, taskIds, parentTaskId, changedTaskIds}. Refused whole, with nothing changed, naming each task and why: not an open row of a block that day, another day or another block than the parent, real ancestor or descendant of it, drawn inside its real parent's row, or a cycle. Needs a build of the fork with day-view-meta-category-b5 (PluginAPI.setTaskMomentParent). This is not the task's real parent: to move a task under a project task use update_task or the move tools.",
      inputSchema: {
        taskIds: z.array(z.string().min(1)).min(1).describe("The tasks to nest (full ids)"),
        parentTaskId: z.string().min(1).nullable().describe("The task to nest them under, or null"),
      },
    },
    async ({ taskIds, parentTaskId }) => {
      try {
        return reply(await client.setTaskMomentParent(taskIds, parentTaskId));
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );
}
