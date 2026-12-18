import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SuperProductivityClient } from "../client/sp-client.js";

export function setupTagTools(server: McpServer, client: SuperProductivityClient) {
  server.registerTool(
    "list_tags",
    {
      description:
        "Lists all tags in Super Productivity. Returns count and array of tag objects. Each tag shows isHighlight (true when its tasks are colored and kept by the fork's Priorities only filter, false otherwise).",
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
                  // isHighlight is absent on a tag that never had the switch; show it as false.
                  tags: tags.map((tag) => ({ ...tag, isHighlight: !!tag.isHighlight })),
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
      description: "Creates a new tag for organizing and filtering tasks.",
      inputSchema: {
        title: z.string().describe("Tag title/name"),
        color: z.string().optional().describe("Tag color as hex code (e.g., '#ff5722')"),
        icon: z.string().optional().describe("Tag icon identifier"),
        isHighlight: z
          .boolean()
          .optional()
          .describe("Fork: true to color this tag's tasks and keep them in the Priorities only filter"),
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
        "Updates an existing tag's title, color, icon, highlight switch (isHighlight), step after a study session (workflowSteps) or task order (taskIds). To set the switch and confirm it took, use sp.py set_tag_highlight, which reads it back; to reorder Today, sp.py set_today_order.",
      inputSchema: {
        tagId: z.string().describe("Tag ID to update"),
        title: z.string().optional().describe("New tag title"),
        color: z.string().optional().describe("New tag color as hex code"),
        icon: z.string().optional().describe("New tag icon identifier"),
        isHighlight: z
          .boolean()
          .optional()
          .describe("Fork: true to color this tag's tasks and keep them in the Priorities only filter, false to turn it off"),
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
      description: "⚠️ Permanently deletes a tag. Tasks using this tag will have the tag reference removed.",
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
}
