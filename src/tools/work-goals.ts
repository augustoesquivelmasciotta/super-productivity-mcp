import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { restRequest } from '../client/rest-client.js';

// The fork's Today work goal counter (feature daily-work-goal): its presets, the mode it shows and each preset's
// weekly goal. The plugin bridge has no such calls, so they go to the app's own local REST API (/work-goals).
// The name, the daily goal and the selection of a preset are edited in the app.

const HOUR_MS = 60 * 60 * 1000;
const UNKNOWN_ROUTE = {
  unknownRoute: 'work goals need a Super Productivity Fork build with the weekly work goal',
};

const asText = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
});

const asError = (error: unknown) => ({
  content: [{ type: 'text' as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
});

const answer = async (request: () => Promise<object>) => {
  try {
    return asText({ success: true, ...(await request()) });
  } catch (error: unknown) {
    return asError(error);
  }
};

export function setupWorkGoalTools(server: McpServer) {
  server.registerTool(
    'get_work_goals',
    {
      description:
        "Fork: Today's work goal counter. Returns mode (presetId and period 'day' or 'week'; both null when the " +
        'counter shows Whole day), week (from and to, the current week) and presets: id, title, goal (today), ' +
        'value (done today), weekGoal, isWeekGoalAuto (true when the weekly goal is worked out from the habit, ' +
        'false when set by hand) and weekValue (done this week). Times are in milliseconds. Writes nothing. Goes ' +
        "through the app's local REST API, so the app must be running.",
      inputSchema: {},
    },
    async () => answer(() => restRequest<object>('GET', '/work-goals', undefined, UNKNOWN_ROUTE)),
  );

  server.registerTool(
    'set_work_goal_week_goal',
    {
      description:
        "Fork: set the weekly goal of a work goal preset, in hours, or null to go back to the automatic one (the " +
        "habit days' daily goals added up). Applies to the whole current week. Returns the preset as " +
        'get_work_goals shows it, with changed (false when it already had that value). Ids come from ' +
        "get_work_goals. Goes through the app's local REST API.",
      inputSchema: {
        id: z.string().min(1).describe('Preset id, from get_work_goals'),
        hours: z
          .number()
          .positive()
          .max(168)
          .nullable()
          .describe('Weekly goal in hours (30 or 37.5), or null for the automatic goal'),
      },
    },
    async ({ id, hours }) =>
      answer(() =>
        restRequest<object>(
          'PATCH',
          `/work-goals/presets/${encodeURIComponent(id)}`,
          { weekGoal: hours === null ? null : Math.round(hours * HOUR_MS) },
          UNKNOWN_ROUTE,
        ),
      ),
  );

  server.registerTool(
    'set_work_goal_mode',
    {
      description:
        "Fork: switch what Today's work goal counter shows on this Mac: a preset's day, a preset's week, or " +
        "Whole day (presetId null). Returns the mode with changed (false when it was already showing that). Goes " +
        "through the app's local REST API.",
      inputSchema: {
        presetId: z.string().min(1).nullable().describe('Preset id from get_work_goals, or null for Whole day'),
        period: z.enum(['day', 'week']).optional().describe("Default 'day'; ignored for Whole day"),
      },
    },
    async ({ presetId, period }) =>
      answer(() =>
        restRequest<object>(
          'PATCH',
          '/work-goals/mode',
          { presetId, ...(period !== undefined && { period }) },
          UNKNOWN_ROUTE,
        ),
      ),
  );
}
