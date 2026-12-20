import type {
  Chapter,
  DailyPlan,
  ExamProfile,
  ExamUpdateItem,
  Lecture,
  Planner,
  PracticeRecord,
  RevisionRecord,
  StudyTask,
  StudyWorkspaceState,
  Subject,
  TaskHistoryEntry,
  TestAuditEntry,
  TestRecord,
  UserProfile,
} from '../types/study';
import { sanitizePracticeRecordCounts } from '../engine/numericValidation';

export const SUBCOLLECTIONS = [
  'planners',
  'examProfiles',
  'subjects',
  'chapters',
  'lectures',
  'tasks',
  'dailyPlans',
  'practiceRecords',
  'tests',
  'revisionRecords',
  'taskHistory',
  'customExamNotices',
] as const;

export type SubcollectionName = (typeof SUBCOLLECTIONS)[number];

export const IMMUTABLE_SUBCOLLECTIONS: ReadonlySet<SubcollectionName> = new Set([
  'taskHistory',
  'customExamNotices',
]);

/**
 * Local in-memory / localStorage retention cap for taskHistory entries.
 * Purpose: prevent unbounded localStorage growth and keep UI state snappy.
 * Consequence: entries older than the newest 200 are trimmed locally, so sync
 * must NEVER infer remote Firestore deletions from local taskHistory pruning.
 */
export const MAX_LOCAL_TASK_HISTORY = 200;

/**
 * Collections whose absence from local state must NOT trigger implicit remote
 * deletions when diffing state snapshots or knownRemotePaths.
 */
export const DIFF_DELETION_EXEMPT_COLLECTIONS: ReadonlySet<SubcollectionName> = new Set([
  'taskHistory',
]);

export const MAX_DAILY_PLAN_TASK_IDS = 100;
export const MAX_DAILY_PLAN_REMOVED_TASK_IDS = 1000;

export class DailyPlanRemovedLimitError extends Error {
  public readonly dailyPlanId: string;
  public readonly markerCount: number;
  public readonly maxAllowed: number;

  constructor(dailyPlanId: string, markerCount: number, maxAllowed = MAX_DAILY_PLAN_REMOVED_TASK_IDS) {
    super(
      `Daily plan "${dailyPlanId}" has ${markerCount} removed task markers, exceeding the ${maxAllowed}-item Firestore array limit. Re-add tasks or reset this planner before syncing so deletion history is not lost.`
    );
    this.name = 'DailyPlanRemovedLimitError';
    this.dailyPlanId = dailyPlanId;
    this.markerCount = markerCount;
    this.maxAllowed = maxAllowed;
  }
}

export interface SyncSentinels {
  serverTimestamp: () => unknown;
  deleteField: () => unknown;
}

export type SyncWriteOp =
  | {
      kind: 'set';
      col: SubcollectionName | 'users';
      id: string;
      path: string;
      data: Record<string, unknown>;
    }
  | {
      kind: 'update';
      col: SubcollectionName | 'users';
      id: string;
      path: string;
      data: Record<string, unknown>;
    }
  | {
      kind: 'delete';
      col: SubcollectionName;
      id: string;
      path: string;
    };

export interface SyncTransport {
  isOnline?: () => boolean;
  getProfileExists: (uid: string) => Promise<boolean>;
  getProfileData?: (uid: string) => Promise<Record<string, unknown> | null>;
  getDocData?: (path: string) => Promise<Record<string, unknown> | null>;
  listSubcollectionDocs: (
    uid: string,
    col: SubcollectionName
  ) => Promise<Array<{ id: string; data: Record<string, unknown> }>>;
  commitOps: (ops: SyncWriteOp[]) => Promise<void>;
  deleteDocDirect: (path: string) => Promise<void>;
  testConnectionDoc?: () => Promise<boolean>;
}

export interface SyncSessionTracker {
  knownPathsByUid: Map<string, Set<string>>;
  pendingDeletesByUid: Map<string, Set<string>>;
  pendingPlannerHistoryDeletesByUid: Map<string, Set<string>>;
  pendingClearHistoryUids: Set<string>;
  bootstrappedUids: Set<string>;
  knownDailyPlanRemovedByUid: Map<string, Map<string, Set<string>>>;
  pendingDailyPlanReaddsByUid: Map<string, Set<string>>;
}

export function createSyncSessionTracker(): SyncSessionTracker {
  return {
    knownPathsByUid: new Map(),
    pendingDeletesByUid: new Map(),
    pendingPlannerHistoryDeletesByUid: new Map(),
    pendingClearHistoryUids: new Set(),
    bootstrappedUids: new Set(),
    knownDailyPlanRemovedByUid: new Map(),
    pendingDailyPlanReaddsByUid: new Map(),
  };
}

export function sanitizeId(id: string): string {
  const cleaned = String(id || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || 'doc';
}

export function subDocPath(uid: string, col: SubcollectionName, id: string): string {
  return `users/${uid}/${col}/${sanitizeId(id)}`;
}

export function deleteKey(col: SubcollectionName, id: string): string {
  return `${col}/${sanitizeId(id)}`;
}

export function dailyPlanReaddKey(dailyPlanId: string, taskId: string): string {
  return `${sanitizeId(dailyPlanId)}::${taskId}`;
}

export function parseDailyPlanReaddKey(key: string): { dailyPlanId: string; taskId: string } | null {
  const sep = key.indexOf('::');
  if (sep <= 0) return null;
  const dailyPlanId = key.slice(0, sep);
  const taskId = key.slice(sep + 2);
  if (!dailyPlanId || !taskId) return null;
  return { dailyPlanId, taskId };
}

export function parseDeleteKey(key: string): { col: SubcollectionName; id: string } | null {
  const slash = key.indexOf('/');
  if (slash <= 0) return null;
  const col = key.slice(0, slash) as SubcollectionName;
  const id = key.slice(slash + 1);
  if (!SUBCOLLECTIONS.includes(col) || !id) return null;
  return { col, id };
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== 'object') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively removes `undefined` fields from plain objects and arrays while
 * leaving Firestore sentinel tokens (serverTimestamp, deleteField) untouched.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Converts Firestore Timestamp, serialized { seconds, nanoseconds }, Date, epoch ms,
 * or date strings into canonical ISO-8601 / YYYY-MM-DD strings.
 */
export function normalizeTimestampValue(value: unknown, fallback = ''): string {
  if (value === null || value === undefined) return fallback;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
    return trimmed;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return fallback;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? fallback : value.toISOString();
  }

  if (typeof value === 'object') {
    const obj = value as {
      toDate?: () => Date;
      seconds?: number;
      nanoseconds?: number;
      _seconds?: number;
      _nanoseconds?: number;
    };
    if (typeof obj.toDate === 'function') {
      try {
        const d = obj.toDate();
        if (d instanceof Date && !Number.isNaN(d.getTime())) {
          return d.toISOString();
        }
      } catch {
        return fallback;
      }
    }
    const sec = typeof obj.seconds === 'number' ? obj.seconds : obj._seconds;
    const ns = typeof obj.nanoseconds === 'number' ? obj.nanoseconds : obj._nanoseconds ?? 0;
    if (typeof sec === 'number' && Number.isFinite(sec)) {
      const ms = sec * 1000 + Math.floor((Number.isFinite(ns) ? ns : 0) / 1e6);
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
    }
  }

  return fallback;
}

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  const num = typeof n === 'number' && Number.isFinite(n) ? n : fallback;
  return Math.max(min, Math.min(max, num));
}

export function dedupeStringList(arr: unknown, maxLen?: number, maxItemLen = 128): string[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item !== 'string' || item.length === 0) continue;
    const normalized = item.slice(0, maxItemLen);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (maxLen !== undefined && out.length >= maxLen) break;
  }
  return out;
}

function safeStringList(arr: unknown, maxLen: number, maxItemLen = 128): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .slice(0, maxLen)
    .map((v) => v.slice(0, maxItemLen));
}

function safeIntRangeList(arr: unknown, min: number, max: number, maxLen: number): number[] {
  if (!Array.isArray(arr)) return [];
  const out: number[] = [];
  for (const v of arr) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    out.push(Math.max(min, Math.min(max, Math.round(v))));
    if (out.length >= maxLen) break;
  }
  return out;
}

export function removeTaskIdsFromDailyPlan(dp: DailyPlan, taskIdsToRemove: Iterable<string>): DailyPlan {
  const removeList = dedupeStringList(Array.from(taskIdsToRemove));
  const cleanTaskIds = dedupeStringList(dp.taskIds, 100);
  const cleanRemoved = dedupeStringList(dp.removedTaskIds);
  const removeSet = new Set(removeList);
  const hadInTaskIds = cleanTaskIds.some((id) => removeSet.has(id));
  const nextTaskIds = hadInTaskIds ? cleanTaskIds.filter((id) => !removeSet.has(id)) : cleanTaskIds;

  const existingRemovedSet = new Set(cleanRemoved);
  let nextRemoved = cleanRemoved;
  for (const id of removeList) {
    if (!existingRemovedSet.has(id)) {
      if (nextRemoved === cleanRemoved) nextRemoved = [...cleanRemoved];
      nextRemoved.push(id);
      existingRemovedSet.add(id);
    }
  }

  const taskIdsSame = sameStringList(dp.taskIds, nextTaskIds);
  const removedSame = sameStringList(dp.removedTaskIds ?? [], nextRemoved);
  if (taskIdsSame && removedSame) {
    return dp;
  }

  const next: DailyPlan = {
    ...dp,
    taskIds: nextTaskIds,
  };
  if (nextRemoved.length > 0) {
    next.removedTaskIds = nextRemoved;
  } else {
    delete next.removedTaskIds;
  }
  return next;
}

export function addTaskIdsToDailyPlan(dp: DailyPlan, taskIdsToAdd: Iterable<string>): DailyPlan {
  const addList = dedupeStringList(Array.from(taskIdsToAdd));
  const addSet = new Set(addList);
  const cleanTaskIds = dedupeStringList(dp.taskIds, 100);
  const cleanRemoved = dedupeStringList(dp.removedTaskIds);
  const nextTaskIds = dedupeStringList([...cleanTaskIds, ...addList], 100);
  const nextRemoved = cleanRemoved.filter((id) => !addSet.has(id));

  const taskIdsSame = sameStringList(dp.taskIds, nextTaskIds);
  const removedSame = sameStringList(dp.removedTaskIds ?? [], nextRemoved);
  if (taskIdsSame && removedSame) {
    return dp;
  }

  const next: DailyPlan = {
    ...dp,
    taskIds: nextTaskIds,
  };
  if (nextRemoved.length > 0) {
    next.removedTaskIds = nextRemoved;
  } else {
    delete next.removedTaskIds;
  }
  return next;
}

export function removeTaskIdsFromDailyPlans(
  dailyPlans: DailyPlan[],
  taskIdsToRemove: Iterable<string>,
  plannerIdFilter?: string
): DailyPlan[] {
  const removeList = dedupeStringList(Array.from(taskIdsToRemove));
  if (removeList.length === 0) return dailyPlans;
  const removeSet = new Set(removeList);
  let changed = false;
  const next = dailyPlans.map((dp) => {
    if (plannerIdFilter && dp.plannerId !== plannerIdFilter) return dp;
    // Only record removal markers on plans that actually reference any of these taskIds
    // (or already track them), avoiding polluting unrelated days' removedTaskIds.
    const cleanTaskIds = dedupeStringList(dp.taskIds, 100);
    const referencesAny = cleanTaskIds.some((id) => removeSet.has(id));
    if (!referencesAny) {
      if (!sameStringList(dp.taskIds, cleanTaskIds)) {
        changed = true;
        return { ...dp, taskIds: cleanTaskIds };
      }
      return dp;
    }
    const referencedRemovals = cleanTaskIds.filter((id) => removeSet.has(id));
    const updated = removeTaskIdsFromDailyPlan(dp, referencedRemovals);
    if (updated !== dp) changed = true;
    return updated;
  });
  return changed ? next : dailyPlans;
}

// ============================================================================
// Normalization when loading from Firestore into canonical app state
// ============================================================================

export function normalizeLoadedProfile(
  raw: Record<string, unknown>,
  uid: string,
  fallbackIso: string
): UserProfile {
  const rawWeights = isPlainObject(raw.chapterWeights) ? raw.chapterWeights : {};
  const rawNotif = isPlainObject(raw.notificationPrefs) ? raw.notificationPrefs : {};
  return {
    userId: uid,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName : 'Student',
    educationLevel: typeof raw.educationLevel === 'string' ? raw.educationLevel : '',
    board: typeof raw.board === 'string' ? raw.board : '',
    country: typeof raw.country === 'string' ? raw.country : 'India',
    preferredLanguage: raw.preferredLanguage === 'hi' ? 'hi' : 'en',
    timezone: typeof raw.timezone === 'string' && raw.timezone ? raw.timezone : 'Asia/Kolkata',
    dailyAvailableMinutes: clamp(raw.dailyAvailableMinutes, 30, 1440, 300),
    preferredStudyDays: safeIntRangeList(raw.preferredStudyDays, 0, 6, 7),
    defaultBreakDays: safeIntRangeList(raw.defaultBreakDays, 0, 6, 7),
    theme: raw.theme === 'dark' ? 'dark' : 'light',
    activePlannerId: typeof raw.activePlannerId === 'string' ? raw.activePlannerId : '',
    chapterWeights: {
      lectures: clamp(rawWeights.lectures, 0, 100, 35),
      notes: clamp(rawWeights.notes, 0, 100, 15),
      practice: clamp(rawWeights.practice, 0, 100, 25),
      pyq: clamp(rawWeights.pyq, 0, 100, 15),
      revision: clamp(rawWeights.revision, 0, 100, 10),
    },
    revisionIntervals:
      safeIntRangeList(raw.revisionIntervals, 1, 365, 10).length > 0
        ? safeIntRangeList(raw.revisionIntervals, 1, 365, 10)
        : [1, 3, 7, 21],
    notificationPrefs: {
      enabled: Boolean(rawNotif.enabled ?? true),
      dailyPlanReminder: Boolean(rawNotif.dailyPlanReminder ?? true),
      dailyReminderTime: typeof rawNotif.dailyReminderTime === 'string' ? rawNotif.dailyReminderTime : '08:00',
      upcomingTestAlert: Boolean(rawNotif.upcomingTestAlert ?? true),
      pendingTaskAlert: Boolean(rawNotif.pendingTaskAlert ?? true),
      revisionReminder: Boolean(rawNotif.revisionReminder ?? true),
      examDeadlineAlert: Boolean(rawNotif.examDeadlineAlert ?? true),
      backlogWarning: Boolean(rawNotif.backlogWarning ?? true),
      weeklySummary: Boolean(rawNotif.weeklySummary ?? true),
      quietHoursStart: typeof rawNotif.quietHoursStart === 'string' ? rawNotif.quietHoursStart : '22:30',
      quietHoursEnd: typeof rawNotif.quietHoursEnd === 'string' ? rawNotif.quietHoursEnd : '06:30',
    },
    createdAt: normalizeTimestampValue(raw.createdAt, fallbackIso),
    updatedAt: normalizeTimestampValue(raw.updatedAt, fallbackIso),
  };
}

function normalizePracticeStatusAndCounts(input: {
  status: unknown;
  totalQuestions: unknown;
  attemptedQuestions: unknown;
  correctAnswers: unknown;
  incorrectAnswers: unknown;
  skippedQuestions?: unknown;
}): {
  status: PracticeRecord['status'];
  totalQuestions: number;
  attemptedQuestions: number;
  correctAnswers: number;
  incorrectAnswers: number;
  skippedQuestions: number;
} {
  const status: PracticeRecord['status'] = input.status === 'completed' ? 'completed' : 'pending';
  const counts = sanitizePracticeRecordCounts(
    status === 'pending'
      ? {
          totalQuestions: input.totalQuestions,
          attemptedQuestions: 0,
          correctAnswers: 0,
          incorrectAnswers: 0,
          skippedQuestions: undefined,
        }
      : {
          totalQuestions: input.totalQuestions,
          attemptedQuestions: input.attemptedQuestions,
          correctAnswers: input.correctAnswers,
          incorrectAnswers: input.incorrectAnswers,
          skippedQuestions: input.skippedQuestions,
        }
  );
  return { status, ...counts };
}

export function normalizeLoadedDoc(
  col: SubcollectionName,
  docId: string,
  raw: Record<string, unknown>,
  uid: string,
  fallbackIso: string
): unknown {
  const safeFallback =
    typeof fallbackIso === 'string' && fallbackIso.length >= 10
      ? fallbackIso
      : new Date().toISOString();
  const id = typeof raw.id === 'string' && raw.id ? raw.id : docId;
  const createdAt = normalizeTimestampValue(raw.createdAt, safeFallback);
  const updatedAt = normalizeTimestampValue(raw.updatedAt, createdAt || safeFallback);

  switch (col) {
    case 'planners':
      return {
        ...raw,
        id,
        userId: uid,
        name: typeof raw.name === 'string' ? raw.name : 'Study Planner',
        description: typeof raw.description === 'string' ? raw.description : '',
        status: raw.status ?? 'active',
        isPrimary: Boolean(raw.isPrimary),
        schedulingMode: raw.schedulingMode ?? 'balanced',
        dailyCapacityMinutes: clamp(raw.dailyCapacityMinutes, 30, 1440, 300),
        studyDays: safeIntRangeList(raw.studyDays, 0, 6, 7),
        holidays: safeStringList(raw.holidays, 120, 32),
        lastGeneratedAt: normalizeTimestampValue(raw.lastGeneratedAt, ''),
        createdAt,
        updatedAt,
      } as Planner;

    case 'examProfiles':
      return {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        name: typeof raw.name === 'string' ? raw.name : 'Exam',
        category: raw.category ?? 'Other',
        examType: typeof raw.examType === 'string' ? raw.examType : '',
        targetDate: normalizeTimestampValue(raw.targetDate, safeFallback.slice(0, 10)),
        targetYear: clamp(
          typeof raw.targetYear === 'number' && Number.isFinite(raw.targetYear)
            ? Math.round(raw.targetYear)
            : new Date().getFullYear() + 1,
          2024,
          2040,
          2027
        ),
        priority: raw.priority === 'secondary' ? 'secondary' : 'primary',
        targetScore: typeof raw.targetScore === 'string' ? raw.targetScore : undefined,
        status: raw.status ?? 'active',
        createdAt,
        updatedAt,
      } as ExamProfile;

    case 'subjects':
      return {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        name: typeof raw.name === 'string' ? raw.name : 'Subject',
        category: typeof raw.category === 'string' ? raw.category : 'General',
        examProfileIds: safeStringList(raw.examProfileIds, 20),
        priority: raw.priority ?? 'medium',
        targetCompletionDate: normalizeTimestampValue(raw.targetCompletionDate, ''),
        estimatedHours: clamp(raw.estimatedHours, 0, 5000, 0),
        color: typeof raw.color === 'string' ? raw.color : '#2563EB',
        notes: typeof raw.notes === 'string' ? raw.notes : '',
        createdAt,
        updatedAt,
      } as Subject;

    case 'chapters': {
      const rawProg = isPlainObject(raw.progress) ? raw.progress : {};
      const rawApp = isPlainObject(raw.applicableComponents) ? raw.applicableComponents : {};
      return {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        subjectId: typeof raw.subjectId === 'string' ? raw.subjectId : '',
        title: typeof raw.title === 'string' ? raw.title : 'Chapter',
        status: (typeof raw.status === 'string' ? raw.status : 'not_started') as Chapter['status'],
        difficulty: (typeof raw.difficulty === 'string' ? raw.difficulty : 'medium') as Chapter['difficulty'],
        priority: (typeof raw.priority === 'string' ? raw.priority : 'medium') as Chapter['priority'],
        estimatedHours: clamp(raw.estimatedHours, 0, 1000, 0),
        prerequisiteIds: safeStringList(raw.prerequisiteIds, 20),
        subtopics: Array.isArray(raw.subtopics) ? raw.subtopics : [],
        progress: {
          lectures: clamp(rawProg.lectures, 0, 100, 0),
          notes: clamp(rawProg.notes, 0, 100, 0),
          practice: clamp(rawProg.practice, 0, 100, 0),
          pyq: clamp(rawProg.pyq, 0, 100, 0),
          revision: clamp(rawProg.revision, 0, 100, 0),
        },
        applicableComponents: {
          lectures: rawApp.lectures !== false,
          notes: rawApp.notes !== false,
          practice: rawApp.practice !== false,
          pyq: rawApp.pyq !== false,
          revision: rawApp.revision !== false,
        },
        createdAt,
        updatedAt,
      } as Chapter;
    }

    case 'lectures':
      return {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        subjectId: typeof raw.subjectId === 'string' ? raw.subjectId : '',
        chapterId: typeof raw.chapterId === 'string' ? raw.chapterId : '',
        title: typeof raw.title === 'string' ? raw.title : 'Lecture',
        teacherName: typeof raw.teacherName === 'string' ? raw.teacherName : '',
        url: typeof raw.url === 'string' ? raw.url : '',
        durationMinutes: clamp(raw.durationMinutes, 1, 1440, 60),
        playbackSpeed: clamp(raw.playbackSpeed, 0.5, 4, 1),
        notesMinutes: clamp(raw.notesMinutes, 0, 600, 15),
        watchedMinutes: clamp(raw.watchedMinutes, 0, 1440, 0),
        resumePositionMinutes: clamp(raw.resumePositionMinutes, 0, 1440, 0),
        scheduledDate: normalizeTimestampValue(raw.scheduledDate, ''),
        priority: raw.priority ?? 'medium',
        status: raw.status ?? 'not_started',
        createdAt,
        updatedAt,
      } as Lecture;

    case 'tasks':
      return {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        subjectId: typeof raw.subjectId === 'string' && raw.subjectId ? raw.subjectId : undefined,
        chapterId: typeof raw.chapterId === 'string' && raw.chapterId ? raw.chapterId : undefined,
        lectureId: typeof raw.lectureId === 'string' && raw.lectureId ? raw.lectureId : undefined,
        date: normalizeTimestampValue(raw.date, safeFallback.slice(0, 10)),
        originalDate: normalizeTimestampValue(
          raw.originalDate,
          normalizeTimestampValue(raw.date, safeFallback.slice(0, 10))
        ),
        taskType: raw.taskType ?? 'custom',
        title: typeof raw.title === 'string' ? raw.title : 'Study Task',
        estimatedMinutes: clamp(raw.estimatedMinutes, 1, 720, 30),
        actualMinutes: clamp(raw.actualMinutes, 0, 1440, 0),
        priority: raw.priority ?? 'medium',
        sequence: clamp(raw.sequence, 0, 1000, 0),
        status: raw.status ?? 'pending',
        skipReason: typeof raw.skipReason === 'string' && raw.skipReason ? raw.skipReason : undefined,
        isFixed: Boolean(raw.isFixed),
        isManual: Boolean(raw.isManual),
        createdAt,
        updatedAt,
      } as StudyTask;

    case 'dailyPlans': {
      const removedTaskIds = dedupeStringList(raw.removedTaskIds);
      const removedSet = new Set(removedTaskIds);
      const taskIds = dedupeStringList(raw.taskIds, 100).filter((tid) => !removedSet.has(tid));
      const plan: DailyPlan = {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        date: normalizeTimestampValue(raw.date, safeFallback.slice(0, 10)),
        capacityMinutes: clamp(raw.capacityMinutes, 30, 1440, 300),
        taskIds,
        isLocked: Boolean(raw.isLocked),
        createdAt,
        updatedAt,
      } as DailyPlan;
      if (removedTaskIds.length > 0) {
        plan.removedTaskIds = removedTaskIds;
      } else {
        delete plan.removedTaskIds;
      }
      return plan;
    }

    case 'practiceRecords': {
      const normalizedCounts = normalizePracticeStatusAndCounts({
        status: raw.status,
        totalQuestions: raw.totalQuestions,
        attemptedQuestions: raw.attemptedQuestions,
        correctAnswers: raw.correctAnswers,
        incorrectAnswers: raw.incorrectAnswers,
        skippedQuestions: raw.skippedQuestions,
      });
      return {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        subjectId: typeof raw.subjectId === 'string' ? raw.subjectId : '',
        chapterId: typeof raw.chapterId === 'string' ? raw.chapterId : '',
        title: typeof raw.title === 'string' ? raw.title : 'Practice Set',
        practiceType: raw.practiceType ?? 'dpp',
        totalQuestions: normalizedCounts.totalQuestions,
        attemptedQuestions: normalizedCounts.attemptedQuestions,
        correctAnswers: normalizedCounts.correctAnswers,
        incorrectAnswers: normalizedCounts.incorrectAnswers,
        skippedQuestions: normalizedCounts.skippedQuestions,
        difficulty: raw.difficulty ?? 'medium',
        resourceLink: typeof raw.resourceLink === 'string' && raw.resourceLink ? raw.resourceLink : undefined,
        completionDate:
          normalizedCounts.status === 'pending'
            ? undefined
            : normalizeTimestampValue(raw.completionDate, '') || undefined,
        status: normalizedCounts.status,
        createdAt,
        updatedAt,
      } as PracticeRecord;
    }

    case 'tests':
      return {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        examProfileId: typeof raw.examProfileId === 'string' && raw.examProfileId ? raw.examProfileId : undefined,
        title: typeof raw.title === 'string' ? raw.title : 'Mock Test',
        subjectIds: safeStringList(raw.subjectIds, 20),
        chapterIds: safeStringList(raw.chapterIds, 100),
        testDate: normalizeTimestampValue(raw.testDate, safeFallback.slice(0, 10)),
        durationMinutes: clamp(raw.durationMinutes, 5, 600, 180),
        maxMarks: clamp(raw.maxMarks, 1, 2000, 100),
        obtainedMarks:
          typeof raw.obtainedMarks === 'number' && Number.isFinite(raw.obtainedMarks)
            ? clamp(raw.obtainedMarks, -500, 2000, 0)
            : undefined,
        correctCount: clamp(raw.correctCount, 0, 1000, 0),
        incorrectCount: clamp(raw.incorrectCount, 0, 1000, 0),
        unattemptedCount: clamp(raw.unattemptedCount, 0, 1000, 0),
        analysisNotes: typeof raw.analysisNotes === 'string' ? raw.analysisNotes : '',
        retestDate: normalizeTimestampValue(raw.retestDate, '') || undefined,
        status: raw.status ?? 'scheduled',
        auditHistory: Array.isArray(raw.auditHistory)
          ? raw.auditHistory.map((a) => ({
              ...(a as TestAuditEntry),
              editedAt: normalizeTimestampValue((a as TestAuditEntry).editedAt, safeFallback),
            }))
          : [],
        createdAt,
        updatedAt,
      } as TestRecord;

    case 'revisionRecords':
      return {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        subjectId: typeof raw.subjectId === 'string' ? raw.subjectId : '',
        chapterId: typeof raw.chapterId === 'string' ? raw.chapterId : '',
        topicTitle: typeof raw.topicTitle === 'string' ? raw.topicTitle : '',
        cycleNumber: clamp(raw.cycleNumber, 1, 20, 1),
        intervalDays: clamp(raw.intervalDays, 1, 365, 1),
        dueDate: normalizeTimestampValue(raw.dueDate, safeFallback.slice(0, 10)),
        completedDate: normalizeTimestampValue(raw.completedDate, '') || undefined,
        status: raw.status ?? 'pending',
        notes: typeof raw.notes === 'string' && raw.notes ? raw.notes : undefined,
        createdAt,
        updatedAt,
      } as RevisionRecord;

    case 'taskHistory':
      return {
        ...raw,
        id,
        userId: uid,
        plannerId: typeof raw.plannerId === 'string' ? raw.plannerId : '',
        taskId: typeof raw.taskId === 'string' ? raw.taskId : '',
        taskTitle: typeof raw.taskTitle === 'string' ? raw.taskTitle : '',
        action: raw.action ?? 'created',
        fromStatus: typeof raw.fromStatus === 'string' ? raw.fromStatus : undefined,
        toStatus: raw.toStatus ?? 'pending',
        reason: typeof raw.reason === 'string' && raw.reason ? raw.reason : undefined,
        timestamp: normalizeTimestampValue(raw.timestamp, createdAt || safeFallback),
        createdAt,
      } as TaskHistoryEntry;

    case 'customExamNotices':
      return {
        ...raw,
        id,
        userId: uid,
        title: typeof raw.title === 'string' ? raw.title : 'Exam Notice',
        examName: typeof raw.examName === 'string' ? raw.examName : 'Custom Exam',
        category: (raw.category as ExamUpdateItem['category']) ?? 'Official Notice',
        source: typeof raw.source === 'string' ? raw.source : 'Personal Note',
        publicationDate: normalizeTimestampValue(raw.publicationDate, safeFallback.slice(0, 10)),
        lastVerifiedDate: normalizeTimestampValue(raw.lastVerifiedDate, safeFallback.slice(0, 10)),
        sourceUrl: typeof raw.sourceUrl === 'string' ? raw.sourceUrl : '',
        summary: typeof raw.summary === 'string' ? raw.summary : '',
        isOfficial: false,
        createdAt,
      } as ExamUpdateItem;
  }
}

// ============================================================================
// Payload Builders (strictly matched to firestore.rules create vs update)
// ============================================================================

export function buildProfilePayloads(
  uid: string,
  profile: UserProfile,
  sentinels: SyncSentinels
): { create: Record<string, unknown>; update: Record<string, unknown> } {
  const mutable: Record<string, unknown> = stripUndefinedDeep({
    displayName: (profile.displayName || '').trim().slice(0, 120) || 'Student',
    educationLevel: (profile.educationLevel || '').slice(0, 80),
    board: (profile.board || '').slice(0, 80),
    country: (profile.country || '').slice(0, 80),
    preferredLanguage: profile.preferredLanguage === 'hi' ? 'hi' : 'en',
    timezone: (profile.timezone || 'Asia/Kolkata').slice(0, 64),
    dailyAvailableMinutes: clamp(profile.dailyAvailableMinutes, 30, 1440, 300),
    preferredStudyDays: safeIntRangeList(profile.preferredStudyDays, 0, 6, 7),
    defaultBreakDays: safeIntRangeList(profile.defaultBreakDays, 0, 6, 7),
    theme: profile.theme === 'dark' ? 'dark' : 'light',
    activePlannerId: (profile.activePlannerId || '').slice(0, 128),
    chapterWeights: isPlainObject(profile.chapterWeights)
      ? {
          lectures: clamp(profile.chapterWeights.lectures, 0, 100, 35),
          notes: clamp(profile.chapterWeights.notes, 0, 100, 15),
          practice: clamp(profile.chapterWeights.practice, 0, 100, 25),
          pyq: clamp(profile.chapterWeights.pyq, 0, 100, 15),
          revision: clamp(profile.chapterWeights.revision, 0, 100, 10),
        }
      : { lectures: 35, notes: 15, practice: 25, pyq: 15, revision: 10 },
    revisionIntervals:
      safeIntRangeList(profile.revisionIntervals, 1, 365, 10).length > 0
        ? safeIntRangeList(profile.revisionIntervals, 1, 365, 10)
        : [1, 3, 7, 21],
    notificationPrefs: isPlainObject(profile.notificationPrefs) ? profile.notificationPrefs : {},
    updatedAt: sentinels.serverTimestamp(),
  });

  return {
    create: {
      userId: uid,
      ...mutable,
      createdAt: sentinels.serverTimestamp(),
    },
    update: mutable,
  };
}

function buildPlannerPayloads(uid: string, p: Planner, sentinels: SyncSentinels) {
  const id = sanitizeId(p.id);
  const mutable = stripUndefinedDeep({
    name: (p.name || '').trim().slice(0, 140) || 'Study Planner',
    description: (p.description || '').slice(0, 500),
    status: p.status,
    isPrimary: Boolean(p.isPrimary),
    schedulingMode: p.schedulingMode,
    dailyCapacityMinutes: clamp(p.dailyCapacityMinutes, 30, 1440, 300),
    studyDays: safeIntRangeList(p.studyDays, 0, 6, 7),
    holidays: safeStringList(p.holidays, 120, 32),
    lastGeneratedAt: (p.lastGeneratedAt || '').slice(0, 64),
    updatedAt: sentinels.serverTimestamp(),
  });
  return {
    id,
    create: { id, userId: uid, ...mutable, createdAt: sentinels.serverTimestamp() },
    update: mutable,
  };
}

function buildExamProfilePayloads(uid: string, e: ExamProfile, sentinels: SyncSentinels) {
  const id = sanitizeId(e.id);
  const year = typeof e.targetYear === 'number' && Number.isFinite(e.targetYear)
    ? clamp(e.targetYear, 2024, 2040, 2027)
    : undefined;
  const mutable = stripUndefinedDeep({
    plannerId: sanitizeId(e.plannerId),
    name: (e.name || '').trim().slice(0, 120) || 'Exam',
    category: e.category,
    examType: (e.examType || '').slice(0, 64),
    targetDate: (e.targetDate || '2027-01-01').slice(0, 32) || '2027-01-01',
    ...(year !== undefined ? { targetYear: year } : {}),
    priority: e.priority,
    targetScore: (e.targetScore || '').slice(0, 64),
    status: e.status,
    updatedAt: sentinels.serverTimestamp(),
  });
  return {
    id,
    create: { id, userId: uid, ...mutable, createdAt: sentinels.serverTimestamp() },
    update: mutable,
  };
}

function buildSubjectPayloads(uid: string, s: Subject, sentinels: SyncSentinels) {
  const id = sanitizeId(s.id);
  const mutable = stripUndefinedDeep({
    plannerId: sanitizeId(s.plannerId),
    name: (s.name || '').trim().slice(0, 100) || 'Subject',
    category: (s.category || 'General').trim().slice(0, 60) || 'General',
    examProfileIds: safeStringList(s.examProfileIds, 20),
    priority: s.priority,
    targetCompletionDate: (s.targetCompletionDate || '').slice(0, 32),
    estimatedHours: clamp(s.estimatedHours, 0, 5000, 0),
    color: (s.color || '#2563EB').slice(0, 32),
    notes: (s.notes || '').slice(0, 1500),
    updatedAt: sentinels.serverTimestamp(),
  });
  return {
    id,
    create: { id, userId: uid, ...mutable, createdAt: sentinels.serverTimestamp() },
    update: mutable,
  };
}

function buildChapterPayloads(uid: string, c: Chapter, sentinels: SyncSentinels) {
  const id = sanitizeId(c.id);
  const mutable = stripUndefinedDeep({
    plannerId: sanitizeId(c.plannerId),
    subjectId: sanitizeId(c.subjectId),
    title: (c.title || '').trim().slice(0, 160) || 'Chapter',
    status: c.status,
    difficulty: c.difficulty,
    priority: c.priority,
    estimatedHours: clamp(c.estimatedHours, 0, 1000, 0),
    prerequisiteIds: safeStringList(c.prerequisiteIds, 20),
    subtopics: (c.subtopics || []).slice(0, 50),
    progress: {
      lectures: clamp(c.progress?.lectures, 0, 100, 0),
      notes: clamp(c.progress?.notes, 0, 100, 0),
      practice: clamp(c.progress?.practice, 0, 100, 0),
      pyq: clamp(c.progress?.pyq, 0, 100, 0),
      revision: clamp(c.progress?.revision, 0, 100, 0),
    },
    applicableComponents: c.applicableComponents,
    updatedAt: sentinels.serverTimestamp(),
  });
  return {
    id,
    create: { id, userId: uid, ...mutable, createdAt: sentinels.serverTimestamp() },
    update: mutable,
  };
}

function buildLecturePayloads(uid: string, l: Lecture, sentinels: SyncSentinels) {
  const id = sanitizeId(l.id);
  const mutable = stripUndefinedDeep({
    plannerId: sanitizeId(l.plannerId),
    subjectId: sanitizeId(l.subjectId),
    chapterId: sanitizeId(l.chapterId),
    title: (l.title || '').trim().slice(0, 200) || 'Lecture',
    teacherName: (l.teacherName || '').slice(0, 120),
    url: (l.url || '').slice(0, 500),
    durationMinutes: clamp(l.durationMinutes, 1, 1440, 60),
    playbackSpeed: clamp(l.playbackSpeed, 0.5, 4, 1),
    notesMinutes: clamp(l.notesMinutes, 0, 600, 0),
    watchedMinutes: clamp(l.watchedMinutes, 0, 1440, 0),
    resumePositionMinutes: clamp(l.resumePositionMinutes, 0, 1440, 0),
    scheduledDate: (l.scheduledDate || '').slice(0, 32),
    priority: l.priority,
    status: l.status,
    updatedAt: sentinels.serverTimestamp(),
  });
  return {
    id,
    create: { id, userId: uid, ...mutable, createdAt: sentinels.serverTimestamp() },
    update: mutable,
  };
}

function buildTaskPayloads(uid: string, t: StudyTask, sentinels: SyncSentinels) {
  const id = sanitizeId(t.id);
  const mutable = stripUndefinedDeep({
    plannerId: sanitizeId(t.plannerId),
    subjectId: (t.subjectId || '').slice(0, 128),
    chapterId: (t.chapterId || '').slice(0, 128),
    lectureId: (t.lectureId || '').slice(0, 128),
    date: (t.date || '2026-01-01').slice(0, 32),
    originalDate: (t.originalDate || t.date || '2026-01-01').slice(0, 32),
    taskType: t.taskType,
    title: (t.title || '').trim().slice(0, 200) || 'Study Task',
    estimatedMinutes: clamp(t.estimatedMinutes, 1, 720, 30),
    actualMinutes: clamp(t.actualMinutes, 0, 1440, 0),
    priority: t.priority,
    sequence: clamp(t.sequence, 0, 1000, 0),
    status: t.status,
    skipReason: (t.skipReason || '').slice(0, 300),
    isFixed: Boolean(t.isFixed),
    isManual: Boolean(t.isManual),
    updatedAt: sentinels.serverTimestamp(),
  });
  return {
    id,
    create: { id, userId: uid, ...mutable, createdAt: sentinels.serverTimestamp() },
    update: mutable,
  };
}

function buildDailyPlanPayloads(uid: string, dp: DailyPlan, sentinels: SyncSentinels) {
  const id = sanitizeId(dp.id);
  const removedTaskIds = dedupeStringList(dp.removedTaskIds);
  if (removedTaskIds.length > MAX_DAILY_PLAN_REMOVED_TASK_IDS) {
    throw new DailyPlanRemovedLimitError(id, removedTaskIds.length);
  }
  const removedSet = new Set(removedTaskIds);
  const taskIds = dedupeStringList(dp.taskIds, MAX_DAILY_PLAN_TASK_IDS).filter((tid) => !removedSet.has(tid));
  // Note: firestore.rules dailyPlans update affectedKeys allows:
  // ['capacityMinutes', 'taskIds', 'removedTaskIds', 'isLocked', 'updatedAt']
  const mutable = stripUndefinedDeep({
    capacityMinutes: clamp(dp.capacityMinutes, 30, 1440, 300),
    taskIds,
    removedTaskIds,
    isLocked: Boolean(dp.isLocked),
    updatedAt: sentinels.serverTimestamp(),
  });
  const createPayload = stripUndefinedDeep({
    id,
    userId: uid,
    plannerId: sanitizeId(dp.plannerId),
    date: (dp.date || '').slice(0, 32),
    capacityMinutes: mutable.capacityMinutes,
    taskIds: mutable.taskIds,
    ...(removedTaskIds.length > 0 ? { removedTaskIds } : {}),
    isLocked: mutable.isLocked,
    createdAt: sentinels.serverTimestamp(),
    updatedAt: sentinels.serverTimestamp(),
  });
  return {
    id,
    create: createPayload,
    update: mutable,
  };
}

function buildPracticePayloads(uid: string, p: PracticeRecord, sentinels: SyncSentinels) {
  const id = sanitizeId(p.id);
  const normalizedCounts = normalizePracticeStatusAndCounts({
    status: p.status,
    totalQuestions: p.totalQuestions,
    attemptedQuestions: p.attemptedQuestions,
    correctAnswers: p.correctAnswers,
    incorrectAnswers: p.incorrectAnswers,
    skippedQuestions: p.skippedQuestions,
  });
  const mutable = stripUndefinedDeep({
    plannerId: sanitizeId(p.plannerId),
    subjectId: sanitizeId(p.subjectId),
    chapterId: sanitizeId(p.chapterId),
    title: (p.title || '').trim().slice(0, 180) || 'Practice Set',
    practiceType: p.practiceType,
    totalQuestions: normalizedCounts.totalQuestions,
    attemptedQuestions: normalizedCounts.attemptedQuestions,
    correctAnswers: normalizedCounts.correctAnswers,
    incorrectAnswers: normalizedCounts.incorrectAnswers,
    skippedQuestions: normalizedCounts.skippedQuestions,
    difficulty: p.difficulty,
    resourceLink: (p.resourceLink || '').slice(0, 500),
    completionDate:
      normalizedCounts.status === 'pending' ? '' : (p.completionDate || '').slice(0, 32),
    status: normalizedCounts.status,
    updatedAt: sentinels.serverTimestamp(),
  });
  return {
    id,
    create: { id, userId: uid, ...mutable, createdAt: sentinels.serverTimestamp() },
    update: mutable,
  };
}

function buildTestPayloads(uid: string, test: TestRecord, sentinels: SyncSentinels) {
  const id = sanitizeId(test.id);
  const hasMarks = typeof test.obtainedMarks === 'number' && Number.isFinite(test.obtainedMarks);
  const baseMutable = stripUndefinedDeep({
    plannerId: sanitizeId(test.plannerId),
    examProfileId: (test.examProfileId || '').slice(0, 128),
    title: (test.title || '').trim().slice(0, 180) || 'Mock Test',
    subjectIds: safeStringList(test.subjectIds, 20),
    chapterIds: safeStringList(test.chapterIds, 100),
    testDate: (test.testDate || '').slice(0, 32),
    durationMinutes: clamp(test.durationMinutes, 5, 600, 60),
    maxMarks: clamp(test.maxMarks, 1, 2000, 100),
    correctCount: clamp(test.correctCount, 0, 1000, 0),
    incorrectCount: clamp(test.incorrectCount, 0, 1000, 0),
    unattemptedCount: clamp(test.unattemptedCount, 0, 1000, 0),
    analysisNotes: (test.analysisNotes || '').slice(0, 2000),
    retestDate: (test.retestDate || '').slice(0, 32),
    status: test.status,
    auditHistory: (test.auditHistory || []).slice(0, 50),
    updatedAt: sentinels.serverTimestamp(),
  });

  const createPayload = {
    id,
    userId: uid,
    ...baseMutable,
    ...(hasMarks ? { obtainedMarks: clamp(test.obtainedMarks, -500, 2000, 0) } : {}),
    createdAt: sentinels.serverTimestamp(),
  };

  const updatePayload = {
    ...baseMutable,
    ...(hasMarks
      ? { obtainedMarks: clamp(test.obtainedMarks, -500, 2000, 0) }
      : { obtainedMarks: sentinels.deleteField() }),
  };

  return { id, create: createPayload, update: updatePayload };
}

function buildRevisionPayloads(uid: string, rev: RevisionRecord, sentinels: SyncSentinels) {
  const id = sanitizeId(rev.id);
  // Note: firestore.rules revisionRecords update affectedKeys allows ONLY:
  // ['topicTitle', 'cycleNumber', 'intervalDays', 'dueDate', 'completedDate', 'status', 'notes', 'updatedAt']
  const mutable = stripUndefinedDeep({
    topicTitle: (rev.topicTitle || '').slice(0, 180),
    cycleNumber: clamp(rev.cycleNumber, 1, 20, 1),
    intervalDays: clamp(rev.intervalDays, 1, 365, 1),
    dueDate: (rev.dueDate || '').slice(0, 32),
    completedDate: (rev.completedDate || '').slice(0, 32),
    status: rev.status,
    notes: (rev.notes || '').slice(0, 1000),
    updatedAt: sentinels.serverTimestamp(),
  });
  return {
    id,
    create: {
      id,
      userId: uid,
      plannerId: sanitizeId(rev.plannerId),
      subjectId: sanitizeId(rev.subjectId),
      chapterId: sanitizeId(rev.chapterId),
      ...mutable,
      createdAt: sentinels.serverTimestamp(),
    },
    update: mutable,
  };
}

function buildTaskHistoryCreatePayload(uid: string, h: TaskHistoryEntry, sentinels: SyncSentinels) {
  const id = sanitizeId(h.id);
  return {
    id,
    create: stripUndefinedDeep({
      id,
      userId: uid,
      plannerId: sanitizeId(h.plannerId),
      taskId: sanitizeId(h.taskId),
      taskTitle: (h.taskTitle || '').slice(0, 200),
      action: (h.action || 'created').slice(0, 64),
      ...(h.fromStatus ? { fromStatus: h.fromStatus.slice(0, 32) } : {}),
      toStatus: (h.toStatus || 'pending').slice(0, 32),
      ...(h.reason ? { reason: h.reason.slice(0, 300) } : {}),
      timestamp: (h.timestamp || new Date().toISOString()).slice(0, 64),
      createdAt: sentinels.serverTimestamp(),
    }),
  };
}

function buildCustomExamNoticeCreatePayload(uid: string, n: ExamUpdateItem, sentinels: SyncSentinels) {
  const id = sanitizeId(n.id);
  return {
    id,
    create: stripUndefinedDeep({
      id,
      userId: uid,
      title: (n.title || '').trim().slice(0, 200) || 'Exam Notice',
      examName: (n.examName || '').trim().slice(0, 80) || 'Custom Exam',
      category: (n.category || 'Official Notice').slice(0, 60),
      source: (n.source || 'Personal Note').slice(0, 120),
      publicationDate: (n.publicationDate || '').slice(0, 32),
      lastVerifiedDate: (n.lastVerifiedDate || '').slice(0, 32),
      sourceUrl: (n.sourceUrl || '').slice(0, 500),
      summary: (n.summary || '').slice(0, 1000),
      isOfficial: false,
      createdAt: sentinels.serverTimestamp(),
    }),
  };
}

// ============================================================================
// Sync Planning, Deletion Reconciliation & Execution
// ============================================================================

export interface CollectKeysOptions {
  excludeCollections?: ReadonlySet<SubcollectionName>;
}

export function collectWorkspaceDocKeys(
  state: StudyWorkspaceState,
  options?: CollectKeysOptions
): Set<string> {
  const keys = new Set<string>();
  const exclude = options?.excludeCollections;
  const addItems = (col: SubcollectionName, items: Array<{ id: string }> | undefined) => {
    if (exclude?.has(col)) return;
    for (const item of items || []) {
      keys.add(deleteKey(col, item.id));
    }
  };
  addItems('planners', state.planners);
  addItems('examProfiles', state.examProfiles);
  addItems('subjects', state.subjects);
  addItems('chapters', state.chapters);
  addItems('lectures', state.lectures);
  addItems('tasks', state.tasks);
  addItems('dailyPlans', state.dailyPlans);
  addItems('practiceRecords', state.practiceRecords);
  addItems('tests', state.tests);
  addItems('revisionRecords', state.revisionRecords);
  addItems('taskHistory', state.taskHistory);
  addItems('customExamNotices', state.customExamNotices);
  return keys;
}

export function normalizeWorkspaceOwnership(
  workspace: StudyWorkspaceState,
  targetUid: string
): StudyWorkspaceState {
  const stamp = <T extends { userId?: string }>(items: T[] | undefined): T[] =>
    (items || []).map((item) => ({ ...item, userId: targetUid }));

  return {
    ...workspace,
    profile: {
      ...workspace.profile,
      userId: targetUid,
    },
    planners: stamp(workspace.planners),
    examProfiles: stamp(workspace.examProfiles),
    subjects: stamp(workspace.subjects),
    chapters: stamp(workspace.chapters),
    lectures: stamp(workspace.lectures),
    tasks: stamp(workspace.tasks),
    dailyPlans: stamp(workspace.dailyPlans),
    practiceRecords: stamp(workspace.practiceRecords),
    tests: stamp(workspace.tests),
    revisionRecords: stamp(workspace.revisionRecords),
    taskHistory: stamp(workspace.taskHistory),
    customExamNotices: stamp(workspace.customExamNotices),
  };
}

const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const YYYY_MM_DD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):(\d{2}))?$/;

const ALLOWED_PREFERRED_LANGUAGES = new Set(['en', 'hi']);
const ALLOWED_THEMES = new Set(['light', 'dark']);
const ALLOWED_PLANNER_STATUSES = new Set(['active', 'paused', 'archived', 'completed']);
const ALLOWED_SCHEDULING_MODES = new Set([
  'balanced',
  'deadline',
  'backlog_recovery',
  'revision',
  'custom',
]);
const ALLOWED_EXAM_CATEGORIES = new Set(['Entrance', 'Board', 'Other']);
const ALLOWED_EXAM_PRIORITIES = new Set(['primary', 'secondary']);
const ALLOWED_EXAM_STATUSES = new Set(['active', 'paused', 'completed']);
const ALLOWED_PRIORITIES = new Set(['high', 'medium', 'low']);
const ALLOWED_TASK_PRIORITIES = new Set(['urgent', 'high', 'medium', 'low']);
const ALLOWED_CHAPTER_STATUSES = new Set([
  'not_started',
  'in_progress',
  'completed',
  'needs_revision',
  'on_hold',
]);
const ALLOWED_DIFFICULTIES = new Set(['easy', 'medium', 'hard']);
const ALLOWED_LECTURE_STATUSES = new Set(['not_started', 'in_progress', 'completed', 'skipped']);
const ALLOWED_TASK_TYPES = new Set([
  'lecture',
  'notes',
  'practice',
  'pyq',
  'test',
  'revision',
  'review',
  'custom',
]);
const ALLOWED_TASK_STATUSES = new Set([
  'pending',
  'in_progress',
  'completed',
  'skipped',
  'deferred',
]);
const ALLOWED_PRACTICE_TYPES = new Set(['dpp', 'assignment', 'worksheet', 'pyq']);
const ALLOWED_TEST_STATUSES = new Set(['scheduled', 'completed']);
const ALLOWED_REVISION_STATUSES = new Set(['pending', 'completed', 'overdue']);
const ALLOWED_TASK_HISTORY_ACTIONS = new Set([
  'created',
  'started',
  'paused',
  'completed',
  'undone',
  'skipped',
  'rescheduled',
  'deferred',
  'recovered',
]);
const ALLOWED_EXAM_NOTICE_CATEGORIES = new Set([
  'Application',
  'Registration',
  'Admit Card',
  'Exam Date',
  'Answer Key',
  'Result',
  'Syllabus',
  'Official Notice',
]);

const MAX_CHAPTER_SUBTOPICS = 50;
const MAX_TEST_AUDIT_HISTORY = 50;

function isNonEmptyTrimmedString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

function isValidDateOnlyString(value: string): boolean {
  const match = YYYY_MM_DD_RE.exec(value);
  if (!match) return false;
  return isRealCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

function isValidTimestampInput(
  value: unknown,
  options: { allowEmpty: boolean; allowNull: boolean }
): boolean {
  if (value === undefined) return true;
  if (value === null) return options.allowNull;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return options.allowEmpty;
    const ymd = YYYY_MM_DD_RE.exec(trimmed);
    if (ymd) {
      return isRealCalendarDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
    }
    const iso = ISO_TIMESTAMP_RE.exec(trimmed);
    if (!iso) {
      return false;
    }
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    const hour = Number(iso[4]);
    const minute = Number(iso[5]);
    const second = iso[6] !== undefined ? Number(iso[6]) : 0;
    if (!isRealCalendarDate(year, month, day)) {
      return false;
    }
    if (hour > 23 || minute > 59 || second > 59) {
      return false;
    }
    if (iso[9] !== undefined) {
      const offsetHour = Number(iso[10]);
      const offsetMinute = Number(iso[11]);
      if (offsetHour > 23 || offsetMinute > 59) {
        return false;
      }
    }
    return !Number.isNaN(Date.parse(trimmed));
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && !Number.isNaN(new Date(value).getTime());
  }
  if (value instanceof Date) {
    return !Number.isNaN(value.getTime());
  }
  if (typeof value === 'object') {
    const obj = value as {
      toDate?: unknown;
      seconds?: unknown;
      nanoseconds?: unknown;
      _seconds?: unknown;
      _nanoseconds?: unknown;
    };
    if (typeof obj.toDate === 'function') {
      try {
        const d = (obj.toDate as () => unknown)();
        return d instanceof Date && !Number.isNaN(d.getTime());
      } catch {
        return false;
      }
    }
    const sec = obj.seconds !== undefined ? obj.seconds : obj._seconds;
    const ns = obj.nanoseconds !== undefined ? obj.nanoseconds : obj._nanoseconds;
    if (typeof sec === 'number' && Number.isFinite(sec)) {
      if (ns !== undefined && (typeof ns !== 'number' || !Number.isFinite(ns))) return false;
      const ms = sec * 1000 + Math.floor(((ns as number | undefined) ?? 0) / 1e6);
      return !Number.isNaN(new Date(ms).getTime());
    }
  }
  return false;
}

function findDangerousKeyOrCycle(
  value: unknown,
  path: string,
  activeAncestors: WeakSet<object>
): string | null {
  if (value === null || typeof value !== 'object') return null;
  if (value instanceof Date) return null;
  if (activeAncestors.has(value)) {
    return `Invalid backup file structure: circular reference detected at "${path}".`;
  }
  activeAncestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const err = findDangerousKeyOrCycle(value[i], `${path}[${i}]`, activeAncestors);
        if (err) return err;
      }
      return null;
    }
    for (const protoKey of DANGEROUS_PROTO_KEYS) {
      if (Object.prototype.hasOwnProperty.call(value, protoKey)) {
        return `Invalid backup file structure: disallowed key "${protoKey}" at "${path}".`;
      }
    }
    for (const key of Object.keys(value)) {
      if (DANGEROUS_PROTO_KEYS.has(key)) {
        return `Invalid backup file structure: disallowed key "${key}" at "${path}".`;
      }
      const err = findDangerousKeyOrCycle(
        (value as Record<string, unknown>)[key],
        `${path}.${key}`,
        activeAncestors
      );
      if (err) return err;
    }
    return null;
  } finally {
    activeAncestors.delete(value);
  }
}

function checkOptionalString(
  obj: Record<string, unknown>,
  field: string,
  label: string
): string | null {
  const val = obj[field];
  if (val !== undefined && typeof val !== 'string') {
    return `Invalid backup file structure: ${label}.${field} must be a string.`;
  }
  return null;
}

function checkOptionalEnum(
  obj: Record<string, unknown>,
  field: string,
  allowed: ReadonlySet<string>,
  label: string
): string | null {
  const val = obj[field];
  if (val === undefined) return null;
  if (typeof val !== 'string' || !allowed.has(val)) {
    return `Invalid backup file structure: ${label}.${field} has invalid value.`;
  }
  return null;
}

function checkOptionalTimestamp(
  obj: Record<string, unknown>,
  field: string,
  label: string,
  options: { allowEmpty: boolean; allowNull: boolean }
): string | null {
  const val = obj[field];
  if (!isValidTimestampInput(val, options)) {
    return `Invalid backup file structure: ${label}.${field} is not a valid date or timestamp.`;
  }
  return null;
}

function checkOptionalStringArray(
  obj: Record<string, unknown>,
  field: string,
  label: string,
  requireNonEmpty: boolean
): string | null {
  const val = obj[field];
  if (val === undefined) return null;
  if (!Array.isArray(val)) {
    return `Invalid backup file structure: ${label}.${field} must be an array.`;
  }
  for (let i = 0; i < val.length; i++) {
    const item = val[i];
    if (typeof item !== 'string' || (requireNonEmpty && item.trim().length === 0)) {
      return `Invalid backup file structure: ${label}.${field}[${i}] must be a ${requireNonEmpty ? 'non-empty ' : ''}string.`;
    }
  }
  return null;
}

function checkOptionalArray(
  obj: Record<string, unknown>,
  field: string,
  label: string
): string | null {
  const val = obj[field];
  if (val !== undefined && !Array.isArray(val)) {
    return `Invalid backup file structure: ${label}.${field} must be an array.`;
  }
  return null;
}

/**
 * Pure, deterministic, non-throwing preflight validator executed before backup normalization.
 * Preserves existing R-01 practiceRecords.status normalization policy (Option A) and
 * 0.2B.2B-G01 numeric clamping behavior while strictly rejecting structural, ID, enum,
 * date/timestamp, string-type, prototype-key, nested-array, and broken-reference defects.
 */
export function validateBackupBeforeNormalize(
  raw: unknown
): { ok: true } | { ok: false; error: string } {
  try {
    if (!isPlainObject(raw)) {
      return { ok: false, error: 'Invalid backup file structure: root must be a JSON object.' };
    }

    const unsafeErr = findDangerousKeyOrCycle(raw, 'root', new WeakSet<object>());
    if (unsafeErr) {
      return { ok: false, error: unsafeErr };
    }

    if (raw.schemaVersion !== undefined) {
      if (
        typeof raw.schemaVersion !== 'number' ||
        !Number.isFinite(raw.schemaVersion) ||
        !Number.isInteger(raw.schemaVersion) ||
        raw.schemaVersion !== 1
      ) {
        return {
          ok: false,
          error: 'Invalid backup file structure: unsupported schemaVersion (expected 1).',
        };
      }
    }

    if (!isPlainObject(raw.profile)) {
      return { ok: false, error: 'Invalid backup file structure: missing profile.' };
    }
    const profile = raw.profile;

    for (const field of [
      'displayName',
      'educationLevel',
      'board',
      'country',
      'timezone',
      'activePlannerId',
    ]) {
      const err = checkOptionalString(profile, field, 'profile');
      if (err) return { ok: false, error: err };
    }
    const profLangErr = checkOptionalEnum(
      profile,
      'preferredLanguage',
      ALLOWED_PREFERRED_LANGUAGES,
      'profile'
    );
    if (profLangErr) return { ok: false, error: profLangErr };
    const profThemeErr = checkOptionalEnum(profile, 'theme', ALLOWED_THEMES, 'profile');
    if (profThemeErr) return { ok: false, error: profThemeErr };

    for (const field of ['preferredStudyDays', 'defaultBreakDays', 'revisionIntervals']) {
      const err = checkOptionalArray(profile, field, 'profile');
      if (err) return { ok: false, error: err };
    }
    if (profile.chapterWeights !== undefined && !isPlainObject(profile.chapterWeights)) {
      return { ok: false, error: 'Invalid backup file structure: profile.chapterWeights must be an object.' };
    }
    if (profile.notificationPrefs !== undefined) {
      if (!isPlainObject(profile.notificationPrefs)) {
        return {
          ok: false,
          error: 'Invalid backup file structure: profile.notificationPrefs must be an object.',
        };
      }
      for (const field of ['dailyReminderTime', 'quietHoursStart', 'quietHoursEnd']) {
        const err = checkOptionalString(profile.notificationPrefs, field, 'profile.notificationPrefs');
        if (err) return { ok: false, error: err };
      }
    }
    for (const field of ['createdAt', 'updatedAt']) {
      const err = checkOptionalTimestamp(profile, field, 'profile', {
        allowEmpty: true,
        allowNull: true,
      });
      if (err) return { ok: false, error: err };
    }

    if (!Array.isArray(raw.planners) || raw.planners.length === 0) {
      return { ok: false, error: 'Invalid backup file structure: missing planners.' };
    }

    const otherCollections: Array<Exclude<SubcollectionName, 'planners'>> = [
      'examProfiles',
      'subjects',
      'chapters',
      'lectures',
      'tasks',
      'dailyPlans',
      'practiceRecords',
      'tests',
      'revisionRecords',
      'taskHistory',
      'customExamNotices',
    ];

    for (const field of otherCollections) {
      const val = raw[field];
      if (val !== undefined && !Array.isArray(val)) {
        return { ok: false, error: `Invalid backup file structure: "${field}" must be an array.` };
      }
    }

    const getList = (col: SubcollectionName): unknown[] => {
      const val = raw[col];
      return Array.isArray(val) ? val : [];
    };

    // Pass 1: Validate plain objects, non-empty string IDs, and per-collection post-sanitizeId uniqueness.
    const plannerIds = new Set<string>();
    const examProfilePlannerById = new Map<string, string>();
    const subjectPlannerById = new Map<string, string>();
    const chapterInfoById = new Map<string, { plannerId: string; subjectId: string }>();
    const lecturePlannerById = new Map<string, string>();

    for (const col of SUBCOLLECTIONS) {
      const list = getList(col);
      const seenIds = new Set<string>();
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!isPlainObject(item)) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${col}[${i}] must be a JSON object.`,
          };
        }
        if (!isNonEmptyTrimmedString(item.id)) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${col}[${i}] missing valid non-empty string id.`,
          };
        }
        const sanitizedId = sanitizeId(item.id);
        if (seenIds.has(sanitizedId)) {
          return {
            ok: false,
            error: `Invalid backup file structure: duplicate id "${sanitizedId}" in "${col}".`,
          };
        }
        seenIds.add(sanitizedId);

        if (col === 'planners') {
          plannerIds.add(sanitizedId);
        } else if (col !== 'taskHistory' && col !== 'customExamNotices') {
          if (!isNonEmptyTrimmedString(item.plannerId)) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${col}[${i}].plannerId must be a non-empty string.`,
            };
          }
          const sanitizedPlannerId = sanitizeId(item.plannerId);
          if (!plannerIds.has(sanitizedPlannerId)) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${col}[${i}].plannerId "${item.plannerId}" does not reference an existing planner.`,
            };
          }
          if (col === 'examProfiles') {
            examProfilePlannerById.set(sanitizedId, sanitizedPlannerId);
          } else if (col === 'subjects') {
            subjectPlannerById.set(sanitizedId, sanitizedPlannerId);
          } else if (col === 'chapters') {
            if (!isNonEmptyTrimmedString(item.subjectId)) {
              return {
                ok: false,
                error: `Invalid backup file structure: chapters[${i}].subjectId must be a non-empty string.`,
              };
            }
            chapterInfoById.set(sanitizedId, {
              plannerId: sanitizedPlannerId,
              subjectId: sanitizeId(item.subjectId),
            });
          } else if (col === 'lectures') {
            lecturePlannerById.set(sanitizedId, sanitizedPlannerId);
          }
        }
      }
    }

    // Pass 2: Validate fields, enums, dates/timestamps, nested structures, and cross-collection references.
    const planners = getList('planners') as Record<string, unknown>[];
    for (let i = 0; i < planners.length; i++) {
      const p = planners[i];
      const label = `planners[${i}]`;
      for (const field of ['name', 'description']) {
        const err = checkOptionalString(p, field, label);
        if (err) return { ok: false, error: err };
      }
      const statusErr = checkOptionalEnum(p, 'status', ALLOWED_PLANNER_STATUSES, label);
      if (statusErr) return { ok: false, error: statusErr };
      const modeErr = checkOptionalEnum(p, 'schedulingMode', ALLOWED_SCHEDULING_MODES, label);
      if (modeErr) return { ok: false, error: modeErr };
      const studyDaysErr = checkOptionalArray(p, 'studyDays', label);
      if (studyDaysErr) return { ok: false, error: studyDaysErr };
      if (p.holidays !== undefined) {
        if (!Array.isArray(p.holidays)) {
          return { ok: false, error: `Invalid backup file structure: ${label}.holidays must be an array.` };
        }
        for (let j = 0; j < p.holidays.length; j++) {
          const h = p.holidays[j];
          if (typeof h !== 'string' || !isValidDateOnlyString(h)) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.holidays[${j}] must be a valid YYYY-MM-DD date.`,
            };
          }
        }
      }
      for (const field of ['lastGeneratedAt', 'createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(p, field, label, { allowEmpty: true, allowNull: true });
        if (err) return { ok: false, error: err };
      }
    }

    const examProfiles = getList('examProfiles') as Record<string, unknown>[];
    for (let i = 0; i < examProfiles.length; i++) {
      const e = examProfiles[i];
      const label = `examProfiles[${i}]`;
      for (const field of ['name', 'examType', 'targetScore']) {
        const err = checkOptionalString(e, field, label);
        if (err) return { ok: false, error: err };
      }
      const catErr = checkOptionalEnum(e, 'category', ALLOWED_EXAM_CATEGORIES, label);
      if (catErr) return { ok: false, error: catErr };
      const prioErr = checkOptionalEnum(e, 'priority', ALLOWED_EXAM_PRIORITIES, label);
      if (prioErr) return { ok: false, error: prioErr };
      const statusErr = checkOptionalEnum(e, 'status', ALLOWED_EXAM_STATUSES, label);
      if (statusErr) return { ok: false, error: statusErr };
      const targetDateErr = checkOptionalTimestamp(e, 'targetDate', label, {
        allowEmpty: false,
        allowNull: false,
      });
      if (targetDateErr) return { ok: false, error: targetDateErr };
      for (const field of ['createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(e, field, label, { allowEmpty: true, allowNull: true });
        if (err) return { ok: false, error: err };
      }
    }

    const subjects = getList('subjects') as Record<string, unknown>[];
    for (let i = 0; i < subjects.length; i++) {
      const s = subjects[i];
      const label = `subjects[${i}]`;
      const sPlannerId = sanitizeId(s.plannerId as string);
      for (const field of ['name', 'category', 'color', 'notes']) {
        const err = checkOptionalString(s, field, label);
        if (err) return { ok: false, error: err };
      }
      const prioErr = checkOptionalEnum(s, 'priority', ALLOWED_PRIORITIES, label);
      if (prioErr) return { ok: false, error: prioErr };
      const epArrErr = checkOptionalStringArray(s, 'examProfileIds', label, true);
      if (epArrErr) return { ok: false, error: epArrErr };
      if (Array.isArray(s.examProfileIds)) {
        for (let j = 0; j < s.examProfileIds.length; j++) {
          const epId = s.examProfileIds[j] as string;
          const targetPlanner = examProfilePlannerById.get(sanitizeId(epId));
          if (!targetPlanner) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.examProfileIds[${j}] "${epId}" does not reference an existing examProfile.`,
            };
          }
          if (targetPlanner !== sPlannerId) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.examProfileIds[${j}] "${epId}" belongs to a different planner.`,
            };
          }
        }
      }
      for (const field of ['targetCompletionDate', 'createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(s, field, label, { allowEmpty: true, allowNull: true });
        if (err) return { ok: false, error: err };
      }
    }

    const chapters = getList('chapters') as Record<string, unknown>[];
    for (let i = 0; i < chapters.length; i++) {
      const c = chapters[i];
      const label = `chapters[${i}]`;
      const cId = sanitizeId(c.id as string);
      const cPlannerId = sanitizeId(c.plannerId as string);
      const cSubjectId = sanitizeId(c.subjectId as string);
      const subjectPlanner = subjectPlannerById.get(cSubjectId);
      if (!subjectPlanner) {
        return {
          ok: false,
          error: `Invalid backup file structure: ${label}.subjectId "${c.subjectId}" does not reference an existing subject.`,
        };
      }
      if (subjectPlanner !== cPlannerId) {
        return {
          ok: false,
          error: `Invalid backup file structure: ${label}.subjectId "${c.subjectId}" belongs to a different planner.`,
        };
      }
      const titleErr = checkOptionalString(c, 'title', label);
      if (titleErr) return { ok: false, error: titleErr };
      const statusErr = checkOptionalEnum(c, 'status', ALLOWED_CHAPTER_STATUSES, label);
      if (statusErr) return { ok: false, error: statusErr };
      const diffErr = checkOptionalEnum(c, 'difficulty', ALLOWED_DIFFICULTIES, label);
      if (diffErr) return { ok: false, error: diffErr };
      const prioErr = checkOptionalEnum(c, 'priority', ALLOWED_PRIORITIES, label);
      if (prioErr) return { ok: false, error: prioErr };

      if (c.progress !== undefined && !isPlainObject(c.progress)) {
        return { ok: false, error: `Invalid backup file structure: ${label}.progress must be an object.` };
      }
      if (c.applicableComponents !== undefined && !isPlainObject(c.applicableComponents)) {
        return {
          ok: false,
          error: `Invalid backup file structure: ${label}.applicableComponents must be an object.`,
        };
      }

      const prereqErr = checkOptionalStringArray(c, 'prerequisiteIds', label, true);
      if (prereqErr) return { ok: false, error: prereqErr };
      if (Array.isArray(c.prerequisiteIds)) {
        for (let j = 0; j < c.prerequisiteIds.length; j++) {
          const preId = c.prerequisiteIds[j] as string;
          const sanitizedPre = sanitizeId(preId);
          if (sanitizedPre === cId) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.prerequisiteIds[${j}] cannot reference itself.`,
            };
          }
          const preInfo = chapterInfoById.get(sanitizedPre);
          if (!preInfo) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.prerequisiteIds[${j}] "${preId}" does not reference an existing chapter.`,
            };
          }
          if (preInfo.plannerId !== cPlannerId) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.prerequisiteIds[${j}] "${preId}" belongs to a different planner.`,
            };
          }
        }
      }

      if (c.subtopics !== undefined) {
        if (!Array.isArray(c.subtopics)) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.subtopics must be an array.`,
          };
        }
        if (c.subtopics.length > MAX_CHAPTER_SUBTOPICS) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.subtopics exceeds maximum length of ${MAX_CHAPTER_SUBTOPICS}.`,
          };
        }
        const seenSubtopicIds = new Set<string>();
        for (let j = 0; j < c.subtopics.length; j++) {
          const st = c.subtopics[j];
          if (!isPlainObject(st)) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.subtopics[${j}] must be an object.`,
            };
          }
          if (!isNonEmptyTrimmedString(st.id)) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.subtopics[${j}].id must be a non-empty string.`,
            };
          }
          const stKey = st.id.trim();
          if (seenSubtopicIds.has(stKey)) {
            return {
              ok: false,
              error: `Invalid backup file structure: duplicate subtopic id "${stKey}" in ${label}.`,
            };
          }
          seenSubtopicIds.add(stKey);
          if (typeof st.title !== 'string') {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.subtopics[${j}].title must be a string.`,
            };
          }
          if (typeof st.completed !== 'boolean') {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.subtopics[${j}].completed must be a boolean.`,
            };
          }
        }
      }

      for (const field of ['createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(c, field, label, { allowEmpty: true, allowNull: true });
        if (err) return { ok: false, error: err };
      }
    }

    // Lectures, practiceRecords, and revisionRecords require subjectId/chapterId to exist;
    // foreign-planner targets in another existing planner are tolerated per Task 0.2B.7B.
    const checkLegacyTolerantSubjectAndChapter = (
      rec: Record<string, unknown>,
      label: string
    ): string | null => {
      if (!isNonEmptyTrimmedString(rec.subjectId)) {
        return `Invalid backup file structure: ${label}.subjectId must be a non-empty string.`;
      }
      if (!subjectPlannerById.has(sanitizeId(rec.subjectId))) {
        return `Invalid backup file structure: ${label}.subjectId "${rec.subjectId}" does not reference an existing subject.`;
      }
      if (!isNonEmptyTrimmedString(rec.chapterId)) {
        return `Invalid backup file structure: ${label}.chapterId must be a non-empty string.`;
      }
      if (!chapterInfoById.has(sanitizeId(rec.chapterId))) {
        return `Invalid backup file structure: ${label}.chapterId "${rec.chapterId}" does not reference an existing chapter.`;
      }
      return null;
    };

    const lectures = getList('lectures') as Record<string, unknown>[];
    for (let i = 0; i < lectures.length; i++) {
      const l = lectures[i];
      const label = `lectures[${i}]`;
      const refErr = checkLegacyTolerantSubjectAndChapter(l, label);
      if (refErr) return { ok: false, error: refErr };
      for (const field of ['title', 'teacherName', 'url']) {
        const err = checkOptionalString(l, field, label);
        if (err) return { ok: false, error: err };
      }
      const prioErr = checkOptionalEnum(l, 'priority', ALLOWED_PRIORITIES, label);
      if (prioErr) return { ok: false, error: prioErr };
      const statusErr = checkOptionalEnum(l, 'status', ALLOWED_LECTURE_STATUSES, label);
      if (statusErr) return { ok: false, error: statusErr };
      for (const field of ['scheduledDate', 'createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(l, field, label, { allowEmpty: true, allowNull: true });
        if (err) return { ok: false, error: err };
      }
    }

    const tasks = getList('tasks') as Record<string, unknown>[];
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      const label = `tasks[${i}]`;
      const tPlannerId = sanitizeId(t.plannerId as string);
      for (const field of ['title', 'skipReason']) {
        const err = checkOptionalString(t, field, label);
        if (err) return { ok: false, error: err };
      }
      const typeErr = checkOptionalEnum(t, 'taskType', ALLOWED_TASK_TYPES, label);
      if (typeErr) return { ok: false, error: typeErr };
      const prioErr = checkOptionalEnum(t, 'priority', ALLOWED_TASK_PRIORITIES, label);
      if (prioErr) return { ok: false, error: prioErr };
      const statusErr = checkOptionalEnum(t, 'status', ALLOWED_TASK_STATUSES, label);
      if (statusErr) return { ok: false, error: statusErr };

      for (const optRef of [
        { field: 'subjectId', lookup: (id: string) => subjectPlannerById.get(id) },
        { field: 'chapterId', lookup: (id: string) => chapterInfoById.get(id)?.plannerId },
        { field: 'lectureId', lookup: (id: string) => lecturePlannerById.get(id) },
      ]) {
        const refVal = t[optRef.field];
        if (refVal === undefined || refVal === null || refVal === '') continue;
        if (typeof refVal !== 'string' || refVal.trim().length === 0) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.${optRef.field} must be a valid string reference.`,
          };
        }
        const targetPlanner = optRef.lookup(sanitizeId(refVal));
        if (!targetPlanner) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.${optRef.field} "${refVal}" does not reference an existing record.`,
          };
        }
        if (targetPlanner !== tPlannerId) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.${optRef.field} "${refVal}" belongs to a different planner.`,
          };
        }
      }

      for (const field of ['date', 'originalDate']) {
        const err = checkOptionalTimestamp(t, field, label, {
          allowEmpty: false,
          allowNull: false,
        });
        if (err) return { ok: false, error: err };
      }
      for (const field of ['createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(t, field, label, { allowEmpty: true, allowNull: true });
        if (err) return { ok: false, error: err };
      }
    }

    const dailyPlans = getList('dailyPlans') as Record<string, unknown>[];
    for (let i = 0; i < dailyPlans.length; i++) {
      const dp = dailyPlans[i];
      const label = `dailyPlans[${i}]`;
      const dateErr = checkOptionalTimestamp(dp, 'date', label, {
        allowEmpty: false,
        allowNull: false,
      });
      if (dateErr) return { ok: false, error: dateErr };
      const taskIdsErr = checkOptionalStringArray(dp, 'taskIds', label, true);
      if (taskIdsErr) return { ok: false, error: taskIdsErr };
      const removedErr = checkOptionalStringArray(dp, 'removedTaskIds', label, true);
      if (removedErr) return { ok: false, error: removedErr };
      if (Array.isArray(dp.removedTaskIds)) {
        const dedupedRemoved = dedupeStringList(dp.removedTaskIds);
        if (dedupedRemoved.length > MAX_DAILY_PLAN_REMOVED_TASK_IDS) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.removedTaskIds has ${dedupedRemoved.length} unique entries, exceeding maximum of ${MAX_DAILY_PLAN_REMOVED_TASK_IDS}.`,
          };
        }
      }
      for (const field of ['createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(dp, field, label, { allowEmpty: true, allowNull: true });
        if (err) return { ok: false, error: err };
      }
    }

    const practiceRecords = getList('practiceRecords') as Record<string, unknown>[];
    for (let i = 0; i < practiceRecords.length; i++) {
      const pr = practiceRecords[i];
      const label = `practiceRecords[${i}]`;
      const refErr = checkLegacyTolerantSubjectAndChapter(pr, label);
      if (refErr) return { ok: false, error: refErr };
      for (const field of ['title', 'resourceLink']) {
        const err = checkOptionalString(pr, field, label);
        if (err) return { ok: false, error: err };
      }
      const typeErr = checkOptionalEnum(pr, 'practiceType', ALLOWED_PRACTICE_TYPES, label);
      if (typeErr) return { ok: false, error: typeErr };
      const diffErr = checkOptionalEnum(pr, 'difficulty', ALLOWED_DIFFICULTIES, label);
      if (diffErr) return { ok: false, error: diffErr };
      // Note: practiceRecords.status is intentionally NOT rejected here per Owner Decision A
      // (preserves R-01 normalization: 'completed' stays 'completed', every other status -> 'pending').
      for (const field of ['completionDate', 'createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(pr, field, label, { allowEmpty: true, allowNull: true });
        if (err) return { ok: false, error: err };
      }
    }

    const tests = getList('tests') as Record<string, unknown>[];
    for (let i = 0; i < tests.length; i++) {
      const testRec = tests[i];
      const label = `tests[${i}]`;
      const testPlannerId = sanitizeId(testRec.plannerId as string);
      for (const field of ['title', 'analysisNotes']) {
        const err = checkOptionalString(testRec, field, label);
        if (err) return { ok: false, error: err };
      }
      const statusErr = checkOptionalEnum(testRec, 'status', ALLOWED_TEST_STATUSES, label);
      if (statusErr) return { ok: false, error: statusErr };

      const epRef = testRec.examProfileId;
      if (epRef !== undefined && epRef !== null && epRef !== '') {
        if (typeof epRef !== 'string' || epRef.trim().length === 0) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.examProfileId must be a valid string reference.`,
          };
        }
        const epPlanner = examProfilePlannerById.get(sanitizeId(epRef));
        if (!epPlanner) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.examProfileId "${epRef}" does not reference an existing examProfile.`,
          };
        }
        if (epPlanner !== testPlannerId) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.examProfileId "${epRef}" belongs to a different planner.`,
          };
        }
      }

      const subIdsErr = checkOptionalStringArray(testRec, 'subjectIds', label, true);
      if (subIdsErr) return { ok: false, error: subIdsErr };
      if (Array.isArray(testRec.subjectIds)) {
        for (let j = 0; j < testRec.subjectIds.length; j++) {
          const sid = testRec.subjectIds[j] as string;
          const subPlanner = subjectPlannerById.get(sanitizeId(sid));
          if (!subPlanner) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.subjectIds[${j}] "${sid}" does not reference an existing subject.`,
            };
          }
          if (subPlanner !== testPlannerId) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.subjectIds[${j}] "${sid}" belongs to a different planner.`,
            };
          }
        }
      }

      const chIdsErr = checkOptionalStringArray(testRec, 'chapterIds', label, true);
      if (chIdsErr) return { ok: false, error: chIdsErr };
      if (Array.isArray(testRec.chapterIds)) {
        for (let j = 0; j < testRec.chapterIds.length; j++) {
          const cid = testRec.chapterIds[j] as string;
          const chInfo = chapterInfoById.get(sanitizeId(cid));
          if (!chInfo) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.chapterIds[${j}] "${cid}" does not reference an existing chapter.`,
            };
          }
          if (chInfo.plannerId !== testPlannerId) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.chapterIds[${j}] "${cid}" belongs to a different planner.`,
            };
          }
        }
      }

      if (testRec.auditHistory !== undefined) {
        if (!Array.isArray(testRec.auditHistory)) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.auditHistory must be an array.`,
          };
        }
        if (testRec.auditHistory.length > MAX_TEST_AUDIT_HISTORY) {
          return {
            ok: false,
            error: `Invalid backup file structure: ${label}.auditHistory exceeds maximum length of ${MAX_TEST_AUDIT_HISTORY}.`,
          };
        }
        const seenAuditIds = new Set<string>();
        for (let j = 0; j < testRec.auditHistory.length; j++) {
          const entry = testRec.auditHistory[j];
          if (!isPlainObject(entry)) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.auditHistory[${j}] must be an object.`,
            };
          }
          if (!isNonEmptyTrimmedString(entry.id)) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.auditHistory[${j}].id must be a non-empty string.`,
            };
          }
          const aKey = entry.id.trim();
          if (seenAuditIds.has(aKey)) {
            return {
              ok: false,
              error: `Invalid backup file structure: duplicate auditHistory id "${aKey}" in ${label}.`,
            };
          }
          seenAuditIds.add(aKey);
          if (
            entry.editedAt === undefined ||
            entry.editedAt === null ||
            !isValidTimestampInput(entry.editedAt, { allowEmpty: false, allowNull: false })
          ) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.auditHistory[${j}].editedAt must be a valid timestamp.`,
            };
          }
          if (typeof entry.summary !== 'string') {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.auditHistory[${j}].summary must be a string.`,
            };
          }
          if (
            entry.previousMarks !== undefined &&
            (typeof entry.previousMarks !== 'number' || !Number.isFinite(entry.previousMarks))
          ) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.auditHistory[${j}].previousMarks must be a finite number.`,
            };
          }
          if (
            entry.newMarks !== undefined &&
            (typeof entry.newMarks !== 'number' || !Number.isFinite(entry.newMarks))
          ) {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.auditHistory[${j}].newMarks must be a finite number.`,
            };
          }
          if (entry.previousNotes !== undefined && typeof entry.previousNotes !== 'string') {
            return {
              ok: false,
              error: `Invalid backup file structure: ${label}.auditHistory[${j}].previousNotes must be a string.`,
            };
          }
        }
      }

      const testDateErr = checkOptionalTimestamp(testRec, 'testDate', label, {
        allowEmpty: false,
        allowNull: false,
      });
      if (testDateErr) return { ok: false, error: testDateErr };
      for (const field of ['retestDate', 'createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(testRec, field, label, {
          allowEmpty: true,
          allowNull: true,
        });
        if (err) return { ok: false, error: err };
      }
    }

    const revisionRecords = getList('revisionRecords') as Record<string, unknown>[];
    for (let i = 0; i < revisionRecords.length; i++) {
      const rev = revisionRecords[i];
      const label = `revisionRecords[${i}]`;
      const refErr = checkLegacyTolerantSubjectAndChapter(rev, label);
      if (refErr) return { ok: false, error: refErr };
      for (const field of ['topicTitle', 'notes']) {
        const err = checkOptionalString(rev, field, label);
        if (err) return { ok: false, error: err };
      }
      const statusErr = checkOptionalEnum(rev, 'status', ALLOWED_REVISION_STATUSES, label);
      if (statusErr) return { ok: false, error: statusErr };
      const dueDateErr = checkOptionalTimestamp(rev, 'dueDate', label, {
        allowEmpty: false,
        allowNull: false,
      });
      if (dueDateErr) return { ok: false, error: dueDateErr };
      for (const field of ['completedDate', 'createdAt', 'updatedAt']) {
        const err = checkOptionalTimestamp(rev, field, label, {
          allowEmpty: true,
          allowNull: true,
        });
        if (err) return { ok: false, error: err };
      }
    }

    const taskHistory = getList('taskHistory') as Record<string, unknown>[];
    for (let i = 0; i < taskHistory.length; i++) {
      const h = taskHistory[i];
      const label = `taskHistory[${i}]`;
      if (!isNonEmptyTrimmedString(h.plannerId)) {
        return {
          ok: false,
          error: `Invalid backup file structure: ${label}.plannerId must be a non-empty string.`,
        };
      }
      if (!isNonEmptyTrimmedString(h.taskId)) {
        return {
          ok: false,
          error: `Invalid backup file structure: ${label}.taskId must be a non-empty string.`,
        };
      }
      for (const field of ['taskTitle', 'reason']) {
        const err = checkOptionalString(h, field, label);
        if (err) return { ok: false, error: err };
      }
      const actionErr = checkOptionalEnum(h, 'action', ALLOWED_TASK_HISTORY_ACTIONS, label);
      if (actionErr) return { ok: false, error: actionErr };
      const fromErr = checkOptionalEnum(h, 'fromStatus', ALLOWED_TASK_STATUSES, label);
      if (fromErr) return { ok: false, error: fromErr };
      const toErr = checkOptionalEnum(h, 'toStatus', ALLOWED_TASK_STATUSES, label);
      if (toErr) return { ok: false, error: toErr };
      const tsErr = checkOptionalTimestamp(h, 'timestamp', label, {
        allowEmpty: false,
        allowNull: false,
      });
      if (tsErr) return { ok: false, error: tsErr };
      const createdErr = checkOptionalTimestamp(h, 'createdAt', label, {
        allowEmpty: true,
        allowNull: true,
      });
      if (createdErr) return { ok: false, error: createdErr };
    }

    const customExamNotices = getList('customExamNotices') as Record<string, unknown>[];
    for (let i = 0; i < customExamNotices.length; i++) {
      const n = customExamNotices[i];
      const label = `customExamNotices[${i}]`;
      for (const field of ['title', 'examName', 'source', 'sourceUrl', 'summary']) {
        const err = checkOptionalString(n, field, label);
        if (err) return { ok: false, error: err };
      }
      const catErr = checkOptionalEnum(n, 'category', ALLOWED_EXAM_NOTICE_CATEGORIES, label);
      if (catErr) return { ok: false, error: catErr };
      for (const field of ['publicationDate', 'lastVerifiedDate']) {
        const err = checkOptionalTimestamp(n, field, label, {
          allowEmpty: false,
          allowNull: false,
        });
        if (err) return { ok: false, error: err };
      }
      const createdErr = checkOptionalTimestamp(n, 'createdAt', label, {
        allowEmpty: true,
        allowNull: true,
      });
      if (createdErr) return { ok: false, error: createdErr };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Invalid backup file structure: ${err.message}`
          : 'Invalid backup file structure.',
    };
  }
}

export function validateAndNormalizeImportedWorkspace(
  raw: unknown,
  targetUid: string
): { ok: true; workspace: StudyWorkspaceState } | { ok: false; error: string } {
  const preflight = validateBackupBeforeNormalize(raw);
  if (!preflight.ok) {
    return preflight;
  }

  const rawRecord = raw as Record<string, unknown>;
  const rawProfile = rawRecord.profile as Record<string, unknown>;
  const rawPlanners = rawRecord.planners as Record<string, unknown>[];

  const fallbackIso = new Date().toISOString();
  const normalizedProfile = normalizeLoadedProfile(rawProfile, targetUid, fallbackIso);
  const normalizedPlanners = rawPlanners.map((rawP) => {
    const id = sanitizeId(String(rawP.id));
    return normalizeLoadedDoc('planners', id, { ...rawP, id }, targetUid, fallbackIso) as Planner;
  });

  if (
    !normalizedProfile.activePlannerId ||
    !normalizedPlanners.some((p) => p.id === normalizedProfile.activePlannerId)
  ) {
    normalizedProfile.activePlannerId =
      normalizedPlanners.find((p) => p.isPrimary)?.id || normalizedPlanners[0].id;
  }

  const normalizeArray = <T>(col: SubcollectionName, list: unknown): T[] => {
    if (!Array.isArray(list)) return [];
    const out: T[] = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i] as Record<string, unknown>;
      const id = sanitizeId(String(item.id));
      out.push(normalizeLoadedDoc(col, id, { ...item, id }, targetUid, fallbackIso) as T);
    }
    return out;
  };

  const tasks = normalizeArray<StudyTask>('tasks', rawRecord.tasks);
  const existingTaskIds = new Set(tasks.map((t) => t.id));

  // Owner Decision C: prune dailyPlans.taskIds entries that do not resolve to an existing task
  // before deduplicating/capping, preserving valid task IDs deterministically without mutating raw.
  const rawDailyPlans = Array.isArray(rawRecord.dailyPlans) ? rawRecord.dailyPlans : [];
  const dailyPlans: DailyPlan[] = rawDailyPlans.map((item) => {
    const rawDp = item as Record<string, unknown>;
    const id = sanitizeId(String(rawDp.id));
    const prunedInputTaskIds = Array.isArray(rawDp.taskIds)
      ? rawDp.taskIds
          .filter((tid): tid is string => typeof tid === 'string')
          .map((tid) => sanitizeId(tid))
          .filter((sanitizedTid) => existingTaskIds.has(sanitizedTid))
      : undefined;
    const docInput: Record<string, unknown> =
      prunedInputTaskIds !== undefined
        ? { ...rawDp, id, taskIds: prunedInputTaskIds }
        : { ...rawDp, id };
    return normalizeLoadedDoc('dailyPlans', id, docInput, targetUid, fallbackIso) as DailyPlan;
  });

  const taskHistory = normalizeArray<TaskHistoryEntry>('taskHistory', rawRecord.taskHistory).sort(
    (a, b) => (b.timestamp || b.createdAt || '').localeCompare(a.timestamp || a.createdAt || '')
  );

  const workspace: StudyWorkspaceState = {
    schemaVersion: rawRecord.schemaVersion === 1 ? 1 : 1,
    profile: normalizedProfile,
    planners: normalizedPlanners,
    examProfiles: normalizeArray<ExamProfile>('examProfiles', rawRecord.examProfiles),
    subjects: normalizeArray<Subject>('subjects', rawRecord.subjects),
    chapters: normalizeArray<Chapter>('chapters', rawRecord.chapters),
    lectures: normalizeArray<Lecture>('lectures', rawRecord.lectures),
    tasks,
    dailyPlans,
    practiceRecords: normalizeArray<PracticeRecord>('practiceRecords', rawRecord.practiceRecords),
    tests: normalizeArray<TestRecord>('tests', rawRecord.tests),
    revisionRecords: normalizeArray<RevisionRecord>('revisionRecords', rawRecord.revisionRecords),
    taskHistory,
    customExamNotices: normalizeArray<ExamUpdateItem>(
      'customExamNotices',
      rawRecord.customExamNotices
    ),
  };

  return { ok: true, workspace };
}

export function planWorkspaceSyncOps(
  uid: string,
  state: StudyWorkspaceState,
  knownRemotePaths: ReadonlySet<string>,
  pendingDeleteKeys: ReadonlySet<string>,
  sentinels: SyncSentinels
): SyncWriteOp[] {
  const ops: SyncWriteOp[] = [];
  const profilePath = `users/${uid}`;
  const profilePayloads = buildProfilePayloads(uid, state.profile, sentinels);

  ops.push(
    knownRemotePaths.has(profilePath)
      ? { kind: 'update', col: 'users', id: uid, path: profilePath, data: profilePayloads.update }
      : { kind: 'set', col: 'users', id: uid, path: profilePath, data: profilePayloads.create }
  );

  const enqueueMutable = <T extends { id: string }>(
    col: SubcollectionName,
    items: T[] | undefined,
    builder: (uidArg: string, item: T, s: SyncSentinels) => {
      id: string;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }
  ) => {
    const seenIds = new Set<string>();
    for (const item of items || []) {
      const built = builder(uid, item, sentinels);
      if (seenIds.has(built.id)) continue;
      seenIds.add(built.id);
      const path = subDocPath(uid, col, built.id);
      if (knownRemotePaths.has(path)) {
        ops.push({ kind: 'update', col, id: built.id, path, data: built.update });
      } else {
        ops.push({ kind: 'set', col, id: built.id, path, data: built.create });
      }
    }
  };

  enqueueMutable('planners', state.planners, buildPlannerPayloads);
  enqueueMutable('examProfiles', state.examProfiles, buildExamProfilePayloads);
  enqueueMutable('subjects', state.subjects, buildSubjectPayloads);
  enqueueMutable('chapters', state.chapters, buildChapterPayloads);
  enqueueMutable('lectures', state.lectures, buildLecturePayloads);
  enqueueMutable('tasks', state.tasks, buildTaskPayloads);
  enqueueMutable('dailyPlans', state.dailyPlans, buildDailyPlanPayloads);
  enqueueMutable('practiceRecords', state.practiceRecords, buildPracticePayloads);
  enqueueMutable('tests', state.tests, buildTestPayloads);
  enqueueMutable('revisionRecords', state.revisionRecords, buildRevisionPayloads);

  // Immutable collections: only create docs not already on Firestore; NEVER update
  const seenHistory = new Set<string>();
  for (const h of state.taskHistory || []) {
    const built = buildTaskHistoryCreatePayload(uid, h, sentinels);
    if (seenHistory.has(built.id)) continue;
    seenHistory.add(built.id);
    const path = subDocPath(uid, 'taskHistory', built.id);
    if (!knownRemotePaths.has(path)) {
      ops.push({ kind: 'set', col: 'taskHistory', id: built.id, path, data: built.create });
    }
  }

  const seenNotices = new Set<string>();
  for (const n of state.customExamNotices || []) {
    const built = buildCustomExamNoticeCreatePayload(uid, n, sentinels);
    if (seenNotices.has(built.id)) continue;
    seenNotices.add(built.id);
    const path = subDocPath(uid, 'customExamNotices', built.id);
    if (!knownRemotePaths.has(path)) {
      ops.push({ kind: 'set', col: 'customExamNotices', id: built.id, path, data: built.create });
    }
  }

  // Deletion propagation:
  // 1) Delete any explicitly queued tombstones (including intentional taskHistory deletions)
  // 2) Delete known remote docs removed from current state, EXCEPT retention-managed
  //    collections (taskHistory) whose local array may be trimmed at MAX_LOCAL_TASK_HISTORY
  const currentKeys = collectWorkspaceDocKeys(state);
  const deleteTargets = new Set<string>();

  for (const key of pendingDeleteKeys) {
    if (!currentKeys.has(key)) {
      deleteTargets.add(key);
    }
  }

  const prefix = `users/${uid}/`;
  for (const remotePath of knownRemotePaths) {
    if (!remotePath.startsWith(prefix)) continue;
    const rel = remotePath.slice(prefix.length);
    const parsed = parseDeleteKey(rel);
    if (!parsed || DIFF_DELETION_EXEMPT_COLLECTIONS.has(parsed.col)) continue;
    if (!currentKeys.has(rel)) {
      deleteTargets.add(rel);
    }
  }

  for (const key of deleteTargets) {
    const parsed = parseDeleteKey(key);
    if (!parsed) continue;
    ops.push({
      kind: 'delete',
      col: parsed.col,
      id: parsed.id,
      path: subDocPath(uid, parsed.col, parsed.id),
    });
  }

  return ops;
}

export function filterLoadedWorkspaceByPendingDeletes(
  loaded: Partial<StudyWorkspaceState>,
  pendingDeleteKeys: ReadonlySet<string>,
  pendingPlannerHistoryDeletes?: ReadonlySet<string>,
  pendingClearHistory?: boolean
): Partial<StudyWorkspaceState> {
  const hasPlannerPurge = Boolean(pendingPlannerHistoryDeletes && pendingPlannerHistoryDeletes.size > 0);
  if (pendingDeleteKeys.size === 0 && !hasPlannerPurge && !pendingClearHistory) {
    return loaded;
  }
  const keep = <T extends { id: string }>(col: SubcollectionName, items: T[] | undefined): T[] | undefined => {
    if (!items) return undefined;
    return items.filter((item) => !pendingDeleteKeys.has(deleteKey(col, item.id)));
  };

  let filteredHistory = keep('taskHistory', loaded.taskHistory);
  if (filteredHistory) {
    if (pendingClearHistory) {
      filteredHistory = [];
    } else if (hasPlannerPurge && pendingPlannerHistoryDeletes) {
      filteredHistory = filteredHistory.filter((h) => !pendingPlannerHistoryDeletes.has(h.plannerId));
    }
  }

  return {
    ...loaded,
    planners: keep('planners', loaded.planners),
    examProfiles: keep('examProfiles', loaded.examProfiles),
    subjects: keep('subjects', loaded.subjects),
    chapters: keep('chapters', loaded.chapters),
    lectures: keep('lectures', loaded.lectures),
    tasks: keep('tasks', loaded.tasks),
    dailyPlans: keep('dailyPlans', loaded.dailyPlans),
    practiceRecords: keep('practiceRecords', loaded.practiceRecords),
    tests: keep('tests', loaded.tests),
    revisionRecords: keep('revisionRecords', loaded.revisionRecords),
    taskHistory: filteredHistory,
    customExamNotices: keep('customExamNotices', loaded.customExamNotices),
  };
}

export async function bootstrapKnownRemotePaths(
  uid: string,
  transport: SyncTransport,
  tracker: SyncSessionTracker
): Promise<Set<string>> {
  let known = tracker.knownPathsByUid.get(uid);
  if (!known) {
    known = new Set<string>();
    tracker.knownPathsByUid.set(uid, known);
  }
  if (tracker.bootstrappedUids.has(uid)) {
    return known;
  }

  const profileExists = await transport.getProfileExists(uid);
  if (profileExists) {
    known.add(`users/${uid}`);
    for (const col of SUBCOLLECTIONS) {
      const docs = await transport.listSubcollectionDocs(uid, col);
      for (const d of docs) {
        known.add(subDocPath(uid, col, d.id));
      }
    }
  }
  tracker.bootstrappedUids.add(uid);
  return known;
}

export async function loadCloudWorkspaceCore(
  uid: string,
  transport: SyncTransport,
  tracker: SyncSessionTracker
): Promise<Partial<StudyWorkspaceState> | null> {
  if (transport.isOnline && !transport.isOnline()) {
    throw new Error('Cannot load cloud workspace while offline.');
  }

  const rawProfile = transport.getProfileData
    ? await transport.getProfileData(uid)
    : null;

  if (!rawProfile) {
    return null;
  }

  const fallbackIso = new Date().toISOString();
  const known = new Set<string>([`users/${uid}`]);
  const result: Partial<StudyWorkspaceState> = {
    profile: normalizeLoadedProfile(rawProfile, uid, fallbackIso),
  };

  for (const col of SUBCOLLECTIONS) {
    const docs = await transport.listSubcollectionDocs(uid, col);
    const items: unknown[] = [];
    for (const d of docs) {
      known.add(subDocPath(uid, col, d.id));
      items.push(normalizeLoadedDoc(col, d.id, d.data, uid, fallbackIso));
    }
    if (col === 'taskHistory') {
      (items as TaskHistoryEntry[]).sort((a, b) =>
        (b.timestamp || b.createdAt || '').localeCompare(a.timestamp || a.createdAt || '')
      );
    }
    (result as Record<string, unknown>)[col] = items;
  }

  tracker.knownPathsByUid.set(uid, known);
  tracker.bootstrappedUids.add(uid);

  const removedMap = new Map<string, Set<string>>();
  for (const dp of (result.dailyPlans as DailyPlan[] | undefined) || []) {
    removedMap.set(sanitizeId(dp.id), new Set(dedupeStringList(dp.removedTaskIds)));
  }
  tracker.knownDailyPlanRemovedByUid.set(uid, removedMap);

  const pendingDeletes = tracker.pendingDeletesByUid.get(uid) ?? new Set<string>();
  const pendingPlannerHistoryDeletes = tracker.pendingPlannerHistoryDeletesByUid.get(uid);
  const pendingClearHistory = tracker.pendingClearHistoryUids.has(uid);
  return filterLoadedWorkspaceByPendingDeletes(
    result,
    pendingDeletes,
    pendingPlannerHistoryDeletes,
    pendingClearHistory
  );
}

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, idx) => v === b[idx]);
}

/**
 * Deterministically and non-destructively merges a DailyPlan against a remote snapshot:
 * - Never relies on comparing date-only YYYY-MM-DD strings as absolute timestamps (UTC/UTC+/UTC- safe)
 * - Preserves local capacity/lock edits
 * - Unions local + remote removedTaskIds, clearing any explicitly re-added IDs
 * - Unions non-removed local + remote taskIds without duplicates
 * - Preserves immutable remote createdAt so updates never fail PERMISSION_DENIED
 */
export function mergeConcurrentDailyPlan(
  localPlan: DailyPlan,
  remoteRaw: Record<string, unknown>,
  uid: string,
  pendingDeleteKeys: ReadonlySet<string>,
  readdedTaskIds?: ReadonlySet<string>
): DailyPlan {
  const fallbackIso = normalizeTimestampValue(
    localPlan.updatedAt,
    new Date().toISOString()
  );
  const remotePlan = normalizeLoadedDoc(
    'dailyPlans',
    sanitizeId(localPlan.id),
    remoteRaw,
    uid,
    fallbackIso
  ) as DailyPlan;

  const isNotPendingTaskDelete = (taskId: string) =>
    !pendingDeleteKeys.has(deleteKey('tasks', taskId));
  const localTaskIds = dedupeStringList(localPlan.taskIds, 100).filter(isNotPendingTaskDelete);
  const remoteTaskIds = dedupeStringList(remotePlan.taskIds, 100).filter(isNotPendingTaskDelete);

  const localRemoved = dedupeStringList(localPlan.removedTaskIds);
  const remoteRemoved = dedupeStringList(remotePlan.removedTaskIds);
  const mergedRemoved = dedupeStringList([...localRemoved, ...remoteRemoved]).filter(
    (tid) => !(readdedTaskIds && readdedTaskIds.has(tid))
  );
  const mergedRemovedSet = new Set(mergedRemoved);

  const mergedTaskIds: string[] = [];
  const seen = new Set<string>();
  for (const tid of localTaskIds) {
    if (!mergedRemovedSet.has(tid) && !seen.has(tid)) {
      seen.add(tid);
      mergedTaskIds.push(tid);
    }
  }
  for (const tid of remoteTaskIds) {
    if (!mergedRemovedSet.has(tid) && !seen.has(tid)) {
      seen.add(tid);
      mergedTaskIds.push(tid);
    }
  }

  const result: DailyPlan = {
    ...localPlan,
    taskIds: mergedTaskIds.slice(0, 100),
    createdAt: remotePlan.createdAt || localPlan.createdAt,
  };
  if (mergedRemoved.length > 0) {
    result.removedTaskIds = mergedRemoved;
  } else {
    delete result.removedTaskIds;
  }
  return result;
}

export interface SyncCoreResult {
  writtenCount: number;
  deletedCount: number;
  effectiveState: StudyWorkspaceState;
  dailyPlansMerged: boolean;
}

export async function syncWorkspaceToCloudCore(
  uid: string,
  state: StudyWorkspaceState,
  transport: SyncTransport,
  tracker: SyncSessionTracker,
  sentinels: SyncSentinels,
  chunkSize = 350
): Promise<SyncCoreResult> {
  if (transport.isOnline && !transport.isOnline()) {
    throw new Error('Client is offline. Changes preserved locally and queued for retry.');
  }

  const known = await bootstrapKnownRemotePaths(uid, transport, tracker);
  let pendingDeletes = tracker.pendingDeletesByUid.get(uid);
  if (!pendingDeletes) {
    pendingDeletes = new Set<string>();
    tracker.pendingDeletesByUid.set(uid, pendingDeletes);
  }

  // Re-created items must not remain queued for deletion
  const activeKeys = collectWorkspaceDocKeys(state);
  for (const key of activeKeys) {
    pendingDeletes.delete(key);
  }

  // Intentional full taskHistory clear (resetProgressKeepStructure / resetAllToDemo):
  // Ensure any remote taskHistory docs beyond the 200-item local cap are also deleted.
  if (tracker.pendingClearHistoryUids.has(uid)) {
    const histPrefix = `users/${uid}/taskHistory/`;
    for (const remotePath of known) {
      if (remotePath.startsWith(histPrefix)) {
        const id = remotePath.slice(histPrefix.length);
        const key = deleteKey('taskHistory', id);
        if (id && !activeKeys.has(key)) {
          pendingDeletes.add(key);
        }
      }
    }
  }

  // Intentional planner deletion: purge ALL remote taskHistory docs belonging to the
  // deleted planner, including entries older than the 200-item local retention cap.
  const pendingPlannerDeletes = tracker.pendingPlannerHistoryDeletesByUid.get(uid);
  if (pendingPlannerDeletes && pendingPlannerDeletes.size > 0) {
    const activePlannerIds = new Set(state.planners.map((p) => p.id));
    const targetPlannerIds = new Set(
      Array.from(pendingPlannerDeletes).filter((pid) => !activePlannerIds.has(pid))
    );
    if (targetPlannerIds.size > 0) {
      const remoteHistoryDocs = await transport.listSubcollectionDocs(uid, 'taskHistory');
      for (const docItem of remoteHistoryDocs) {
        const docPlannerId =
          typeof docItem.data.plannerId === 'string' ? docItem.data.plannerId : '';
        if (targetPlannerIds.has(docPlannerId)) {
          const key = deleteKey('taskHistory', docItem.id);
          if (!activeKeys.has(key)) {
            pendingDeletes.add(key);
          }
        }
      }
    }
  }

  // Resolve deterministic DailyPlan ID conflicts across concurrent devices:
  // Always check remote snapshot via getDocData and perform a deterministic
  // taskIds + removedTaskIds merge whenever a remote DailyPlan already exists,
  // eliminating timezone/date-only timestamp comparison bugs across UTC/UTC+/UTC-,
  // honoring explicit removals & re-additions, and deduplicating taskIds/removedTaskIds.
  let effectiveState = state;
  let dailyPlansMerged = false;
  if ((state.dailyPlans || []).length > 0) {
    const knownRemovedByPlan = tracker.knownDailyPlanRemovedByUid.get(uid);
    const pendingReadds = tracker.pendingDailyPlanReaddsByUid.get(uid);
    let resolvedPlans: DailyPlan[] | null = null;

    for (let i = 0; i < state.dailyPlans.length; i++) {
      const dp = state.dailyPlans[i];
      const dpId = sanitizeId(dp.id);
      const dpPath = subDocPath(uid, 'dailyPlans', dpId);
      const remoteRaw = transport.getDocData ? await transport.getDocData(dpPath) : null;

      if (remoteRaw) {
        known.add(dpPath);
        const readdedTaskIds = new Set<string>();
        const cleanLocalIds = dedupeStringList(dp.taskIds, 100);
        const cleanLocalRemovedSet = new Set(dedupeStringList(dp.removedTaskIds));
        const knownRemoved = knownRemovedByPlan?.get(dpId);

        for (const tid of cleanLocalIds) {
          if (cleanLocalRemovedSet.has(tid)) continue;
          if (knownRemoved?.has(tid) || pendingReadds?.has(dailyPlanReaddKey(dpId, tid))) {
            readdedTaskIds.add(tid);
          }
        }

        const merged = mergeConcurrentDailyPlan(dp, remoteRaw, uid, pendingDeletes, readdedTaskIds);
        const idsChanged = !sameStringList(dp.taskIds, merged.taskIds);
        const removedChanged = !sameStringList(dp.removedTaskIds ?? [], merged.removedTaskIds ?? []);
        const createdChanged = merged.createdAt !== dp.createdAt;
        if (idsChanged || removedChanged || createdChanged) {
          if (!resolvedPlans) {
            resolvedPlans = [...state.dailyPlans];
          }
          resolvedPlans[i] = merged;
          if (idsChanged || removedChanged) {
            dailyPlansMerged = true;
          }
        }
      } else {
        const cleanRemoved = dedupeStringList(dp.removedTaskIds);
        const cleanRemovedSet = new Set(cleanRemoved);
        const cleanTaskIds = dedupeStringList(dp.taskIds, 100).filter(
          (tid) => !pendingDeletes.has(deleteKey('tasks', tid)) && !cleanRemovedSet.has(tid)
        );
        const idsChanged = !sameStringList(dp.taskIds, cleanTaskIds);
        const removedChanged = !sameStringList(dp.removedTaskIds ?? [], cleanRemoved);
        if (idsChanged || removedChanged) {
          if (!resolvedPlans) {
            resolvedPlans = [...state.dailyPlans];
          }
          const normalizedPlan: DailyPlan = { ...dp, taskIds: cleanTaskIds };
          if (cleanRemoved.length > 0) {
            normalizedPlan.removedTaskIds = cleanRemoved;
          } else {
            delete normalizedPlan.removedTaskIds;
          }
          resolvedPlans[i] = normalizedPlan;
          dailyPlansMerged = true;
        }
      }
    }
    if (resolvedPlans) {
      effectiveState = {
        ...state,
        dailyPlans: resolvedPlans,
      };
    }
  }

  const ops = planWorkspaceSyncOps(uid, effectiveState, known, pendingDeletes, sentinels);
  let writtenCount = 0;
  let deletedCount = 0;

  for (let i = 0; i < ops.length; i += chunkSize) {
    const chunk = ops.slice(i, i + chunkSize);
    await transport.commitOps(chunk);
    for (const op of chunk) {
      if (op.kind === 'delete') {
        known.delete(op.path);
        pendingDeletes.delete(deleteKey(op.col, op.id));
        deletedCount++;
      } else {
        known.add(op.path);
        writtenCount++;
      }
    }
  }

  tracker.pendingClearHistoryUids.delete(uid);
  tracker.pendingPlannerHistoryDeletesByUid.delete(uid);
  tracker.pendingDailyPlanReaddsByUid.delete(uid);

  const nextRemovedMap = new Map<string, Set<string>>();
  for (const dp of effectiveState.dailyPlans || []) {
    nextRemovedMap.set(sanitizeId(dp.id), new Set(dedupeStringList(dp.removedTaskIds)));
  }
  tracker.knownDailyPlanRemovedByUid.set(uid, nextRemovedMap);

  return { writtenCount, deletedCount, effectiveState, dailyPlansMerged };
}

export async function deleteCloudAccountDataCore(
  uid: string,
  transport: SyncTransport,
  tracker: SyncSessionTracker
): Promise<void> {
  for (const col of SUBCOLLECTIONS) {
    const docs = await transport.listSubcollectionDocs(uid, col);
    for (const d of docs) {
      await transport.deleteDocDirect(subDocPath(uid, col, d.id));
    }
  }
  await transport.deleteDocDirect(`users/${uid}`);
  tracker.knownPathsByUid.delete(uid);
  tracker.pendingDeletesByUid.delete(uid);
  tracker.pendingPlannerHistoryDeletesByUid.delete(uid);
  tracker.pendingClearHistoryUids.delete(uid);
  tracker.bootstrappedUids.delete(uid);
  tracker.knownDailyPlanRemovedByUid.delete(uid);
  tracker.pendingDailyPlanReaddsByUid.delete(uid);
}
