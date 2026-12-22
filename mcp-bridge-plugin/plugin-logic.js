(function () {
  function ts() {
    return new Date().toISOString();
  }

  function log(level, message, extra) {
    var prefix = "[MCP Bridge " + ts() + "]";
    if (extra === undefined) {
      console[level](prefix + " " + message);
      return;
    }
    console[level](prefix + " " + message, extra);
  }

  log("log", "Loading plugin logic...");

  function initPlugin(api) {
    log("log", "Initializing with API...");

    // Connect to the MCP server (same host; PORT must match server, e.g. 3996)
    var socket = io("http://127.0.0.1:3996", {
      reconnectionDelayMax: 10000,
      transports: ["websocket", "polling"],
      upgrade: true,
      timeout: 120000,
      transportOptions: {
        polling: {
          requestTimeout: 120000,
        },
      },
    });

    function currentTransport() {
      return socket.io && socket.io.engine && socket.io.engine.transport
        ? socket.io.engine.transport.name
        : "unknown";
    }

    socket.on("connect", function () {
      log(
        "log",
        "Connected to MCP Server socketId=" + socket.id + " transport=" + currentTransport(),
      );
      // Heartbeat: emit version stamp on connect. Server logs this so we can
      // always tell which plugin code is actually running. Cheap; do not remove.
      socket.emit("event:debug:startup", { version: "1.0.24", socketId: socket.id });
    });

    socket.on("disconnect", function (reason, details) {
      log(
        "warn",
        "Disconnected from MCP Server reason=" + reason + " transport=" + currentTransport(),
        details,
      );
    });

    socket.on("connect_error", function (err) {
      log("error", "Connection error", {
        message: err && err.message,
        description: err && err.description,
        context: err && err.context,
        transport: currentTransport(),
      });
    });

    socket.io.on("open", function () {
      log("log", "Socket.IO manager open transport=" + currentTransport());
    });

    socket.io.on("close", function (reason, details) {
      log("warn", "Socket.IO manager close reason=" + reason, details);
    });

    socket.io.on("error", function (err) {
      log("error", "Socket.IO manager error", err);
    });

    socket.io.on("reconnect_attempt", function (attempt) {
      log("warn", "Socket.IO reconnect attempt=" + attempt + " transport=" + currentTransport());
    });

    socket.io.on("reconnect", function (attempt) {
      log("log", "Socket.IO reconnected after attempts=" + attempt + " transport=" + currentTransport());
    });

    socket.io.on("reconnect_error", function (err) {
      log("error", "Socket.IO reconnect error", err);
    });

    socket.io.on("reconnect_failed", function () {
      log("error", "Socket.IO reconnect failed");
    });

    if (socket.io.engine) {
      socket.io.engine.on("upgrade", function () {
        log("log", "Engine transport upgraded transport=" + currentTransport());
      });

      socket.io.engine.on("upgradeError", function (err) {
        log("error", "Engine transport upgrade error", err);
      });

      socket.io.engine.on("close", function (reason) {
        log("warn", "Engine close reason=" + reason + " transport=" + currentTransport());
      });

      socket.io.engine.on("error", function (err) {
        log("error", "Engine error", err);
      });
    }

    // --- Command Handlers (Server -> Plugin) ---

    socket.on("tasks:get", function (data, callback) {
      api.getTasks()
        .then(function (tasks) { callback(tasks); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tasks:getCurrent", function (data, callback) {
      api.getCurrentContextTasks()
        .then(function (tasks) { callback(tasks); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tasks:getArchived", function (data, callback) {
      var fn = api.getArchivedTasks;
      if (typeof fn !== "function") {
        callback({ error: "getArchivedTasks is not available on this Super Productivity version" });
        return;
      }
      fn.call(api)
        .then(function (tasks) { callback(tasks); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tasks:create", function (taskData, callback) {
      var postCreateUpdates = {};
      if (taskData.tagIds !== undefined) postCreateUpdates.tagIds = taskData.tagIds;
      if (taskData.dueWithTime !== undefined) postCreateUpdates.dueWithTime = taskData.dueWithTime;
      if (taskData.remindAt !== undefined) postCreateUpdates.remindAt = taskData.remindAt;

      // Strip fields api.addTask ignores/mishandles — apply via updateTask instead
      var addTaskData = {};
      Object.keys(taskData).forEach(function (k) {
        if (k !== "tagIds" && k !== "dueWithTime" && k !== "remindAt") {
          addTaskData[k] = taskData[k];
        }
      });

      log("log", "tasks:create postCreateUpdates=" + JSON.stringify(postCreateUpdates));

      api.addTask(addTaskData)
        .then(function (taskId) {
          log("log", "addTask resolved taskId=" + taskId);
          if (Object.keys(postCreateUpdates).length === 0) {
            return Promise.resolve(taskId);
          }
          // Delay 200ms so SP commits the new task to its NgRx store
          // before updateTask is dispatched (race condition otherwise)
          return new Promise(function (resolve, reject) {
            setTimeout(function () {
              api.updateTask(taskId, postCreateUpdates)
                .then(function (updateResult) {
                  log("log", "updateTask resolved taskId=" + taskId + " result=" + JSON.stringify(updateResult));
                  resolve(taskId);
                })
                .catch(reject);
            }, 200);
          });
        })
        .then(function (taskId) { callback(taskId); })
        .catch(function (err) {
          log("error", "tasks:create error: " + (err && (err.message || String(err))));
          callback({ error: err.message || String(err) });
        });
    });

    socket.on("tasks:update", function (data, callback) {
      log("log", "tasks:update taskId=" + data.taskId + " updates=" + JSON.stringify(data.updates));
      api.updateTask(data.taskId, data.updates)
        .then(function (result) {
          log("log", "tasks:update resolved taskId=" + data.taskId + " result=" + JSON.stringify(result));
          callback({ success: true });
        })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tasks:delete", function (data, callback) {
      api.deleteTask(data.taskId)
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tasks:batch", function (data, callback) {
      // batchUpdateForProject expects the full request { projectId, operations } from the MCP server.
      api.batchUpdateForProject(data)
        .then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tasks:reorder", function (data, callback) {
      var fn = api.reorderTasks;
      if (typeof fn !== "function") {
        callback({ error: "reorderTasks is not available on this Super Productivity version" });
        return;
      }
      fn.call(api, data.taskIds, data.contextId, data.contextType)
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("projects:get", function (data, callback) {
      api.getAllProjects()
        .then(function (projects) { callback(projects); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("projects:create", function (projectData, callback) {
      api.addProject(projectData)
        .then(function (projectId) { callback(projectId); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("projects:update", function (data, callback) {
      api.updateProject(data.projectId, data.updates)
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tags:get", function (data, callback) {
      api.getAllTags()
        .then(function (tags) { callback(tags); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tags:create", function (tagData, callback) {
      api.addTag(tagData)
        .then(function (tagId) { callback(tagId); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tags:update", function (data, callback) {
      api.updateTag(data.tagId, data.updates)
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("tags:delete", function (data, callback) {
      // A host with no PluginAPI.deleteTag would throw here and leave the call unanswered
      // (the server then times out after 10 s), so answer at once and call it inside the chain.
      if (typeof api.deleteTag !== "function") {
        callback({ error: "This build of Super Productivity Fork has no PluginAPI.deleteTag; install a newer build." });
        return;
      }
      Promise.resolve()
        .then(function () { return api.deleteTag(data.tagId); })
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    // The day calls of the fork (day-view-meta-category B5). Same guard as tasks:setMoment: a host
    // without the method answers at once instead of timing out.
    function callFork(name, callback, run) {
      if (typeof api[name] !== "function") {
        callback({ error: "This build of Super Productivity Fork has no PluginAPI." + name + "; install a newer build." });
        return;
      }
      Promise.resolve()
        .then(run)
        .then(callback)
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    }

    socket.on("days:get", function (data, callback) {
      callFork("getDay", callback, function () { return api.getDay(data.day); });
    });

    socket.on("days:setOrder", function (data, callback) {
      callFork("setDayOrder", callback, function () {
        return api.setDayOrder(data.day, data.taskIds, data.options);
      });
    });

    socket.on("tasks:setMomentParent", function (data, callback) {
      callFork("setTaskMomentParent", callback, function () {
        return api.setTaskMomentParent(data.taskIds, data.parentTaskId).then(function (changed) {
          // The same answer as REST's POST /tasks/moment-parent.
          return { success: true, taskIds: data.taskIds, parentTaskId: data.parentTaskId, changedTaskIds: changed };
        });
      });
    });

    socket.on("tasks:setMoment", function (data, callback) {
      // Same guard as tags:delete: a host with no PluginAPI.setTaskMoment answers at once instead of timing out.
      if (typeof api.setTaskMoment !== "function") {
        callback({ error: "This build of Super Productivity Fork has no PluginAPI.setTaskMoment; install a newer build." });
        return;
      }
      Promise.resolve()
        .then(function () {
          var momentId = data.momentId === undefined ? null : data.momentId;
          // Without a card the call is B1's, with two arguments (an older host takes no third).
          if (data.cardId === undefined && data.newCard === undefined) return api.setTaskMoment(data.taskIds, momentId);
          var options = {};
          if (data.cardId !== undefined) options.cardId = data.cardId;
          if (data.newCard !== undefined) options.newCard = data.newCard;
          return api.setTaskMoment(data.taskIds, momentId, options).then(function (changed) {
            // The host returns the changed ids only; a new card's id is read back from the first task.
            if (data.cardId !== undefined) return { changed: changed, cardId: data.cardId };
            return api.getTasks().then(function (tasks) {
              var first = tasks.filter(function (task) { return task.id === data.taskIds[0]; })[0];
              return { changed: changed, cardId: first && first.momentCardId };
            });
          });
        })
        .then(function (result) {
          if (Array.isArray(result)) return callback({ success: true, changedTaskIds: result });
          var answer = { success: true, changedTaskIds: result.changed };
          if (result.cardId) answer.cardId = result.cardId;
          callback(answer);
        })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("moments:card", function (data, callback) {
      // Same guard: a host with no PluginAPI.momentCard answers at once instead of timing out.
      if (typeof api.momentCard !== "function") {
        callback({ error: "This build of Super Productivity Fork has no PluginAPI.momentCard; install a newer build." });
        return;
      }
      Promise.resolve()
        .then(function () { return api.momentCard(data); })
        .then(function (result) { callback({ success: true, cardId: result && result.cardId }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("ui:notify", function (config, callback) {
      api.showNotification(config.message, config.type || "INFO", config.duration)
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("ui:showSnack", function (config, callback) {
      var msg = config.msg != null ? config.msg : config.message;
      api.showSnack(msg, config.type || "INFO")
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("ui:openDialog", function (config, callback) {
      api.showDialog(config)
        .then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    // Counters
    socket.on("counters:get", function (data, callback) {
      api.getAllCounters()
        .then(function (counters) { callback(counters); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("counter:get", function (data, callback) {
      api.getCounter(data.id)
        .then(function (counter) { callback(counter); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("counter:set", function (data, callback) {
      api.setCounter(data.id, data.value)
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("counter:increment", function (data, callback) {
      var p = data.incrementBy !== undefined && data.incrementBy !== null
        ? api.incrementCounter(data.id, data.incrementBy)
        : api.incrementCounter(data.id);
      p.then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("counter:decrement", function (data, callback) {
      var p = data.decrementBy !== undefined && data.decrementBy !== null
        ? api.decrementCounter(data.id, data.decrementBy)
        : api.decrementCounter(data.id);
      p.then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("counter:delete", function (data, callback) {
      api.deleteCounter(data.id)
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    // Persisted Data
    socket.on("persisted-data:load", function (data, callback) {
      api.getPersistedData(data.key)
        .then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    socket.on("persisted-data:save", function (data, callback) {
      api.setPersistedData(data.key, data.data)
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    // Misc
    socket.on("config:get", function (data, callback) {
      api.getConfig()
        .then(function (config) { callback(config); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    // Dispatch fix (1.0.15). PluginAPI.dispatchAction takes ONE object, {type, ...props}, and returns
    // nothing (it throws at once when SP's plugin whitelist refuses the type).
    // The old handler passed (type, payload) and chained .then on the result,
    // so SP threw or .then failed and the callback never fired: a timeout.
    socket.on("actions:dispatch", function (data, callback) {
      try {
        var props = data && data.payload;
        if (props !== undefined && props !== null && (typeof props !== "object" || Array.isArray(props))) {
          throw new Error("payload must be an object of action props, e.g. {\"id\": \"<task id>\"}");
        }
        if (!data || typeof data.action !== "string" || !data.action) {
          throw new Error("action must be a non-empty action type string");
        }
        var action = Object.assign({}, props || {}, { type: data.action });
        Promise.resolve(api.dispatchAction(action))
          .then(function () { callback({ success: true }); })
          .catch(function (err) { callback({ error: (err && err.message) || String(err) }); });
      } catch (err) {
        callback({ error: (err && err.message) || String(err) });
      }
    });

    socket.on("window:focus", function (data, callback) {
      api.focusWindow()
        .then(function () { callback({ success: true }); })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    // Single-tag add/remove. Read-modify-write so the task's other tags are
    // preserved (api.updateTask replaces the whole tagIds array). Uses
    // getAppState to resolve a task by id even when it's outside the active
    // work context (api.getTasks only returns the current context).
    function tagOp(taskId, tagId, mode, callback) {
      if (typeof api.getAppState !== "function") {
        callback({ error: "getAppState is not available on this Super Productivity version" });
        return;
      }
      api.getAppState()
        .then(function (state) {
          var t = state && state.tasks ? state.tasks[taskId] : null;
          if (!t) { callback({ error: "Task not found: " + taskId }); return; }
          var current = Array.isArray(t.tagIds) ? t.tagIds.slice() : [];
          var has = current.indexOf(tagId) !== -1;
          var next;
          if (mode === "add") {
            if (has) { callback({ success: true, tagIds: current, noop: true }); return; }
            next = current.concat([tagId]);
          } else {
            if (!has) { callback({ success: true, tagIds: current, noop: true }); return; }
            next = current.filter(function (x) { return x !== tagId; });
          }
          api.updateTask(taskId, { tagIds: next })
            .then(function () { callback({ success: true, tagIds: next }); })
            .catch(function (err) { callback({ error: err.message || String(err) }); });
        })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    }

    socket.on("tasks:addTag", function (data, callback) {
      tagOp(data.taskId, data.tagId, "add", callback);
    });

    socket.on("tasks:removeTag", function (data, callback) {
      tagOp(data.taskId, data.tagId, "remove", callback);
    });

    // Recurring-task configs (cadence, day-of-week, default estimate). Read
    // from app state; api has no dedicated getter.
    socket.on("repeatCfgs:get", function (data, callback) {
      if (typeof api.getAppState !== "function") {
        callback({ error: "getAppState is not available on this Super Productivity version" });
        return;
      }
      api.getAppState()
        .then(function (state) {
          var cfgs = state && state.taskRepeatCfgs ? state.taskRepeatCfgs : {};
          callback(Object.keys(cfgs).map(function (k) { return cfgs[k]; }));
        })
        .catch(function (err) { callback({ error: err.message || String(err) }); });
    });

    // Recurring-task config writes (1.0.9). The SP fork's plugin API does the
    // work with the Repeat dialog's defaults and checks (addTaskRepeatCfg,
    // updateTaskRepeatCfg, deleteTaskRepeatCfg); each answer carries the
    // config as SP stored it, read back from app state.
    function repeatCfgWrite(method, args, callback, answer) {
      if (typeof api[method] !== "function") {
        callback({
          error: method + " is not available in this Super Productivity build " +
            "(the SP fork adds it with its plugin-api-task-repeat-cfg feature)",
        });
        return;
      }
      Promise.resolve()
        .then(function () { return api[method].apply(api, args); })
        .then(answer)
        .then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: (err && err.message) || String(err) }); });
    }

    function storedRepeatCfg(repeatCfgId) {
      return api.getAppState().then(function (state) {
        var cfgs = state && state.taskRepeatCfgs ? state.taskRepeatCfgs : {};
        return cfgs[repeatCfgId] || null;
      });
    }

    socket.on("repeatCfgs:create", function (data, callback) {
      repeatCfgWrite("addTaskRepeatCfg", [data.taskId, data.cfg || {}], callback, function (repeatCfgId) {
        return storedRepeatCfg(repeatCfgId).then(function (cfg) {
          return { repeatCfgId: repeatCfgId, repeatCfg: cfg };
        });
      });
    });

    socket.on("repeatCfgs:update", function (data, callback) {
      repeatCfgWrite("updateTaskRepeatCfg", [data.repeatCfgId, data.changes || {}], callback, function () {
        return storedRepeatCfg(data.repeatCfgId).then(function (cfg) {
          return { repeatCfgId: data.repeatCfgId, repeatCfg: cfg };
        });
      });
    });

    socket.on("repeatCfgs:delete", function (data, callback) {
      repeatCfgWrite("deleteTaskRepeatCfg", [data.repeatCfgId], callback, function () {
        return { repeatCfgId: data.repeatCfgId, deleted: true };
      });
    });

    // Moving a repeat series under a parent (1.0.18). The plugin API method takes
    // { parentTaskId } or { parentRepeatCfgId } and answers { repeatCfgId, repeatCfg,
    // parentTaskId, movedCopy, copyLeft }; the config is read back from app state so
    // the answer carries it as SP stored it, and the rest of the app's answer is
    // returned unchanged.
    socket.on("repeatCfgs:moveToParent", function (data, callback) {
      var d = data || {};
      var target = d.parentRepeatCfgId != null
        ? { parentRepeatCfgId: d.parentRepeatCfgId }
        : { parentTaskId: d.parentTaskId };
      repeatCfgWrite("moveTaskRepeatCfgToParent", [d.repeatCfgId, target], callback, function (result) {
        return storedRepeatCfg(d.repeatCfgId).then(function (cfg) {
          var answer = {};
          var from = result && typeof result === "object" ? result : {};
          Object.keys(from).forEach(function (k) { answer[k] = from[k]; });
          answer.repeatCfgId = d.repeatCfgId;
          if (cfg) answer.repeatCfg = cfg;
          else if (answer.repeatCfg === undefined) answer.repeatCfg = null;
          return answer;
        });
      });
    });

    // Sections (1.0.10): the groups of a project's task list, and of Today. The
    // SP fork's plugin API does the work with the work view's own rules
    // (getSections, addSection, updateSection, deleteSection, reorderSections,
    // moveTaskToSection) and rejects with a plain message when it refuses; that
    // message goes back to the server unchanged. The answers stay thin (the new
    // id, or { success: true }): the MCP tools read the sections back with
    // sections:get to show the result.
    function sectionsCall(method, args, callback, answer) {
      if (typeof api[method] !== "function") {
        callback({
          error: method + " is not available in this Super Productivity build " +
            "(the SP fork adds it with its plugin-api-sections feature)",
        });
        return;
      }
      Promise.resolve()
        .then(function () { return api[method].apply(api, args); })
        .then(answer)
        .then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: (err && err.message) || String(err) }); });
    }

    function sectionsAsIs(result) { return result; }
    function sectionsDone() { return { success: true }; }

    socket.on("sections:get", function (data, callback) {
      var d = data || {};
      sectionsCall("getSections", d.contextId != null ? [d.contextId] : [], callback, sectionsAsIs);
    });

    socket.on("sections:create", function (data, callback) {
      var d = data || {};
      var args = [d.title, d.contextId];
      if (d.contextType != null || d.parentSectionId != null) {
        args.push(d.contextType != null ? d.contextType : undefined);
      }
      // 1.0.11: a parent makes it a sub-section (projects only; the API refuses the rest).
      if (d.parentSectionId != null) args.push(d.parentSectionId);
      sectionsCall("addSection", args, callback, sectionsAsIs);
    });

    socket.on("sections:update", function (data, callback) {
      var d = data || {};
      sectionsCall("updateSection", [d.sectionId, d.changes || {}], callback, sectionsDone);
    });

    socket.on("sections:delete", function (data, callback) {
      var d = data || {};
      sectionsCall("deleteSection", [d.sectionId], callback, sectionsDone);
    });

    // sectionId: null takes the task out of its section; options keeps afterTaskId: null
    // (the top of the section) apart from an omitted afterTaskId (the end).
    socket.on("sections:moveTask", function (data, callback) {
      var d = data || {};
      sectionsCall("moveTaskToSection", [d.taskId, d.sectionId, d.options || {}], callback, sectionsDone);
    });

    socket.on("sections:reorder", function (data, callback) {
      var d = data || {};
      sectionsCall("reorderSections", [d.contextId, d.sectionIds], callback, sectionsDone);
    });

    // Review kinds (1.0.12): which kinds of review item have earned trust. The SP fork's plugin API
    // (recordReviewOutcome, getReviewKind, listReviewKinds, untrustReviewKind) does the work in the
    // desktop app's agent tracker and rejects with a plain message when it refuses an input; that
    // message goes back to the server unchanged. The answers are the API's, as they are.
    function reviewsCall(method, args, callback) {
      if (typeof api[method] !== "function") {
        callback({
          error: method + " is not available in this Super Productivity build " +
            "(the SP fork adds it with its earned-autonomy feature)",
        });
        return;
      }
      Promise.resolve()
        .then(function () { return api[method].apply(api, args); })
        .then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: (err && err.message) || String(err) }); });
    }

    socket.on("reviews:recordOutcome", function (data, callback) {
      var d = data || {};
      reviewsCall("recordReviewOutcome", [{ kind: d.kind, outcome: d.outcome, itemId: d.itemId, at: d.at }], callback);
    });

    socket.on("reviews:getKind", function (data, callback) {
      var d = data || {};
      reviewsCall("getReviewKind", [d.kind], callback);
    });

    socket.on("reviews:list", function (data, callback) {
      reviewsCall("listReviewKinds", [], callback);
    });

    socket.on("reviews:untrust", function (data, callback) {
      var d = data || {};
      reviewsCall("untrustReviewKind", [d.kind], callback);
    });

    // Calendars (1.0.13): the setting of the SP fork's "auto import upcoming one-off events". The SP
    // fork's plugin API (listCalendars, setCalendarAutoImportUpcoming) reads and changes it; the iCal
    // URL never comes back (it may hold a secret token), only its host. A refusal (an id that is not a
    // calendar provider) rejects with a plain message, which goes back to the server unchanged.
    function calendarsCall(method, args, callback) {
      if (typeof api[method] !== "function") {
        callback({
          error: method + " is not available in this Super Productivity build " +
            "(the SP fork adds it with its calendar-autoimport feature)",
        });
        return;
      }
      Promise.resolve()
        .then(function () { return api[method].apply(api, args); })
        .then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: (err && err.message) || String(err) }); });
    }

    socket.on("calendars:list", function (data, callback) {
      calendarsCall("listCalendars", [], callback);
    });

    socket.on("calendars:setAutoImportUpcoming", function (data, callback) {
      var d = data || {};
      calendarsCall("setCalendarAutoImportUpcoming", [d.calendarId, d.enabled], callback);
    });

    // App settings (1.0.14): the SP fork's "Tasks added from Today get no date" switch. The fork's
    // plugin API (getNoDefaultDateInToday, setNoDefaultDateInToday) reads and writes it; a value that
    // is not a boolean is refused by the app with a plain message, which goes back unchanged. 1.0.16
    // adds the "Priorities only" filter of the work view's header star (getPrioritiesOnly,
    // setPrioritiesOnly), which comes with the fork's priority-highlight feature.
    function settingsCall(method, args, callback, feature) {
      if (typeof api[method] !== "function") {
        callback({
          error: method + " is not available in this Super Productivity build " +
            "(the SP fork adds it with its " + (feature || "add-task-no-default-today") + " feature)",
        });
        return;
      }
      Promise.resolve()
        .then(function () { return api[method].apply(api, args); })
        .then(function (result) { callback(result); })
        .catch(function (err) { callback({ error: (err && err.message) || String(err) }); });
    }

    socket.on("settings:getNoDefaultDateInToday", function (data, callback) {
      settingsCall("getNoDefaultDateInToday", [], callback);
    });

    socket.on("settings:setNoDefaultDateInToday", function (data, callback) {
      var d = data || {};
      settingsCall("setNoDefaultDateInToday", [d.enabled], callback);
    });

    socket.on("settings:getPrioritiesOnly", function (data, callback) {
      settingsCall("getPrioritiesOnly", [], callback, "priority-highlight");
    });

    socket.on("settings:setPrioritiesOnly", function (data, callback) {
      var d = data || {};
      settingsCall("setPrioritiesOnly", [d.enabled], callback, "priority-highlight");
    });

    // 1.0.17 adds the "Show sections even when sorted" switch of the work view's customizer menu
    // (getSectionsWithSort, setSectionsWithSort), which comes with the fork's sections-with-sort feature.
    socket.on("settings:getSectionsWithSort", function (data, callback) {
      settingsCall("getSectionsWithSort", [], callback, "sections-with-sort");
    });

    socket.on("settings:setSectionsWithSort", function (data, callback) {
      var d = data || {};
      settingsCall("setSectionsWithSort", [d.enabled], callback, "sections-with-sort");
    });

    // --- Event Hooks (Plugin -> Server) ---
    //
    // We register four hooks. The first three give the listener enough
    // information to maintain an accurate `{taskId → scheduled state}` cache
    // across all common UI/MCP operations. The fourth (action filtered)
    // closes a known gap in taskUpdate.
    //
    // 1. taskUpdate -> event:taskUpdate
    //    Fires for unscheduleTask, scheduleTaskWithTime, reScheduleTaskWithTime,
    //    planTaskForDay, transferTask, moveToOtherProject, generic updateTask.
    //    Does NOT fire for [Task Shared] planTasksForToday (drag to Today).
    //    Why this hook (not anyTaskUpdate): anyTaskUpdate$ effect only listens
    //    to addTask/updateTask/deleteTask, missing all the scheduling actions
    //    above. Empirically verified 2026-04-25.
    //
    // 2. taskCreated -> event:taskCreated
    //    Fires on every new task creation (UI or MCP). Hydrates the cache so
    //    transitions on freshly-created tasks are detected correctly.
    //
    // 3. taskDelete -> event:taskDelete
    //    Fires on task deletion (single or batch). Cleans the cache so deleted
    //    task IDs don't linger as zombies.
    //
    // 4. action -> event:taskScheduled (FILTERED)
    //    Fires for every redux action in SP — way too noisy to forward unfiltered
    //    (during the all-hooks experiment we saw ~30 events from <1min of normal
    //    UI use: SetSelectedTask, layout panel toggles, work-context switches,
    //    tag updates, etc.). Plugin filters to a strict whitelist before
    //    emitting. Currently the only entry is "[Task Shared] planTasksForToday"
    //    (the drag-to-Today action that taskUpdate misses). Add more entries
    //    here if a future SP version introduces a scheduling action that doesn't
    //    flow through taskUpdate.
    //
    // Channel naming kept stable so the server's existing socket.on listeners
    // don't have to be updated for every new hook we add.
    var hookRegistration = { ok: [], err: {} };
    function tryRegister(hookName, fn) {
      try {
        api.registerHook(hookName, fn);
        hookRegistration.ok.push(hookName);
      } catch (err) {
        hookRegistration.err[hookName] = String(err && err.message || err);
      }
    }

    tryRegister("taskUpdate", function (payload) {
      socket.emit("event:taskUpdate", payload);
    });
    tryRegister("taskCreated", function (payload) {
      socket.emit("event:taskCreated", payload);
    });
    tryRegister("taskDelete", function (payload) {
      socket.emit("event:taskDelete", payload);
    });

    // Whitelist of redux action types we want forwarded. Keep tight.
    var FORWARDED_ACTIONS = {
      "[Task Shared] planTasksForToday": true,
    };
    tryRegister("action", function (payload) {
      var type = payload && payload.action && payload.action.type;
      if (type && FORWARDED_ACTIONS[type]) {
        socket.emit("event:taskScheduled", payload);
      }
    });

    // Lightweight summary so the server log shows which hooks SP accepted.
    // Helps diagnose breakage on SP version upgrades.
    var hooksReportTimer = setTimeout(function () {
      socket.emit("event:debug:hooksRegistered", hookRegistration);
    }, 1500);

    // Renderer cleanup. SP >= 18.12 runs sideloaded plugins as code in the
    // renderer (not as a Node child process), so this socket and its timers
    // outlive the plugin unless we tear them down on unload — disabling or
    // reloading the plugin would otherwise leak a live Socket.IO connection.
    // onUnload is absent on older API typings, so guard before calling.
    if (typeof api.onUnload === "function") {
      api.onUnload(function () {
        log("log", "onUnload: closing socket + clearing timers");
        try { clearTimeout(hooksReportTimer); } catch (e) {}
        try { socket.removeAllListeners(); } catch (e) {}
        try { socket.disconnect(); } catch (e) {}
      });
    }
  }

  // Init
  if (typeof PluginAPI !== "undefined") {
    initPlugin(PluginAPI);
  } else {
    console.error("MCP Bridge: PluginAPI not found!");
  }
})();
