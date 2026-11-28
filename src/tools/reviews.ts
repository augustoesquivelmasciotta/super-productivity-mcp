import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { SpReviewKindReading, SuperProductivityClient } from '../client/sp-client.js';
import { assertPluginHasSections } from './sections.js';

// Review kinds (earned-autonomy): which kinds of review item no longer need the user's review. The SP
// fork's plugin API does the work in the desktop app's agent tracker (recordReviewOutcome / getReviewKind /
// listReviewKinds / untrustReviewKind); these tools pass the arguments through and answer with what SP
// holds. The API refuses a malformed input with a plain message naming the field, so nothing here repeats
// its rules and the message reaches the caller as it is. The plugin handlers arrived in MCP Bridge 1.0.12,
// so an older plugin is named in the error instead of letting the call wait out the socket timeout.

const MIN_PLUGIN_VERSION = '1.0.12';
const WHAT = 'review kinds';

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

const kindField = z
  .string()
  .describe(
    "The kind's name as the review batch sends it (1 to 64 characters of a-z, 0-9 and -, e.g. infra-plan). One leading review: is accepted",
  );

export function setupReviewTools(server: McpServer, client: SuperProductivityClient) {
  server.registerTool(
    'record_review_outcome',
    {
      description:
        "Records how one reviewed item went (accepted as proposed, edited, or rejected) and re-evaluates the trust of its kind. A kind earns trust at 90% clean over 14 days with at least 10 items (edited counts half); a rejected item ends it at once. Recording the same itemId again replaces its earlier outcome (replaced: true), so a replay is safe. Returns the kind's reading: trusted, clean, total, windowDays, rate, reason. Needs the desktop SP fork app.",
      inputSchema: {
        kind: kindField,
        outcome: z.enum(['accepted', 'edited', 'rejected']).describe('accepted = approved as proposed; edited = approved with changes; rejected = a no'),
        itemId: z.string().describe('The item: rb- followed by 12 lowercase hex characters'),
        at: z.string().describe('When the item was reviewed, ISO 8601 (a time in the future is taken as now)'),
      },
    },
    async ({ kind, outcome, itemId, at }) => {
      try {
        assertPluginHasSections(client, MIN_PLUGIN_VERSION, WHAT);
        const result = await client.recordReviewOutcome({ kind, outcome, itemId, at });
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'get_review_kind',
    {
      description:
        "How a review kind stands: trusted, clean (accepted + half of edited, over the last 14 days or since trust last ended), total (items counted), windowDays, rate, reason in one line, and countingFrom while a rejection or Take trust away narrows the window. A kind SP has not seen reads as trusted false with total 0, never as an error. Changes nothing.",
      inputSchema: { kind: kindField },
    },
    async ({ kind }) => {
      try {
        assertPluginHasSections(client, MIN_PLUGIN_VERSION, WHAT);
        const result = await client.getReviewKind(kind);
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'list_review_kinds',
    {
      description:
        "Lists every review kind SP has seen, trusted first and then by name, each as get_review_kind reads it. This is what the Review kinds dialog on the Agents page shows.",
      inputSchema: {},
    },
    async () => {
      try {
        assertPluginHasSections(client, MIN_PLUGIN_VERSION, WHAT);
        const kinds = (await client.listReviewKinds()) as SpReviewKindReading[];
        return ok({ count: kinds.length, kinds });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'untrust_review_kind',
    {
      description:
        "Takes trust away from a review kind at once, as the dialog's Take trust away button does (the kind earns it back with 10 clean items from now). changed is false when the kind was not trusted. There is no tool that grants trust: a kind earns it from outcomes.",
      inputSchema: { kind: kindField },
    },
    async ({ kind }) => {
      try {
        assertPluginHasSections(client, MIN_PLUGIN_VERSION, WHAT);
        const result = await client.untrustReviewKind(kind);
        return ok({ ...result });
      } catch (error: unknown) {
        return fail(error);
      }
    },
  );
}
