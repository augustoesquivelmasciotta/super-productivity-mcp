import axios, { AxiosInstance } from "axios";

export interface SPClientConfig {
  baseUrl: string;
  apiKey?: string;
}

/** The card part of set_task_moment (SP fork day-view-meta-category B2; the place is B3'). */
export interface SpSetTaskMomentOptions {
  cardId?: string;
  newCard?: boolean;
  /** The row of the card they go after; null = first, absent = last. */
  afterTaskId?: string | null;
  /** The row of the card they go under (drawn only); null = the card's own level. */
  parentTaskId?: string | null;
}

/** What moment_card takes (SP fork day-view-meta-category B2). */
export interface SpMomentCardOptions {
  action: "place" | "move" | "fold" | "unfold" | "remove";
  momentId: string;
  /** YYYY-MM-DD */
  day: string;
  cardId?: string;
  sectionId?: string | null;
  afterTaskId?: string | null;
}

/** A section as the SP fork's plugin API returns it (getSections). */
/** A day as the app draws it; passed through as the app answers it. */
export type SpDayRead = Record<string, unknown>;

export interface SpDayOrderOptions {
  sectionId?: string | null;
  afterTaskId?: string | null;
  momentId?: string;
  cardId?: string;
}

export interface SpDayOrderResult {
  day: string;
  sectionId: string | null;
  taskIds: string[];
}

export interface SpMomentParentResult {
  success: boolean;
  taskIds: string[];
  parentTaskId: string | null;
  changedTaskIds: string[];
}

export interface SpSection {
  id: string;
  contextId: string;
  contextType: "PROJECT" | "TAG";
  title: string;
  /** The parent the app shows (null = top level). SP fork sub-sections, in projects and in Today. */
  parentSectionId?: string | null;
  isExpanded: boolean;
  taskIds: string[];
}

/** How a review kind stands, as the SP fork's plugin API returns it (earned-autonomy). */
export interface SpReviewKindReading {
  kind: string;
  trusted: boolean;
  clean: number;
  total: number;
  windowDays: number;
  reason: string;
  rate: number | null;
  countingFrom?: string;
  itemId?: string;
  replaced?: boolean;
  changed?: boolean;
}

export interface SpReviewOutcomeInput {
  kind: string;
  outcome: "accepted" | "edited" | "rejected";
  itemId: string;
  at: string;
}

/** A calendar (iCal) provider as the SP fork's plugin API lists it (calendar-autoimport). */
export interface SpCalendarInfo {
  id: string;
  host: string;
  isEnabled: boolean;
  defaultProjectId: string | null;
  isReferenceCalendar: boolean;
  isAutoImportForCurrentDay: boolean;
  isAutoImportUpcoming: boolean;
}

export interface SpCalendarSettingResult extends SpCalendarInfo {
  changed: boolean;
}

/** The SP fork's "Tasks added from Today get no date" switch (add-task-no-default-today). */
export interface SpSwitchReading {
  enabled: boolean;
}

export interface SpSwitchSettingResult extends SpSwitchReading {
  changed: boolean;
}

/** The SP fork's "Show sections even when sorted" switch of the customizer menu (sections-with-sort). */
export interface SpSectionsWithSortReading {
  enabled: boolean;
}

export interface SpSectionsWithSortResult extends SpSectionsWithSortReading {
  changed: boolean;
}

/** The SP fork's "Priorities only" filter (priority-highlight): the switch, and whether it hides rows now. */
export interface SpPrioritiesOnlyReading {
  enabled: boolean;
  isActive: boolean;
}

export interface SpPrioritiesOnlyResult extends SpPrioritiesOnlyReading {
  changed: boolean;
}

/** moveTaskToSection's options: afterTaskId omitted = end of the section, null = its top. */
export interface MoveToSectionOptions {
  afterTaskId?: string | null;
  contextId?: string;
}

export class SuperProductivityClient {
  private client: AxiosInstance;

  constructor(config: SPClientConfig) {
    this.client = axios.create({
      baseURL: config.baseUrl,
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey && { Authorization: `Bearer ${config.apiKey}` }),
      },
    });
  }

  async getTasks(): Promise<any[]> {
    const response = await this.client.get("/api/tasks");
    return response.data.data;
  }

  async getCurrentContextTasks(): Promise<any[]> {
    const response = await this.client.get("/api/tasks/current");
    return response.data.data;
  }

  async getArchivedTasks(): Promise<any[]> {
    const response = await this.client.get("/api/tasks/archived");
    return response.data.data;
  }

  async createTask(taskData: any): Promise<string> {
    const response = await this.client.post("/api/tasks", taskData);
    return response.data.taskId;
  }

  async updateTask(taskId: string, updates: any): Promise<void> {
    await this.client.patch(`/api/tasks/${taskId}`, updates);
  }

  async deleteTask(taskId: string): Promise<void> {
    await this.client.delete(`/api/tasks/${taskId}`);
  }

  async batchUpdate(projectId: string, operations: any[]): Promise<any> {
    const response = await this.client.post("/api/tasks/batch", {
      projectId,
      operations,
    });
    return response.data.data;
  }

  async reorderTasks(taskIds: string[], contextId?: string, contextType?: string): Promise<void> {
    await this.client.post("/api/tasks/reorder", { taskIds, contextId, contextType });
  }

  async getProjects(): Promise<any[]> {
    const response = await this.client.get("/api/projects");
    return response.data.data;
  }

  async createProject(projectData: any): Promise<string> {
    const response = await this.client.post("/api/projects", projectData);
    return response.data.projectId;
  }

  async updateProject(projectId: string, updates: any): Promise<void> {
    await this.client.patch(`/api/projects/${projectId}`, updates);
  }

  async getTags(): Promise<any[]> {
    const response = await this.client.get("/api/tags");
    return response.data.data;
  }

  async createTag(tagData: any): Promise<string> {
    const response = await this.client.post("/api/tags", tagData);
    return response.data.tagId;
  }

  async updateTag(tagId: string, updates: any): Promise<void> {
    await this.client.patch(`/api/tags/${tagId}`, updates);
  }

  async deleteTag(tagId: string): Promise<void> {
    await this.client.delete(`/api/tags/${tagId}`);
  }

  async setTaskMoment(
    taskIds: string[],
    momentId: string | null,
    options?: SpSetTaskMomentOptions
  ): Promise<{ changedTaskIds: string[]; cardId?: string }> {
    const response = await this.client.post("/api/tasks/moment", { taskIds, momentId, ...(options ?? {}) });
    return response.data;
  }

  async momentCard(options: SpMomentCardOptions): Promise<{ cardId?: string }> {
    const response = await this.client.post("/api/moment-cards", options);
    return response.data;
  }

  async getDay(day: string): Promise<SpDayRead> {
    const response = await this.client.get(`/api/days/${encodeURIComponent(day)}`);
    return response.data;
  }

  async setDayOrder(day: string, taskIds: string[], options?: SpDayOrderOptions): Promise<SpDayOrderResult> {
    const response = await this.client.put(`/api/days/${encodeURIComponent(day)}/order`, {
      taskIds,
      ...(options ?? {}),
    });
    return response.data;
  }

  async setTaskMomentParent(taskIds: string[], parentTaskId: string | null): Promise<SpMomentParentResult> {
    const response = await this.client.post("/api/tasks/moment-parent", { taskIds, parentTaskId });
    return response.data;
  }

  async notify(config: any): Promise<void> {
    await this.client.post("/api/ui/notify", config);
  }

  async showSnack(config: any): Promise<void> {
    await this.client.post("/api/ui/showSnack", config);
  }

  async openDialog(config: any): Promise<any> {
    const response = await this.client.post("/api/ui/openDialog", config);
    const body = response.data;
    return body?.data !== undefined ? body.data : body;
  }

  async getCounters(): Promise<any[]> {
    const response = await this.client.get("/api/counters");
    return response.data.data;
  }

  async getCounter(id: string): Promise<any> {
    const response = await this.client.get(`/api/counters/${id}`);
    return response.data.data;
  }

  async setCounter(id: string, value: number): Promise<void> {
    await this.client.post(`/api/counters/${id}/set`, { value });
  }

  async incrementCounter(id: string, incrementBy?: number): Promise<any> {
    const response = await this.client.post(`/api/counters/${id}/increment`, {
      ...(incrementBy !== undefined && { incrementBy }),
    });
    return response.data.data;
  }

  async decrementCounter(id: string, decrementBy?: number): Promise<any> {
    const response = await this.client.post(`/api/counters/${id}/decrement`, {
      ...(decrementBy !== undefined && { decrementBy }),
    });
    return response.data.data;
  }

  async deleteCounter(id: string): Promise<void> {
    await this.client.delete(`/api/counters/${id}`);
  }

  async getPersistedData(key: string): Promise<any> {
    const response = await this.client.get(`/api/persisted-data/${key}`);
    return response.data.data;
  }

  async savePersistedData(key: string, data: any): Promise<void> {
    await this.client.post(`/api/persisted-data/${key}`, { data });
  }

  async getConfig(): Promise<any> {
    const response = await this.client.get("/api/config");
    return response.data.data;
  }

  async dispatchAction(action: string, payload?: any): Promise<void> {
    await this.client.post("/api/actions/dispatch", { action, payload });
  }

  async focusWindow(): Promise<void> {
    await this.client.post("/api/window/focus");
  }

  // The methods below are served at runtime by the Socket.IO client in
  // index.ts (this axios class is the type contract only). Bodies kept
  // axios-shaped for coherence; they are not exercised.
  async addTagToTask(taskId: string, tagId: string): Promise<any> {
    const response = await this.client.post(`/api/tasks/${taskId}/tags/${tagId}`);
    return response.data.data;
  }

  async removeTagFromTask(taskId: string, tagId: string): Promise<any> {
    const response = await this.client.delete(`/api/tasks/${taskId}/tags/${tagId}`);
    return response.data.data;
  }

  async getTaskRepeatCfgs(): Promise<any[]> {
    const response = await this.client.get("/api/task-repeat-cfgs");
    return response.data.data;
  }

  async addTaskRepeatCfg(
    taskId: string,
    cfg: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const response = await this.client.post(`/api/tasks/${taskId}/repeat-cfg`, cfg);
    return response.data.data;
  }

  async updateTaskRepeatCfg(
    repeatCfgId: string,
    changes: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const response = await this.client.patch(`/api/task-repeat-cfgs/${repeatCfgId}`, changes);
    return response.data.data;
  }

  async deleteTaskRepeatCfg(repeatCfgId: string): Promise<Record<string, unknown>> {
    const response = await this.client.delete(`/api/task-repeat-cfgs/${repeatCfgId}`);
    return response.data.data;
  }

  async moveTaskRepeatCfgToParent(
    repeatCfgId: string,
    target: { parentTaskId: string | null } | { parentRepeatCfgId: string },
  ): Promise<Record<string, unknown>> {
    const response = await this.client.post(
      `/api/task-repeat-cfgs/${repeatCfgId}/move-to-parent`,
      target,
    );
    return response.data.data;
  }

  async getSections(contextId?: string): Promise<SpSection[]> {
    const response = await this.client.get("/api/sections", {
      params: contextId !== undefined ? { contextId } : undefined,
    });
    return response.data.data;
  }

  async addSection(
    title: string,
    contextId: string,
    contextType?: string,
    parentSectionId?: string,
  ): Promise<string> {
    const response = await this.client.post("/api/sections", { title, contextId, contextType, parentSectionId });
    return response.data.sectionId;
  }

  async updateSection(sectionId: string, changes: Record<string, unknown>): Promise<void> {
    await this.client.patch(`/api/sections/${sectionId}`, changes);
  }

  async deleteSection(sectionId: string): Promise<void> {
    await this.client.delete(`/api/sections/${sectionId}`);
  }

  async reorderSections(contextId: string, sectionIds: string[]): Promise<void> {
    await this.client.post("/api/sections/reorder", { contextId, sectionIds });
  }

  async moveTaskToSection(
    taskId: string,
    sectionId: string | null,
    options?: MoveToSectionOptions,
  ): Promise<void> {
    await this.client.post(`/api/tasks/${taskId}/section`, { sectionId, options });
  }

  async recordReviewOutcome(input: SpReviewOutcomeInput): Promise<SpReviewKindReading> {
    const response = await this.client.post("/api/reviews/outcome", input);
    return response.data.data;
  }

  async getReviewKind(kind: string): Promise<SpReviewKindReading> {
    const response = await this.client.get("/api/reviews/kind", { params: { kind } });
    return response.data.data;
  }

  async listReviewKinds(): Promise<SpReviewKindReading[]> {
    const response = await this.client.get("/api/reviews/kinds");
    return response.data.data;
  }

  async untrustReviewKind(kind: string): Promise<SpReviewKindReading> {
    const response = await this.client.post("/api/reviews/untrust", { kind });
    return response.data.data;
  }

  async listCalendars(): Promise<SpCalendarInfo[]> {
    const response = await this.client.get("/api/calendars");
    return response.data.data;
  }

  async setCalendarAutoImportUpcoming(calendarId: string, enabled: boolean): Promise<SpCalendarSettingResult> {
    const response = await this.client.post(`/api/calendars/${calendarId}/auto-import-upcoming`, { enabled });
    return response.data.data;
  }

  async getNoDefaultDateInToday(): Promise<SpSwitchReading> {
    const response = await this.client.get("/api/settings/no-default-date-in-today");
    return response.data.data;
  }

  async setNoDefaultDateInToday(enabled: boolean): Promise<SpSwitchSettingResult> {
    const response = await this.client.post("/api/settings/no-default-date-in-today", { enabled });
    return response.data.data;
  }

  async getPrioritiesOnly(): Promise<SpPrioritiesOnlyReading> {
    const response = await this.client.get("/api/settings/priorities-only");
    return response.data.data;
  }

  async setPrioritiesOnly(enabled: boolean): Promise<SpPrioritiesOnlyResult> {
    const response = await this.client.post("/api/settings/priorities-only", { enabled });
    return response.data.data;
  }

  async getSectionsWithSort(): Promise<SpSectionsWithSortReading> {
    const response = await this.client.get("/api/settings/sections-with-sort");
    return response.data.data;
  }

  async setSectionsWithSort(enabled: boolean): Promise<SpSectionsWithSortResult> {
    const response = await this.client.post("/api/settings/sections-with-sort", { enabled });
    return response.data.data;
  }

  getConnectionStatus(): Record<string, unknown> {
    return { connected: false, note: "HTTP client has no socket bridge" };
  }
}
