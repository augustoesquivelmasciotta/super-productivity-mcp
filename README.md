# Super Productivity MCP

[MCP](https://modelcontextprotocol.io/) server that connects **[Super Productivity](https://super-productivity.com/)** to external tools via **Streamable HTTP**, using an in-app **MCP Bridge** plugin and **Socket.IO**.

This repository is an **independent community bridge**, not the official Super Productivity app. The maintainers of **super-productivity-mcp** are **not** the owners or core team of Super Productivity. For the app itself, see the [project website](https://super-productivity.com/) and the upstream source at [github.com/super-productivity/super-productivity](https://github.com/super-productivity/super-productivity).

## Features

- Task and project operations (list, create, update, delete, batch, reorder, duplicate, …)
- Tags, counters, UI helpers, persisted plugin data, optional action dispatch (restricted)
- Runs beside Super Productivity; data remains in the app

## Requirements

- **Node.js** 18+
- **[Super Productivity](https://super-productivity.com/)** 14+ (plugin API; [upstream repo](https://github.com/super-productivity/super-productivity))
- Plugin files from `mcp-bridge-plugin/` installed into the app’s plugin directory

## Documentation

| Doc | Description |
|-----|-------------|
| [docs/HEADLESS_VPS_SETUP.md](docs/HEADLESS_VPS_SETUP.md) | **Complete headless VPS setup** with Xvfb, systemd, and profile sync (recommended for production) |
| [docs/INSTALL.md](docs/INSTALL.md) | Super Productivity + plugin install (manual, local machine) |
| [docs/MCP_SERVER.md](docs/MCP_SERVER.md) | Build, run, ports, Socket.IO configuration |
| [docs/SYSTEMD.md](docs/SYSTEMD.md) | Example systemd units (reference; see HEADLESS_VPS_SETUP.md for full instructions) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Data flow and architecture diagram |
| [docs/CLIENTS.md](docs/CLIENTS.md) | Cursor and generic MCP clients |
| [docs/OPENCLAW.md](docs/OPENCLAW.md) | OpenClaw `streamable-http` setup |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Common issues and solutions |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Build, Git, PR notes |
| [SECURITY.md](SECURITY.md) | Vulnerability reporting |

## Quick start

```bash
npm ci
npm run build
npm start          # listens on 127.0.0.1:3000 by default
# or: PORT=3996 npm start
```

Install the plugin (see [docs/INSTALL.md](docs/INSTALL.md)), ensure `plugin-logic.js` points at the same port and host as the server (the plugin defaults to `http://127.0.0.1:3996`; use `MCP_HOST=0.0.0.0` for Docker or LAN-only setups — see [docs/MCP_SERVER.md](docs/MCP_SERVER.md)), then start Super Productivity. The server log shows `Super Productivity plugin connected:` when the bridge attaches.

### For headless VPS deployments ⭐

**Do not skip the [HEADLESS_VPS_SETUP.md](docs/HEADLESS_VPS_SETUP.md) guide.** It covers the complete, tested workflow for deploying on a headless Linux VPS:

- Installing Xvfb (virtual display)
- Creating systemd units for Xvfb, MCP Server, and Super Productivity
- **Syncing the plugin enabled state** from your local machine (required, because there’s no way to enable plugins on a headless session)
- Verifying the setup and troubleshooting common issues

### Plugin ZIP, enabling on a machine with a display, and a headless VPS

You **must** enable the plugin on a machine **with a normal display and GUI** first, because Super Productivity has no CLI option to enable plugins.

1. **On your local machine:**
   - Install the plugin: zip `mcp-bridge-plugin/` with `manifest.json` at the archive root (`npm run plugin:zip` does this)
   - Install via **Settings → Plugins → Install from file**
   - Enable it under **Settings → Plugins → MCP Bridge**

2. **After enabling**, plugin files and settings live under the Super Productivity profile (e.g. `~/.config/superProductivity/` on Linux).

3. **Sync to the VPS:**
   - If you use **Super Productivity’s own sync** (WebDAV / Nextcloud / etc.), the same profile—including the plugin folder and enabled state—can propagate to another machine.
   - **Or**, copy the configuration tree to the server after enabling on the GUI machine (see [HEADLESS_VPS_SETUP.md](docs/HEADLESS_VPS_SETUP.md) Step 3).
   - A **VPS running Super Productivity on Xvfb** can then end up with the plugin **already present and enabled**.

## MCP URL

```
http://localhost:<PORT>/mcp
```

## Tools (overview)

Task tools include `list_tasks`, `create_task`, `update_task`, `duplicate_task`, `delete_task`, `complete_task`, `batch_update_tasks`, `reorder_tasks`, and scheduling-related fields where the app supports them. There are also project, tag, counter, UI, data, and productivity-helper tools. Inspect the running server with your MCP client’s tool list for the authoritative set.

The sidebar’s project folders (`list_folders`, `create_folder`, `rename_folder`, `move_project_to_folder`) do not go through the plugin: they call the local REST API of Super Productivity Fork (v20.3.2-12 or later), which must be running. `SP_REST_URL` (default `http://127.0.0.1:3876`) and `SP_REST_TOKEN_FILE` (default the fork’s `local-rest-api-token` under `~/Library/Application Support/superProductivityFork/`) override where.

A task’s attachments and document chips (`list_task_attachments`, `unlink_doc_chip`) go through the same local REST API and the same two variables, so the app must be running. `list_task_attachments {taskId}` lists a live task’s or subtask’s attachments with `isDocChip` and, for a document chip, its record (`turn`, `isMissing`, `failure`, `flow`, `related`). `unlink_doc_chip {taskId, attachmentId}` does what the chip menu’s Unlink does (the tracker’s record is dropped and the one attachment is removed, synced like any attachment edit) and only for a document chip: a plain link, file or image attachment, another task’s attachment and an archived task are refused with nothing changed. The unlink is read back with the list and fails if the attachment is still there.

`create_task_repeat_cfg` and `update_task_repeat_cfg` take `skipNonWorkingDays` (SP fork builds with «Skip weekends and holidays»): no copy on weekends, Argentine national holidays or bridge days, and skipped copies are not moved; `get_task_repeat_cfgs` shows it.

`update_task_repeat_cfg` also takes `projectId` (SP fork builds that accept it): it moves the config to that project, which must exist and not be archived (`INBOX_PROJECT` is the Inbox). Tasks already created stay where they are and the next one is created there. `create_task_repeat_cfg` does not take it.

`move_task_to_location {taskId, projectId?, sectionId?, parentTaskId?}` does what the app’s “Move to project” menu does and goes through the same local REST API (`POST /tasks/:id/move`), so the app must be running. Give exactly one place: `parentTaskId` (the first child of that task, in any project), or `projectId` (the top of the project’s list of tasks in no section) with an optional `sectionId` (the top of that section or sub-section). The task keeps its subtasks; a subtask given a project or section is first taken out of its parent. What the menu refuses is refused here with nothing changed (a branch holding a title moved to the Inbox, a repeating or issue-linked task moved under a task, a task moved into its own branch); a task already in that place answers `moved: false`. `move_task_to_section` is unchanged and still places at the end of a section.

`undo_task_move {taskId}` takes back the last nest or un-nest of that task, made in the app or by the call above, while the app stays open (`POST /tasks/:id/undo-move`, Super Productivity Fork with drag-nest-everywhere). With nothing to take back it is an error and nothing changes.

`move_section {sectionId, parentSectionId, afterSectionId?}` does what dragging a section header does, in a project or in Today, and goes through the same local REST API (`POST /sections/:id/move`), so the app must be running. `parentSectionId` is the new parent section, or `null` for the top level; `afterSectionId` is a sibling to sit right after, `null` to go first, and left out to go last. The sub-sections and tasks go with it. What the app refuses is refused here with nothing changed (a section into itself or one of its sub-sections, a parent from another list (another project, or Today for a project’s section and the other way round), an anchor that is not a new sibling: HTTP 409; an unknown section, parent or anchor: 404); a section already in that place answers `moved: false`. It needs a Super Productivity Fork build with the section-drag-nesting feature.

Only on working days (fork feature `working-days-only`): `list_projects` and `list_tags` show `isWorkingDaysOnly` on every project and tag (false when absent), and `create_project`, `update_project`, `create_tag` and `update_tag` take it. On a Saturday, a Sunday or an Argentine national holiday the tasks of a switched project or tag stay out of Today, the Planner and the Schedule; nothing is moved. For folders, `list_folders` shows `isWorkingDaysOnly`, `create_folder` takes it and `set_folder_working_days_only {folderId, isWorkingDaysOnly}` sets it and reads it back (a switched folder holds back everything inside it, at any depth). `get_working_day {date?}` answers `isWorkingDay`, `reason` (`weekend`, `holiday`, `bridge` or null) and the span the holiday table covers; no date means today. The folder tools and `get_working_day` call the app's local REST API (a fork build with the feature); the project and tag fields go through the bridge plugin's existing update calls, so no plugin change is needed.

Work goals (fork feature `daily-work-goal`): `get_work_goals` reads Today's work goal counter (the mode, the current week, and every preset with today's and the week's time against their goals, in milliseconds), `set_work_goal_week_goal {id, hours | null}` sets a preset's weekly goal (null for the automatic one) and `set_work_goal_mode {presetId | null, period?}` switches the counter between a preset's day, its week and Whole day. All three call the app's local REST API (a fork build with the feature).

Moments of the day (fork feature `day-view-meta-category`): `list_tags` shows `isMoment` on every tag (false when absent), and `create_tag` and `update_tag` take `isMoment` to make a tag a moment or an ordinary tag again. `set_task_moment {taskIds, momentId}` gives tasks a moment, replaces it, or removes it (`momentId: null`) in one change, as the app’s Moment menu does; it answers `changedTaskIds`, the ids that actually changed (a task already in that moment is left alone). The app refuses, with nothing changed, an empty list, an unknown task, or an id that is not a moment. It goes through the bridge plugin (`PluginAPI.setTaskMoment`), so it needs the plugin 1.0.20 and a fork build with the feature; on an older build it answers at once with an error naming the missing method.

Moment cards (fork feature `day-view-meta-category-b2`): `set_task_moment` also takes `cardId` (a card of that moment on the tasks’ day; `default` is always valid) or `newCard: true` (the tasks go together into a new card), never both and never with `momentId: null`; the tasks must all be on one day, and the app refuses a card the moment does not have on that day. `moment_card {action, momentId, day, cardId?, sectionId?, afterTaskId?}` places (`action: "place"`, answers the new `cardId`; at the top of the unfiled rows, of the Today divider `sectionId`, or right after `afterTaskId`), folds, unfolds or removes (`remove` is refused for a card that holds tasks) a card on a day (`YYYY-MM-DD`), one change each. Both go through the bridge plugin (`PluginAPI.setTaskMoment` with options, `PluginAPI.momentCard`), so they need the plugin 1.0.21 and a fork build with the feature; on an older build they answer at once with an error naming the missing method. The new card’s id of `newCard` is read back as `momentCardId` on the tasks (`list_tasks`).

The day from outside (fork feature `day-view-meta-category-b5`): `get_day {day}` (`today` by default) answers a day as the app draws it, with its dividers, moment blocks and what is nested in them. `set_day_order {day, taskIds, sectionId?, afterTaskId?, momentId?, cardId?}` puts tasks in order in that day, a divider or a block, and `set_task_moment_parent {taskIds, parentTaskId}` nests tasks under another one inside their block (`null` takes it off). Each write is one change or a refusal with nothing changed. They go through the bridge plugin (`PluginAPI.getDay`, `setDayOrder`, `setTaskMomentParent`), so they need this plugin and a fork build with the feature; on an older build they answer at once with an error naming the missing method.

## npm scripts

| Script | Purpose |
|--------|---------|
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run MCP server (`node dist/index.js start`) |
| `npm run dev` | Watch mode server reload (`tsx watch … start`) |
| `npm run connect` | CLI: attach socket client (see [docs/MCP_SERVER.md](docs/MCP_SERVER.md)) |
| `npm run test:moments` | Unit tests of the moment tools and of the plugin's `tasks:setMoment` and `moments:card` handlers (fakes, no app) |
| `npm run cli:projects` / `cli:tasks` / `cli:tags` | CLI: dump lists (server + plugin must be up) |
| `npm run cli -- --help` | List all CLI subcommands |
| `npm run docker:build` / `docker:run` | Build and run the container image |
| `npm run docker:restart` | `compose down` + `up -d --build` + logs (see [.env.example](.env.example) `MCP_DOCKER_COMPOSE_DIR`) |
| `npm run plugin:zip` | Zip runtime plugin files to `mcp-bridge-plugin.zip` (for install or sync) |

## Development

```bash
npm run dev
```

## Docker

The image sets `MCP_HOST=0.0.0.0` so the server accepts connections from outside the container (for example published ports).

```bash
npm run docker:build
npm run docker:run
```

Redeploy from a compose file (optional `MCP_DOCKER_COMPOSE_DIR` in `.env`): `npm run docker:restart`.

Optional: tag and push the image to a registry you control (`docker tag`, `docker push`, `docker login`).

Compose outside the clone (personal paths off the public repo): see [docs/MCP_SERVER.md](docs/MCP_SERVER.md) (section *Docker Compose (optional)*).

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## CLI

After `npm run build`, run `node dist/index.js start` or `npm start`. The [package.json](package.json) `bin` field also allows `npm link` from a clone so `super-productivity-mcp` is on your `PATH`.

## License

ISC — see [LICENSE](LICENSE). This project builds on ideas and code from the Super Productivity ecosystem; respect upstream licenses when redistributing.

## Attribution

- **Super Productivity** (the desktop/web app): [super-productivity.com](https://super-productivity.com/) · [super-productivity/super-productivity](https://github.com/super-productivity/super-productivity) (MIT). This MCP server is a separate, community-maintained project and is not the official Super Productivity product or team.
- **Prior art / inspiration:** community work around [rochadelon/super-productivity-mcp](https://github.com/rochadelon/super-productivity-mcp).
