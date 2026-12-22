import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SuperProductivityClient } from "../client/sp-client.js";

export function setupTagTools(server: McpServer, client: SuperProductivityClient) {
  server.registerTool(
    "list_tags",
    {
      description:
        "Lists all tags in Super Productivity. Returns count and array of tag objects. Each tag shows isHighlight (true when its tasks are colored and kept by the fork's Priorities only filter, false otherwise) and isHiddenFromMenu (true when the tag is left out of the sidebar's Tags list, false otherwise) and isMoment (true when the tag is one of the fork's day moments, false otherwise) and isWorkingDaysOnly (true when the tag's tasks stay out of Today, the Planner and the Schedule on weekends and Argentine holidays, false otherwise).",
      inputSchema: {},
    },
    async () => {
      try {
        const tags = await client.getTags();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  count: tags.length,
                  // isHighlight, isHiddenFromMenu, isMoment and isWorkingDaysOnly are absent on a tag that never had the switch; show them as false.
                  tags: tags.map((tag) => ({
                    ...tag,
                    isHighlight: !!tag.isHighlight,
                    isHiddenFromMenu: !!tag.isHiddenFromMenu,
                    isMoment: !!tag.isMoment,
                    isWorkingDaysOnly: !!tag.isWorkingDaysOnly,
                  })),
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error: unknown) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    "create_tag",
    {
      description:
        "Creates a new tag for organizing and filtering tasks. With isMoment: true the tag is a moment of the day, as the app's New moment does (needs a build of the fork with the day-view-meta-category feature).",
      inputSchema: {
        title: z.string().describe("Tag title/name"),
        color: z.string().optional().describe("Tag color as hex code (e.g., '#ff5722')"),
        icon: z.string().optional().describe("Tag icon identifier"),
        isHighlight: z
          .boolean()
          .optional()
          .describe("Fork: true to color this tag's tasks and keep them in the Priorities only filter"),
        isMoment: z
          .boolean()
          .optional()
          .describe("Fork: true to create the tag as a moment of the day (a task has at most one; the Moments place lists it, not the Tags list)"),
        isWorkingDaysOnly: z
          .boolean()
          .optional()
          .describe("Fork: true to keep this tag's tasks out of Today, the Planner and the Schedule on Saturdays, Sundays and Argentine national holidays (nothing is moved; they show again on the next working day), false to turn it off. Needs a build of the fork with the working-days-only feature."),
        workflowSteps: z
          .array(
            z.object({
              name: z.string().describe("Step name, e.g. Mini-recall (1 to 40 characters)"),
              minutes: z.number().int().describe("Length in minutes (1 to 120)"),
              command: z
                .string()
                .optional()
                .describe("Optional command the app runs when the step starts (it asks the user once per command)"),
            }),
          )
          .max(1)
          .optional()
          .describe(
            "Fork: the tag's step after a study session (at most one). Pass [] to remove it. To set it and confirm it took, use sp.py set_tag_workflow, which reads it back.",
          ),
      },
    },
    async (params) => {
      try {
        const tagId = await client.createTag(params);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                success: true,
                tagId,
                message: `Tag created: ${params.title}`,
              }),
            },
          ],
        };
      } catch (error: unknown) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    "update_tag",
    {
      description:
        "Updates an existing tag's title, color, icon, highlight switch (isHighlight), sidebar visibility (isHiddenFromMenu), moment mark (isMoment), working-days switch (isWorkingDaysOnly), step after a study session (workflowSteps) or task order (taskIds). To set a switch and confirm it took, use sp.py set_tag_highlight, sp.py set_tag_hidden or sp.py set_tag_moment, which read it back; to reorder Today, sp.py set_today_order.",
      inputSchema: {
        tagId: z.string().describe("Tag ID to update"),
        title: z.string().optional().describe("New tag title"),
        color: z.string().optional().describe("New tag color as hex code"),
        icon: z.string().optional().describe("New tag icon identifier"),
        isHighlight: z
          .boolean()
          .optional()
          .describe("Fork: true to color this tag's tasks and keep them in the Priorities only filter, false to turn it off"),
        isHiddenFromMenu: z
          .boolean()
          .optional()
          .describe("Fork: true to leave this tag out of the sidebar's Tags list, false to show it again. The tag stays on its tasks, in pickers and on boards."),
        isMoment: z
          .boolean()
          .optional()
          .describe("Fork: true to make this tag a moment of the day, false to make it an ordinary tag again. The tag stays on its tasks."),
        isWorkingDaysOnly: z
          .boolean()
          .optional()
          .describe("Fork: true to keep this tag's tasks out of Today, the Planner and the Schedule on Saturdays, Sundays and Argentine national holidays (nothing is moved; they show again on the next working day), false to turn it off. Needs a build of the fork with the working-days-only feature."),
        workflowSteps: z
          .array(
            z.object({
              name: z.string().describe("Step name, e.g. Mini-recall (1 to 40 characters)"),
              minutes: z.number().int().describe("Length in minutes (1 to 120)"),
              command: z
                .string()
                .optional()
                .describe("Optional command the app runs when the step starts (it asks the user once per command)"),
            }),
          )
          .max(1)
          .optional()
          .describe(
            "Fork: the tag's step after a study session (at most one). Pass [] to remove it. To set it and confirm it took, use sp.py set_tag_workflow, which reads it back.",
          ),
        taskIds: z
          .array(z.string())
          .optional()
          .describe(
            "The tag's task list, in the order the app shows it (for TODAY: the order of Today's tasks in no section). Pass the whole list: it replaces the stored one. To reorder Today without changing which tasks are in it, use sp.py set_today_order, which checks the set and reads the order back.",
          ),
      },
    },
    async ({ tagId, ...updates }) => {
      try {
        await client.updateTag(tagId, updates);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                success: true,
                message: "Tag updated successfully",
              }),
            },
          ],
        };
      } catch (error: unknown) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    "delete_tag",
    {
      description:
        "⚠️ Permanently deletes a tag, with no confirmation, as the sidebar's Delete tag does after its dialog: it leaves every task (live and archived), and a task left with no project, no tag and no parent is deleted with its subtasks. System tags (TODAY, EM_URGENT, EM_IMPORTANT, KANBAN_IN_PROGRESS) and unknown ids are refused. Needs the bridge plugin 1.0.19 and a build of the fork that has PluginAPI.deleteTag. To see what a delete touched, use sp.py delete_tag, which answers the task ids.",
      inputSchema: {
        tagId: z.string().describe("Tag ID to delete"),
      },
    },
    async ({ tagId }) => {
      try {
        await client.deleteTag(tagId);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                success: true,
                message: "Tag deleted",
              }),
            },
          ],
        };
      } catch (error: unknown) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    "set_task_moment",
    {
      description:
        "Fork: gives tasks a moment of the day, replaces it, or removes it, as the app's Moment menu does, in ONE change. momentId is the id of a tag marked isMoment (see list_tags); null removes the tasks' moment. A task keeps its other tags; a task already in that moment is left alone. Optionally also puts them in a card of that moment: cardId is a card of the moment on the tasks' day (\"default\" is always valid), newCard true puts them together in a new card (its id is not returned here: read momentCardId with list_tasks). cardId and newCard cannot be used together, and neither with a null momentId; the tasks must all be on one day. Returns the ids that changed (changedTaskIds). Refused, with nothing changed: an empty list, an unknown task, an id that is not a moment, a card the moment does not have on that day, tasks on different days with a card. Needs the bridge plugin 1.0.21 and a build of the fork with the day-view-meta-category-b2 feature (PluginAPI.setTaskMoment with options). To set it and confirm it took, use sp.py set_task_moment, which reads the tasks back.",
      inputSchema: {
        taskIds: z.array(z.string().min(1)).min(1).describe("The tasks to change (full ids)"),
        momentId: z
          .string()
          .min(1)
          .nullable()
          .describe("The moment tag to give them (full id of a tag with isMoment true), or null to remove their moment"),
        cardId: z
          .string()
          .min(1)
          .optional()
          .describe("A card of that moment on the tasks' day to put them in (\"default\" is the day's default card). Not with newCard, not with a null momentId."),
        newCard: z
          .boolean()
          .optional()
          .describe("true to put the tasks together in a new card of that moment. Not with cardId, not with a null momentId."),
      },
    },
    async ({ taskIds, momentId, cardId, newCard }) => {
      try {
        const options = {
          ...(cardId !== undefined ? { cardId } : {}),
          ...(newCard !== undefined ? { newCard } : {}),
        };
        const answer = await client.setTaskMoment(
          taskIds,
          momentId,
          Object.keys(options).length ? options : undefined
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  taskIds,
                  momentId,
                  ...(cardId !== undefined ? { cardId } : {}),
                  changedTaskIds: answer?.changedTaskIds ?? [],
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error: unknown) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    "moment_card",
    {
      description:
        "Fork: places, folds, unfolds or removes a card of a moment on a day, as the app's card menus do, in ONE change each. action \"place\" puts an empty card of the moment at the top of the unfiled rows (or of the divider sectionId, a section of Today), or right after the task afterTaskId, and returns its cardId. \"fold\", \"unfold\" and \"remove\" take the card's cardId (\"default\" is a card too, for fold and unfold); remove is refused for a card that holds tasks. day is YYYY-MM-DD. Refused, with nothing changed: an id that is not a moment, a bad day, a missing or unknown cardId, an unknown section or afterTaskId. Needs the bridge plugin 1.0.21 and a build of the fork with the day-view-meta-category-b2 feature (PluginAPI.momentCard). To do it and confirm it took, use sp.py moment_card.",
      inputSchema: {
        action: z.enum(["place", "fold", "unfold", "remove"]).describe("What to do with the card"),
        momentId: z.string().min(1).describe("The moment (full id of a tag with isMoment true)"),
        day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("The day, YYYY-MM-DD"),
        cardId: z.string().min(1).optional().describe("The card, for fold, unfold and remove (not for place)"),
        sectionId: z.string().min(1).optional().describe("place only: the Today divider (section id) the card goes in"),
        afterTaskId: z.string().min(1).optional().describe("place only: the task the card goes right after"),
      },
    },
    async ({ action, momentId, day, cardId, sectionId, afterTaskId }) => {
      try {
        const answer = await client.momentCard({
          action,
          momentId,
          day,
          ...(cardId !== undefined ? { cardId } : {}),
          ...(sectionId !== undefined ? { sectionId } : {}),
          ...(afterTaskId !== undefined ? { afterTaskId } : {}),
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  action,
                  momentId,
                  day,
                  ...(action === "place" ? { cardId: answer?.cardId } : { cardId }),
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error: unknown) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    "set_task_day_anchor",
    {
      description:
        "Fork: draws tasks right under another task of their day in the day views (Today, the planner days, Schedule Overview), as the app's «Show in the day under…» does, or takes the link off, in ONE change. The tasks keep their project and parent; the link is the task's dayAnchorId (read it with list_tasks/get_task). anchorId is the task to draw them under (full id), null takes the link off. All or nothing: refused, with nothing changed and each task named with its reason, are an empty list, an unknown task or anchor, a task that is not on the anchor's day or has no day, a relative of the anchor, a task already under another task or with tasks under it, and an anchor that is done or itself under another task. Returns the ids that changed (changedTaskIds). Needs the bridge plugin 1.0.22 and a build of the fork with the day-view-meta-category feature (PluginAPI.setTaskDayAnchor). To set it and confirm it took, use sp.py set_task_day_anchor, which reads the tasks back.",
      inputSchema: {
        taskIds: z.array(z.string().min(1)).min(1).describe("The tasks to change (full ids)"),
        anchorId: z
          .string()
          .min(1)
          .nullable()
          .describe("The task to draw them under (full id), or null to take the link off"),
      },
    },
    async ({ taskIds, anchorId }) => {
      try {
        const answer = await client.setTaskDayAnchor(taskIds, anchorId);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  taskIds,
                  anchorId,
                  changedTaskIds: answer?.changedTaskIds ?? [],
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error: unknown) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );
}
