import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { SuperProductivityClient } from '../client/sp-client.js';
import { assertPluginHasSections } from './sections.js';

// App settings of the SP fork. Today: "Tasks added from Today get no date" (add-task-no-default-today),
// Settings > Tasks. The fork's plugin API (getNoDefaultDateInToday / setNoDefaultDateInToday) reads and
// writes it with the same action the settings form uses. The plugin handlers arrived in MCP Bridge 1.0.14,
// so an older plugin is named in the error instead of letting the call wait out the socket timeout.

const MIN_PLUGIN_VERSION = '1.0.14';
const WHAT = 'the Today date tools';
// The "Priorities only" filter handlers arrived in MCP Bridge 1.0.16.
const MIN_PRIORITIES_PLUGIN_VERSION = '1.0.16';
const PRIORITIES_WHAT = 'the Priorities only tools';

const ok = (payload: Record<string, unknown>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ success: true, ...payload }, null, 2) }],
});

const fail = (error: unknown) => ({
  content: [
    {
      type: 'text' as const,
      text: `Error: ${error instanceof Error ? error.message : String(error)}`,
    },
  ],
  isError: true,
});

export function setupSettingTools(server: McpServer, client: SuperProductivityClient) {
  server.registerTool(
    'get_no_default_date_in_today',
    {
      description:
        "Reads the SP fork's switch \"Tasks added from Today get no date\" (Settings > Tasks): { enabled }. With it on, the add-task bar gives no date on the Today page and on the boards, and the day the view starts on on the Planner and Schedule pages. Changes nothing. Needs the SP fork app.",
      inputSchema: {},
    },
    async () => {
      try {
        assertPluginHasSections(client, MIN_PLUGIN_VERSION, WHAT);
        const result = await client.getNoDefaultDateInToday();
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'set_no_default_date_in_today',
    {
      description:
        "Turns the SP fork's switch \"Tasks added from Today get no date\" on or off, the same change its settings form makes. Returns { enabled, changed }, changed false when it already had that value. It only changes what the add-task bar fills in; it never touches existing tasks. Needs the SP fork app.",
      inputSchema: {
        enabled: z.boolean().describe('true to turn the switch on, false to turn it off'),
      },
    },
    async ({ enabled }) => {
      try {
        assertPluginHasSections(client, MIN_PLUGIN_VERSION, WHAT);
        const result = await client.setNoDefaultDateInToday(enabled);
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'get_priorities_only',
    {
      description:
        "Reads the SP fork's \"Priorities only\" filter, the star button in the work view's header: { enabled, isActive }. enabled is the switch the star shows (a choice of this device, not synced); isActive says whether it hides rows right now, which also needs at least one tag with \"Highlight tasks with this tag\" on (see list_tags, isHighlight). Changes nothing. Needs the SP fork app.",
      inputSchema: {},
    },
    async () => {
      try {
        assertPluginHasSections(client, MIN_PRIORITIES_PLUGIN_VERSION, PRIORITIES_WHAT);
        const result = await client.getPrioritiesOnly();
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'set_priorities_only',
    {
      description:
        "Turns the SP fork's \"Priorities only\" filter on or off, as a click on the star in the work view's header does. Returns { enabled, isActive, changed }, changed false when it already had that value. It only changes what the work view's lists show on this device (the other tasks are hidden, never moved or changed). Needs the SP fork app.",
      inputSchema: {
        enabled: z.boolean().describe('true to turn the filter on, false to turn it off'),
      },
    },
    async ({ enabled }) => {
      try {
        assertPluginHasSections(client, MIN_PRIORITIES_PLUGIN_VERSION, PRIORITIES_WHAT);
        const result = await client.setPrioritiesOnly(enabled);
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );
}
