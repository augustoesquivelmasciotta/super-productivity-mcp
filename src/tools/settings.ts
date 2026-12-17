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
// The "Highlighted only" filter handlers (first named "Priorities only") arrived in MCP Bridge 1.0.16.
const MIN_PRIORITIES_PLUGIN_VERSION = '1.0.16';
// The "Show sections even when sorted" switch handlers arrived in MCP Bridge 1.0.17.
const MIN_SECTIONS_WITH_SORT_PLUGIN_VERSION = '1.0.17';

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

  // The star in the work view's header reads "Highlighted only" (it filters the lists down to the
  // tasks with a highlighted tag or a priority). It was called "Priorities only" until plugin API
  // names changed in the app; the old tool names stay as aliases for scripts that already call them.
  const stateText =
    "{ enabled, isActive }. enabled is the switch the star shows (a choice of this device, not synced); isActive says whether it hides rows right now, which also needs at least one tag with \"Highlight tasks with this tag\" on (see list_tags, isHighlight)";
  const setText =
    "as a click on the star in the work view's header does. Returns { enabled, isActive, changed }, changed false when it already had that value. It only changes what the work view's lists show on this device (the other tasks are hidden, never moved or changed)";

  for (const [getName, setName, label, aliasOf] of [
    ['get_highlighted_only', 'set_highlighted_only', 'Highlighted only', null],
    ['get_priorities_only', 'set_priorities_only', 'Priorities only', 'highlighted_only'],
  ] as const) {
    const what = `the ${label} tools`;
    const alias = (name: string): string => (aliasOf ? ` Alias of ${name.replace('priorities_only', aliasOf)}, the old name.` : '');
    server.registerTool(
      getName,
      {
        description: `Reads the SP fork's "Highlighted only" filter, the star button in the work view's header: ${stateText}. Changes nothing. Needs the SP fork app.${alias(getName)}`,
        inputSchema: {},
      },
      async () => {
        try {
          assertPluginHasSections(client, MIN_PRIORITIES_PLUGIN_VERSION, what);
          const result = await client.getPrioritiesOnly();
          return ok({ ...result });
        } catch (error: unknown) {
          return fail(error);
        }
      },
    );

    server.registerTool(
      setName,
      {
        description: `Turns the SP fork's "Highlighted only" filter on or off, ${setText}. Needs the SP fork app.${alias(setName)}`,
        inputSchema: {
          enabled: z.boolean().describe('true to turn the filter on, false to turn it off'),
        },
      },
      async ({ enabled }) => {
        try {
          assertPluginHasSections(client, MIN_PRIORITIES_PLUGIN_VERSION, what);
          const result = await client.setPrioritiesOnly(enabled);
          return ok({ ...result });
        } catch (error: unknown) {
          return fail(error);
        }
      },
    );
  }

  // The entry under "Sort" in the work view's filter/group/sort menu (sections-with-sort). Its own
  // plugin handlers, so an older plugin is named in the error instead of waiting out the socket.
  const sectionsWithSortWhat = 'the sections-with-sort tools';

  server.registerTool(
    'get_sections_with_sort',
    {
      description:
        'Reads the SP fork\'s switch "Show sections even when sorted", the entry under Sort in the work view\'s filter/group/sort menu: { enabled }. With it on (the default), a project\'s and Today\'s sections and sub-sections stay while a sort is active and the sort orders the tasks inside each section; with it off, a sort replaces the sections with one flat sorted list, as upstream does. A grouping always replaces the sections, and so does a filter, whatever this says. A choice of this device (not synced). Changes nothing. Needs the SP fork app.',
      inputSchema: {},
    },
    async () => {
      try {
        assertPluginHasSections(client, MIN_SECTIONS_WITH_SORT_PLUGIN_VERSION, sectionsWithSortWhat);
        const result = await client.getSectionsWithSort();
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'set_sections_with_sort',
    {
      description:
        'Turns the SP fork\'s switch "Show sections even when sorted" on or off, the same change its menu entry makes. Returns { enabled, changed }, changed false when it already had that value. It only changes how the work view draws a sorted list on this device; no task or section is touched. Needs the SP fork app.',
      inputSchema: {
        enabled: z.boolean().describe('true to keep the sections while sorted, false for the flat sorted list'),
      },
    },
    async ({ enabled }) => {
      try {
        assertPluginHasSections(client, MIN_SECTIONS_WITH_SORT_PLUGIN_VERSION, sectionsWithSortWhat);
        const result = await client.setSectionsWithSort(enabled);
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );
}
