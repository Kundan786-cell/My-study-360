import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialSeedState } from '../data/seedData';
import { computeDashboardMetrics } from '../engine/calculations';
import {
  sanitizeFiniteNonNegative,
  updatePracticeRecordInWorkspace,
} from '../engine/numericValidation';
import type { PracticeRecord, StudyTask, StudyWorkspaceState } from '../types/study';
import {
  addTaskIdsToDailyPlan,
  collectWorkspaceDocKeys,
  createSyncSessionTracker,
  DailyPlanRemovedLimitError,
  dedupeStringList,
  deleteCloudAccountDataCore,
  deleteKey,
  loadCloudWorkspaceCore,
  MAX_DAILY_PLAN_REMOVED_TASK_IDS,
  mergeConcurrentDailyPlan,
  normalizeLoadedDoc,
  normalizeTimestampValue,
  planWorkspaceSyncOps,
  removeTaskIdsFromDailyPlan,
  SUBCOLLECTIONS,
  syncWorkspaceToCloudCore,
  validateAndNormalizeImportedWorkspace,
  validateBackupBeforeNormalize,
  type SubcollectionName,
  type SyncSentinels,
  type SyncTransport,
  type SyncWriteOp,
} from './firebaseSyncCore';
import {
  createWorkspaceSyncRuntime,
  hasPendingBackupImport,
  hasPendingCloudSync,
  importBackupForSession,
  type StorageLike,
} from './workspaceSession';

// ============================================================================
// Rules-Faithful In-Memory Firestore Simulator (Mirrors firestore.rules)
// ============================================================================

class SimSentinel {
  constructor(public readonly kind: 'serverTimestamp' | 'deleteField') {}
}

const SERVER_TIMESTAMP_SENTINEL = new SimSentinel('serverTimestamp');
const DELETE_FIELD_SENTINEL = new SimSentinel('deleteField');

const SIM_SENTINELS: SyncSentinels = {
  serverTimestamp: () => SERVER_TIMESTAMP_SENTINEL,
  deleteField: () => DELETE_FIELD_SENTINEL,
};

interface FakeTimestamp {
  seconds: number;
  nanoseconds: number;
  toDate: () => Date;
}

function makeTimestamp(ms: number): FakeTimestamp {
  const seconds = Math.floor(ms / 1000);
  const nanoseconds = (ms % 1000) * 1_000_000;
  return {
    seconds,
    nanoseconds,
    toDate: () => new Date(ms),
  };
}

function isFakeTimestamp(v: unknown): v is FakeTimestamp {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as FakeTimestamp).seconds === 'number' &&
    typeof (v as FakeTimestamp).toDate === 'function'
  );
}

function sameTimestamp(a: unknown, b: unknown): boolean {
  if (!isFakeTimestamp(a) || !isFakeTimestamp(b)) return false;
  return a.seconds === b.seconds && a.nanoseconds === b.nanoseconds;
}

function clonePlain<T>(v: T): T {
  if (v === null || typeof v !== 'object') return v;
  if (isFakeTimestamp(v)) return makeTimestamp(v.toDate().getTime()) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => clonePlain(x)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    out[k] = clonePlain(val);
  }
  return out as T;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;
function isValidId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && VALID_ID_RE.test(id);
}

function hasAll(data: Record<string, unknown>, req: string[]): boolean {
  return req.every((k) => k in data);
}

function hasOnly(data: Record<string, unknown>, allowed: string[]): boolean {
  const set = new Set(allowed);
  return Object.keys(data).every((k) => set.has(k));
}

function affectedKeysOnly(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  allowed: string[]
): boolean {
  const allowSet = new Set(allowed);
  const keys = new Set([...Object.keys(existing), ...Object.keys(incoming)]);
  for (const k of keys) {
    const inPrev = k in existing;
    const inNext = k in incoming;
    if (inPrev !== inNext || JSON.stringify(existing[k]) !== JSON.stringify(incoming[k])) {
      if (!allowSet.has(k)) {
        return false;
      }
    }
  }
  return true;
}

interface SimAuth {
  uid: string;
  emailVerified: boolean;
}

class RulesEnforcingFirestoreSim {
  public docs = new Map<string, Record<string, unknown>>();
  public clockMs = Date.UTC(2026, 10, 30, 5, 0, 0);
  public online = true;
  public currentAuth: SimAuth | null = { uid: 'user_alice', emailVerified: true };

  advanceClock(ms = 1000): number {
    this.clockMs += ms;
    return this.clockMs;
  }

  private assertOnline() {
    if (!this.online) {
      throw new Error('Failed to get/write document because the client is offline.');
    }
  }

  private assertVerifiedOwner(pathUserId: string) {
    if (!this.currentAuth) {
      throw new Error('PERMISSION_DENIED: Unauthenticated request.');
    }
    if (this.currentAuth.uid !== pathUserId) {
      throw new Error(
        `PERMISSION_DENIED: Cross-user access denied (auth=${this.currentAuth.uid}, path=${pathUserId}).`
      );
    }
    if (!this.currentAuth.emailVerified) {
      throw new Error('PERMISSION_DENIED: Verified email required.');
    }
  }

  private resolveSentinels(
    data: Record<string, unknown>,
    requestTime: FakeTimestamp,
    base?: Record<string, unknown>
  ): Record<string, unknown> {
    const target: Record<string, unknown> = base ? clonePlain(base) : {};
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) {
        throw new Error(`Firestore Invalid Data: field "${k}" is undefined.`);
      }
      if (v instanceof SimSentinel && v.kind === 'serverTimestamp') {
        target[k] = requestTime;
      } else if (v instanceof SimSentinel && v.kind === 'deleteField') {
        delete target[k];
      } else {
        target[k] = clonePlain(v);
      }
    }
    return target;
  }

  private validateIncoming(
    col: SubcollectionName | 'users',
    userId: string,
    docId: string,
    incoming: Record<string, unknown>,
    existing: Record<string, unknown> | undefined,
    requestTime: FakeTimestamp
  ) {
    if (!isValidId(userId) || !isValidId(docId)) {
      throw new Error(`PERMISSION_DENIED: Invalid ID in path (${userId}/${docId}).`);
    }
    if (incoming.userId !== userId || incoming.userId !== this.currentAuth?.uid) {
      throw new Error(`PERMISSION_DENIED: userId mismatch on ${col}/${docId}.`);
    }

    if (col === 'users') {
      const req = [
        'userId',
        'displayName',
        'dailyAvailableMinutes',
        'preferredLanguage',
        'theme',
        'createdAt',
        'updatedAt',
      ];
      const allowed = [
        ...req,
        'educationLevel',
        'board',
        'country',
        'timezone',
        'preferredStudyDays',
        'defaultBreakDays',
        'activePlannerId',
        'chapterWeights',
        'revisionIntervals',
        'notificationPrefs',
      ];
      if (!hasAll(incoming, req) || !hasOnly(incoming, allowed)) {
        throw new Error(`PERMISSION_DENIED: UserProfile invalid keys.`);
      }
      if (!isFakeTimestamp(incoming.createdAt) || !isFakeTimestamp(incoming.updatedAt)) {
        throw new Error(`PERMISSION_DENIED: UserProfile timestamps invalid.`);
      }
      if (!existing) {
        if (!sameTimestamp(incoming.createdAt, requestTime) || !sameTimestamp(incoming.updatedAt, requestTime)) {
          throw new Error(`PERMISSION_DENIED: UserProfile create timestamps must equal request.time.`);
        }
      } else {
        if (!sameTimestamp(incoming.createdAt, existing.createdAt)) {
          throw new Error(`PERMISSION_DENIED: UserProfile.createdAt is immutable.`);
        }
        if (!sameTimestamp(incoming.updatedAt, requestTime)) {
          throw new Error(`PERMISSION_DENIED: UserProfile.updatedAt must equal request.time.`);
        }
        const mutable = allowed.filter((k) => k !== 'userId' && k !== 'createdAt');
        if (!affectedKeysOnly(existing, incoming, mutable)) {
          throw new Error(`PERMISSION_DENIED: UserProfile affectedKeys violation.`);
        }
      }
      return;
    }

    if (incoming.id !== docId) {
      throw new Error(`PERMISSION_DENIED: ${col}/${docId} id mismatch.`);
    }

    if (col === 'taskHistory') {
      if (existing) {
        throw new Error(`PERMISSION_DENIED: taskHistory is append-only (update forbidden).`);
      }
      const req = ['id', 'userId', 'plannerId', 'taskId', 'action', 'toStatus', 'createdAt'];
      const allowed = [...req, 'taskTitle', 'fromStatus', 'reason', 'timestamp'];
      if (!hasAll(incoming, req) || !hasOnly(incoming, allowed)) {
        throw new Error(`PERMISSION_DENIED: taskHistory invalid keys.`);
      }
      if (!sameTimestamp(incoming.createdAt, requestTime)) {
        throw new Error(`PERMISSION_DENIED: taskHistory.createdAt must equal request.time.`);
      }
      return;
    }

    if (col === 'customExamNotices') {
      if (existing) {
        throw new Error(`PERMISSION_DENIED: customExamNotices is immutable (update forbidden).`);
      }
      const req = ['id', 'userId', 'title', 'examName', 'category', 'isOfficial', 'createdAt'];
      const allowed = [
        ...req,
        'source',
        'publicationDate',
        'lastVerifiedDate',
        'sourceUrl',
        'summary',
      ];
      if (!hasAll(incoming, req) || !hasOnly(incoming, allowed)) {
        throw new Error(`PERMISSION_DENIED: customExamNotices invalid keys.`);
      }
      if (incoming.isOfficial !== false) {
        throw new Error(`PERMISSION_DENIED: customExamNotices.isOfficial must be false.`);
      }
      if (!sameTimestamp(incoming.createdAt, requestTime)) {
        throw new Error(`PERMISSION_DENIED: customExamNotices.createdAt must equal request.time.`);
      }
      return;
    }

    const schemaMap: Record<
      Exclude<SubcollectionName, 'taskHistory' | 'customExamNotices'>,
      { req: string[]; allowed: string[]; updateAllowed: string[] }
    > = {
      planners: {
        req: ['id', 'userId', 'name', 'status', 'isPrimary', 'schedulingMode', 'dailyCapacityMinutes', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'name', 'description', 'status', 'isPrimary', 'schedulingMode', 'dailyCapacityMinutes', 'studyDays', 'holidays', 'lastGeneratedAt', 'createdAt', 'updatedAt'],
        updateAllowed: ['name', 'description', 'status', 'isPrimary', 'schedulingMode', 'dailyCapacityMinutes', 'studyDays', 'holidays', 'lastGeneratedAt', 'updatedAt'],
      },
      examProfiles: {
        req: ['id', 'userId', 'plannerId', 'name', 'category', 'targetDate', 'priority', 'status', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'plannerId', 'name', 'category', 'examType', 'targetDate', 'targetYear', 'priority', 'targetScore', 'status', 'createdAt', 'updatedAt'],
        updateAllowed: ['plannerId', 'name', 'category', 'examType', 'targetDate', 'targetYear', 'priority', 'targetScore', 'status', 'updatedAt'],
      },
      subjects: {
        req: ['id', 'userId', 'plannerId', 'name', 'category', 'priority', 'estimatedHours', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'plannerId', 'name', 'category', 'examProfileIds', 'priority', 'targetCompletionDate', 'estimatedHours', 'color', 'notes', 'createdAt', 'updatedAt'],
        updateAllowed: ['plannerId', 'name', 'category', 'examProfileIds', 'priority', 'targetCompletionDate', 'estimatedHours', 'color', 'notes', 'updatedAt'],
      },
      chapters: {
        req: ['id', 'userId', 'plannerId', 'subjectId', 'title', 'status', 'difficulty', 'priority', 'estimatedHours', 'progress', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'plannerId', 'subjectId', 'title', 'status', 'difficulty', 'priority', 'estimatedHours', 'prerequisiteIds', 'subtopics', 'progress', 'applicableComponents', 'createdAt', 'updatedAt'],
        updateAllowed: ['plannerId', 'subjectId', 'title', 'status', 'difficulty', 'priority', 'estimatedHours', 'prerequisiteIds', 'subtopics', 'progress', 'applicableComponents', 'updatedAt'],
      },
      lectures: {
        req: ['id', 'userId', 'plannerId', 'subjectId', 'chapterId', 'title', 'durationMinutes', 'playbackSpeed', 'notesMinutes', 'status', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'plannerId', 'subjectId', 'chapterId', 'title', 'teacherName', 'url', 'durationMinutes', 'playbackSpeed', 'notesMinutes', 'watchedMinutes', 'resumePositionMinutes', 'scheduledDate', 'priority', 'status', 'createdAt', 'updatedAt'],
        updateAllowed: ['plannerId', 'subjectId', 'chapterId', 'title', 'teacherName', 'url', 'durationMinutes', 'playbackSpeed', 'notesMinutes', 'watchedMinutes', 'resumePositionMinutes', 'scheduledDate', 'priority', 'status', 'updatedAt'],
      },
      tasks: {
        req: ['id', 'userId', 'plannerId', 'date', 'taskType', 'title', 'estimatedMinutes', 'priority', 'sequence', 'status', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'plannerId', 'subjectId', 'chapterId', 'lectureId', 'date', 'originalDate', 'taskType', 'title', 'estimatedMinutes', 'actualMinutes', 'priority', 'sequence', 'status', 'skipReason', 'isFixed', 'isManual', 'createdAt', 'updatedAt'],
        updateAllowed: ['plannerId', 'subjectId', 'chapterId', 'lectureId', 'date', 'originalDate', 'taskType', 'title', 'estimatedMinutes', 'actualMinutes', 'priority', 'sequence', 'status', 'skipReason', 'isFixed', 'isManual', 'updatedAt'],
      },
      dailyPlans: {
        req: ['id', 'userId', 'plannerId', 'date', 'capacityMinutes', 'taskIds', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'plannerId', 'date', 'capacityMinutes', 'taskIds', 'removedTaskIds', 'isLocked', 'createdAt', 'updatedAt'],
        updateAllowed: ['capacityMinutes', 'taskIds', 'removedTaskIds', 'isLocked', 'updatedAt'],
      },
      practiceRecords: {
        req: ['id', 'userId', 'plannerId', 'subjectId', 'chapterId', 'title', 'practiceType', 'totalQuestions', 'status', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'plannerId', 'subjectId', 'chapterId', 'title', 'practiceType', 'totalQuestions', 'attemptedQuestions', 'correctAnswers', 'incorrectAnswers', 'skippedQuestions', 'difficulty', 'resourceLink', 'completionDate', 'status', 'createdAt', 'updatedAt'],
        updateAllowed: ['plannerId', 'subjectId', 'chapterId', 'title', 'practiceType', 'totalQuestions', 'attemptedQuestions', 'correctAnswers', 'incorrectAnswers', 'skippedQuestions', 'difficulty', 'resourceLink', 'completionDate', 'status', 'updatedAt'],
      },
      tests: {
        req: ['id', 'userId', 'plannerId', 'title', 'testDate', 'durationMinutes', 'maxMarks', 'status', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'plannerId', 'examProfileId', 'title', 'subjectIds', 'chapterIds', 'testDate', 'durationMinutes', 'maxMarks', 'obtainedMarks', 'correctCount', 'incorrectCount', 'unattemptedCount', 'analysisNotes', 'retestDate', 'status', 'auditHistory', 'createdAt', 'updatedAt'],
        updateAllowed: ['plannerId', 'examProfileId', 'title', 'subjectIds', 'chapterIds', 'testDate', 'durationMinutes', 'maxMarks', 'obtainedMarks', 'correctCount', 'incorrectCount', 'unattemptedCount', 'analysisNotes', 'retestDate', 'status', 'auditHistory', 'updatedAt'],
      },
      revisionRecords: {
        req: ['id', 'userId', 'plannerId', 'subjectId', 'chapterId', 'cycleNumber', 'intervalDays', 'dueDate', 'status', 'createdAt', 'updatedAt'],
        allowed: ['id', 'userId', 'plannerId', 'subjectId', 'chapterId', 'topicTitle', 'cycleNumber', 'intervalDays', 'dueDate', 'completedDate', 'status', 'notes', 'createdAt', 'updatedAt'],
        updateAllowed: ['topicTitle', 'cycleNumber', 'intervalDays', 'dueDate', 'completedDate', 'status', 'notes', 'updatedAt'],
      },
    };

    const spec = schemaMap[col];
    if (!hasAll(incoming, spec.req) || !hasOnly(incoming, spec.allowed)) {
      throw new Error(`PERMISSION_DENIED: ${col}/${docId} invalid keys.`);
    }
    if (col === 'tasks' && 'isManual' in incoming && typeof incoming.isManual !== 'boolean') {
      throw new Error(`PERMISSION_DENIED: StudyTask.isManual must be boolean.`);
    }
    if (col === 'dailyPlans') {
      if (
        !Array.isArray(incoming.taskIds) ||
        incoming.taskIds.length > 100 ||
        !incoming.taskIds.every((id) => typeof id === 'string' && id.length <= 128)
      ) {
        throw new Error(`PERMISSION_DENIED: DailyPlan.taskIds invalid or exceeds 100.`);
      }
      if (
        'removedTaskIds' in incoming &&
        (!Array.isArray(incoming.removedTaskIds) ||
          incoming.removedTaskIds.length > 1000 ||
          !incoming.removedTaskIds.every((id) => typeof id === 'string' && id.length <= 128))
      ) {
        throw new Error(`PERMISSION_DENIED: DailyPlan.removedTaskIds invalid or exceeds 1000.`);
      }
    }
    if (!isFakeTimestamp(incoming.createdAt) || !isFakeTimestamp(incoming.updatedAt)) {
      throw new Error(`PERMISSION_DENIED: ${col}/${docId} timestamps invalid.`);
    }

    if (!existing) {
      if (!sameTimestamp(incoming.createdAt, requestTime) || !sameTimestamp(incoming.updatedAt, requestTime)) {
        throw new Error(`PERMISSION_DENIED: ${col}/${docId} create timestamps must equal request.time.`);
      }
    } else {
      if (!sameTimestamp(incoming.createdAt, existing.createdAt)) {
        throw new Error(`PERMISSION_DENIED: ${col}/${docId} createdAt cannot change on update.`);
      }
      if (!sameTimestamp(incoming.updatedAt, requestTime)) {
        throw new Error(`PERMISSION_DENIED: ${col}/${docId} updatedAt must equal request.time.`);
      }
      if (!affectedKeysOnly(existing, incoming, spec.updateAllowed)) {
        throw new Error(`PERMISSION_DENIED: ${col}/${docId} affectedKeys violation.`);
      }
    }
  }

  createTransport(): SyncTransport {
    return {
      isOnline: () => this.online,
      getProfileExists: async (uid: string) => {
        this.assertOnline();
        if (!this.currentAuth || this.currentAuth.uid !== uid) {
          throw new Error('PERMISSION_DENIED: Cannot read another user profile.');
        }
        return this.docs.has(`users/${uid}`);
      },
      getProfileData: async (uid: string) => {
        this.assertOnline();
        if (!this.currentAuth || this.currentAuth.uid !== uid) {
          throw new Error('PERMISSION_DENIED: Cannot read another user profile.');
        }
        const doc = this.docs.get(`users/${uid}`);
        return doc ? clonePlain(doc) : null;
      },
      getDocData: async (path: string) => {
        this.assertOnline();
        const parts = path.split('/');
        const pathUserId = parts[1];
        if (!this.currentAuth || this.currentAuth.uid !== pathUserId) {
          throw new Error(`PERMISSION_DENIED: Cannot read ${path} for another user.`);
        }
        const doc = this.docs.get(path);
        return doc ? clonePlain(doc) : null;
      },
      listSubcollectionDocs: async (uid: string, col: SubcollectionName) => {
        this.assertOnline();
        if (!this.currentAuth || this.currentAuth.uid !== uid) {
          throw new Error(`PERMISSION_DENIED: Cannot list ${col} for another user.`);
        }
        const prefix = `users/${uid}/${col}/`;
        const out: Array<{ id: string; data: Record<string, unknown> }> = [];
        for (const [path, data] of this.docs.entries()) {
          if (path.startsWith(prefix)) {
            if (data.userId !== this.currentAuth.uid) {
              throw new Error(`PERMISSION_DENIED: list query resource.data.userId mismatch.`);
            }
            out.push({ id: path.slice(prefix.length), data: clonePlain(data) });
          }
        }
        return out;
      },
      commitOps: async (ops: SyncWriteOp[]) => {
        this.assertOnline();
        const requestTime = makeTimestamp(this.advanceClock(1000));
        const staged = new Map<string, Record<string, unknown> | null>();

        for (const op of ops) {
          const parts = op.path.split('/');
          const pathUserId = parts[1];
          const docId = op.col === 'users' ? pathUserId : parts[3];
          this.assertVerifiedOwner(pathUserId);

          const existing = this.docs.get(op.path);
          if (op.kind === 'delete') {
            if (!isValidId(docId)) {
              throw new Error(`PERMISSION_DENIED: Invalid delete path ${op.path}`);
            }
            staged.set(op.path, null);
          } else if (op.kind === 'update') {
            if (!existing) {
              throw new Error(`NOT_FOUND: Cannot update non-existent doc ${op.path}`);
            }
            const nextDoc = this.resolveSentinels(op.data, requestTime, existing);
            this.validateIncoming(op.col, pathUserId, docId, nextDoc, existing, requestTime);
            staged.set(op.path, nextDoc);
          } else {
            // set() overwrites (so if doc already existed, Firestore treats it as update!)
            const nextDoc = this.resolveSentinels(op.data, requestTime);
            this.validateIncoming(op.col, pathUserId, docId, nextDoc, existing, requestTime);
            staged.set(op.path, nextDoc);
          }
        }

        for (const [path, val] of staged.entries()) {
          if (val === null) {
            this.docs.delete(path);
          } else {
            this.docs.set(path, val);
          }
        }
      },
      deleteDocDirect: async (path: string) => {
        this.assertOnline();
        const parts = path.split('/');
        this.assertVerifiedOwner(parts[1]);
        this.docs.delete(path);
      },
    };
  }
}

function buildFullTestWorkspace(uid: string): StudyWorkspaceState {
  const base = createInitialSeedState(uid);
  const manualTask: StudyTask = {
    id: 'task_manual_custom_1',
    userId: uid,
    plannerId: base.planners[0].id,
    subjectId: base.subjects[0].id,
    chapterId: base.chapters[0].id,
    date: base.tasks[0].date,
    originalDate: base.tasks[0].date,
    taskType: 'custom',
    title: 'Manual Formula Flashcard Drill',
    estimatedMinutes: 35,
    actualMinutes: 0,
    priority: 'high',
    sequence: 99,
    status: 'pending',
    isFixed: true,
    isManual: true,
    createdAt: base.tasks[0].date,
    updatedAt: base.tasks[0].date,
  };
  return {
    ...base,
    tasks: [...base.tasks, manualTask],
    customExamNotices: [
      {
        id: 'notice_custom_1',
        userId: uid,
        title: 'JEE Session 2 Form Window Reminder',
        examName: 'JEE Main',
        category: 'Registration',
        source: 'Personal Note',
        publicationDate: base.tasks[0].date,
        lastVerifiedDate: base.tasks[0].date,
        sourceUrl: 'https://jeemain.nta.nic.in',
        summary: 'Check photo & Aadhaar details before submission.',
        isOfficial: false,
        createdAt: base.tasks[0].date,
      },
    ],
  };
}

// ============================================================================
// 16 Comprehensive Task 0.2A Test Scenarios
// ============================================================================

test('Scenarios 1-5: initial, 2nd, and 3rd syncs preserve createdAt and advance updatedAt under rules', async () => {
  const sim = new RulesEnforcingFirestoreSim();
  const transport = sim.createTransport();
  const tracker = createSyncSessionTracker();
  const uid = 'user_alice';
  const state = buildFullTestWorkspace(uid);

  // 1. Initial sync
  const res1 = await syncWorkspaceToCloudCore(uid, state, transport, tracker, SIM_SENTINELS);
  assert.ok(res1.writtenCount > 10);

  const profileAfter1 = sim.docs.get(`users/${uid}`)!;
  const taskAfter1 = sim.docs.get(`users/${uid}/tasks/task_today_1`)!;
  const createdProfileTs = profileAfter1.createdAt as FakeTimestamp;
  const createdTaskTs = taskAfter1.createdAt as FakeTimestamp;
  const updatedTaskTs1 = taskAfter1.updatedAt as FakeTimestamp;
  assert.ok(sameTimestamp(createdTaskTs, updatedTaskTs1));

  // 2. Second sync (with local edit)
  const editedState: StudyWorkspaceState = {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === 'task_today_1' ? { ...t, status: 'completed', actualMinutes: 60 } : t
    ),
  };
  const res2 = await syncWorkspaceToCloudCore(uid, editedState, transport, tracker, SIM_SENTINELS);
  assert.ok(res2.writtenCount > 0);

  const taskAfter2 = sim.docs.get(`users/${uid}/tasks/task_today_1`)!;
  assert.ok(sameTimestamp(taskAfter2.createdAt, createdTaskTs), 'createdAt must stay unchanged on 2nd sync');
  assert.ok(
    (taskAfter2.updatedAt as FakeTimestamp).toDate().getTime() > updatedTaskTs1.toDate().getTime(),
    'updatedAt must advance on 2nd sync'
  );
  assert.equal(taskAfter2.status, 'completed');

  // 3. Third sync (even starting from a fresh tracker without in-memory cache!)
  const freshTracker = createSyncSessionTracker();
  const res3 = await syncWorkspaceToCloudCore(uid, editedState, transport, freshTracker, SIM_SENTINELS);
  assert.ok(res3.writtenCount > 0);

  const profileAfter3 = sim.docs.get(`users/${uid}`)!;
  const taskAfter3 = sim.docs.get(`users/${uid}/tasks/task_today_1`)!;
  assert.ok(sameTimestamp(profileAfter3.createdAt, createdProfileTs), 'profile createdAt unchanged on 3rd sync');
  assert.ok(sameTimestamp(taskAfter3.createdAt, createdTaskTs), 'task createdAt unchanged on 3rd sync');
  assert.ok(
    (taskAfter3.updatedAt as FakeTimestamp).toDate().getTime() >
      (taskAfter2.updatedAt as FakeTimestamp).toDate().getTime(),
    'updatedAt must advance on 3rd sync'
  );
});

test('Scenarios 6-10: all 13 collections, isManual, customExamNotices, dailyPlans, and taskHistory sync and load cleanly', async () => {
  const sim = new RulesEnforcingFirestoreSim();
  const transport = sim.createTransport();
  const tracker = createSyncSessionTracker();
  const uid = 'user_alice';
  const state = buildFullTestWorkspace(uid);

  await syncWorkspaceToCloudCore(uid, state, transport, tracker, SIM_SENTINELS);

  // Verify all 13 collections exist in Firestore
  assert.ok(sim.docs.has(`users/${uid}`));
  for (const col of SUBCOLLECTIONS) {
    const found = Array.from(sim.docs.keys()).some((k) => k.startsWith(`users/${uid}/${col}/`));
    assert.ok(found, `Expected documents in collection ${col}`);
  }

  // Load back from cloud into fresh tracker
  const reloadTracker = createSyncSessionTracker();
  const loaded = await loadCloudWorkspaceCore(uid, transport, reloadTracker);
  assert.ok(loaded);
  assert.equal(loaded.profile?.userId, uid);
  assert.equal(loaded.planners?.length, state.planners.length);
  assert.equal(loaded.examProfiles?.length, state.examProfiles.length);
  assert.equal(loaded.subjects?.length, state.subjects.length);
  assert.equal(loaded.chapters?.length, state.chapters.length);
  assert.equal(loaded.lectures?.length, state.lectures.length);
  assert.equal(loaded.tasks?.length, state.tasks.length);
  assert.equal(loaded.dailyPlans?.length, state.dailyPlans.length);
  assert.equal(loaded.practiceRecords?.length, state.practiceRecords.length);
  assert.equal(loaded.tests?.length, state.tests.length);
  assert.equal(loaded.revisionRecords?.length, state.revisionRecords.length);
  assert.equal(loaded.taskHistory?.length, state.taskHistory.length);
  assert.equal(loaded.customExamNotices?.length, state.customExamNotices.length);

  // Verify StudyTask.isManual preservation (both true and false)
  const loadedManual = loaded.tasks?.find((t) => t.id === 'task_manual_custom_1');
  const loadedAuto = loaded.tasks?.find((t) => t.id === 'task_today_1');
  assert.equal(loadedManual?.isManual, true);
  assert.equal(loadedAuto?.isManual, false);

  // Verify DailyPlan, TaskHistoryEntry (with taskTitle), and CustomExamNotice (with summary & isOfficial=false)
  assert.equal(loaded.dailyPlans?.[0].taskIds.length, 4);
  assert.equal(loaded.taskHistory?.[0].taskTitle, state.taskHistory[0].taskTitle);
  assert.equal(loaded.customExamNotices?.[0].summary, state.customExamNotices[0].summary);
  assert.equal(loaded.customExamNotices?.[0].isOfficial, false);

  // Verify 2nd sync after reload updates dailyPlans and skips immutable taskHistory/customExamNotices
  const updatedState: StudyWorkspaceState = {
    ...state,
    dailyPlans: state.dailyPlans.map((d) => ({ ...d, capacityMinutes: 360 })),
  };
  await syncWorkspaceToCloudCore(uid, updatedState, transport, reloadTracker, SIM_SENTINELS);
  assert.equal(sim.docs.get(`users/${uid}/dailyPlans/${state.dailyPlans[0].id}`)?.capacityMinutes, 360);
});

test('Scenarios 11-12: local deletion propagates to Firestore and deleted items never resurrect on reload', async () => {
  const sim = new RulesEnforcingFirestoreSim();
  const transport = sim.createTransport();
  const tracker = createSyncSessionTracker();
  const uid = 'user_alice';
  const state = buildFullTestWorkspace(uid);

  await syncWorkspaceToCloudCore(uid, state, transport, tracker, SIM_SENTINELS);
  assert.ok(sim.docs.has(`users/${uid}/tasks/task_today_2`));
  assert.ok(sim.docs.has(`users/${uid}/customExamNotices/notice_custom_1`));
  assert.ok(sim.docs.has(`users/${uid}/revisionRecords/rev_1`));

  // Delete task, custom notice, and revision record locally
  const afterDelete: StudyWorkspaceState = {
    ...state,
    tasks: state.tasks.filter((t) => t.id !== 'task_today_2'),
    customExamNotices: state.customExamNotices.filter((n) => n.id !== 'notice_custom_1'),
    revisionRecords: state.revisionRecords.filter((r) => r.id !== 'rev_1'),
  };

  const res = await syncWorkspaceToCloudCore(uid, afterDelete, transport, tracker, SIM_SENTINELS);
  assert.equal(res.deletedCount, 3);
  assert.equal(sim.docs.has(`users/${uid}/tasks/task_today_2`), false);
  assert.equal(sim.docs.has(`users/${uid}/customExamNotices/notice_custom_1`), false);
  assert.equal(sim.docs.has(`users/${uid}/revisionRecords/rev_1`), false);

  // Reload from cloud -> deleted items stay gone
  const reloadTracker = createSyncSessionTracker();
  const reloaded = await loadCloudWorkspaceCore(uid, transport, reloadTracker);
  assert.equal(reloaded?.tasks?.some((t) => t.id === 'task_today_2'), false);
  assert.equal(reloaded?.customExamNotices?.some((n) => n.id === 'notice_custom_1'), false);
  assert.equal(reloaded?.revisionRecords?.some((r) => r.id === 'rev_1'), false);
});

test('Scenarios 13-14: offline failure preserves local edits & queued deletions, and reconnection flushes without duplicates', async () => {
  const sim = new RulesEnforcingFirestoreSim();
  const transport = sim.createTransport();
  const tracker = createSyncSessionTracker();
  const uid = 'user_alice';
  const state = buildFullTestWorkspace(uid);

  // Initial online sync
  await syncWorkspaceToCloudCore(uid, state, transport, tracker, SIM_SENTINELS);

  // Go offline, delete task_today_2, add task_offline_new, and queue tombstone
  sim.online = false;
  const offlineState: StudyWorkspaceState = {
    ...state,
    tasks: [
      ...state.tasks.filter((t) => t.id !== 'task_today_2'),
      {
        id: 'task_offline_new',
        userId: uid,
        plannerId: state.planners[0].id,
        date: state.tasks[0].date,
        originalDate: state.tasks[0].date,
        taskType: 'custom',
        title: 'Offline Created Revision Block',
        estimatedMinutes: 40,
        actualMinutes: 0,
        priority: 'medium',
        sequence: 50,
        status: 'pending',
        isFixed: false,
        isManual: true,
        createdAt: state.tasks[0].date,
        updatedAt: state.tasks[0].date,
      },
    ],
  };

  // Record tombstone as StudyContext does
  let pending = tracker.pendingDeletesByUid.get(uid);
  if (!pending) {
    pending = new Set();
    tracker.pendingDeletesByUid.set(uid, pending);
  }
  pending.add(deleteKey('tasks', 'task_today_2'));

  await assert.rejects(
    () => syncWorkspaceToCloudCore(uid, offlineState, transport, tracker, SIM_SENTINELS),
    /offline/i
  );

  // Verify local tombstones & remote pre-offline doc untouched
  assert.ok(pending.has('tasks/task_today_2'));
  assert.ok(sim.docs.has(`users/${uid}/tasks/task_today_2`));
  assert.equal(sim.docs.has(`users/${uid}/tasks/task_offline_new`), false);

  // Even if loadCloudWorkspaceCore runs before flush, pending delete prevents resurrection!
  sim.online = true;
  const preFlushLoaded = await loadCloudWorkspaceCore(uid, transport, tracker);
  assert.equal(preFlushLoaded?.tasks?.some((t) => t.id === 'task_today_2'), false);

  // Reconnect & retry sync -> deletes task_today_2, creates task_offline_new, clears pending tombstone
  const reconnectRes = await syncWorkspaceToCloudCore(uid, offlineState, transport, tracker, SIM_SENTINELS);
  assert.equal(reconnectRes.deletedCount, 1);
  assert.equal(sim.docs.has(`users/${uid}/tasks/task_today_2`), false);
  assert.ok(sim.docs.has(`users/${uid}/tasks/task_offline_new`));
  assert.equal(pending.size, 0);

  // Verify zero duplicate tasks
  const postFlushLoaded = await loadCloudWorkspaceCore(uid, transport, createSyncSessionTracker());
  const offlineTaskCount = postFlushLoaded?.tasks?.filter((t) => t.id === 'task_offline_new').length;
  assert.equal(offlineTaskCount, 1);
});

test('Scenario 15: cross-user access and unverified email writes are strictly rejected', async () => {
  const sim = new RulesEnforcingFirestoreSim();
  const transport = sim.createTransport();
  const uidAlice = 'user_alice';
  const uidBob = 'user_bob';

  const aliceState = buildFullTestWorkspace(uidAlice);
  await syncWorkspaceToCloudCore(uidAlice, aliceState, transport, createSyncSessionTracker(), SIM_SENTINELS);

  // Bob attempts to read or overwrite Alice's workspace -> PERMISSION_DENIED
  sim.currentAuth = { uid: uidBob, emailVerified: true };
  await assert.rejects(
    () => loadCloudWorkspaceCore(uidAlice, transport, createSyncSessionTracker()),
    /PERMISSION_DENIED/
  );
  await assert.rejects(
    () => syncWorkspaceToCloudCore(uidAlice, aliceState, transport, createSyncSessionTracker(), SIM_SENTINELS),
    /PERMISSION_DENIED/
  );
  await assert.rejects(
    () => deleteCloudAccountDataCore(uidAlice, transport, createSyncSessionTracker()),
    /PERMISSION_DENIED/
  );

  // Alice's data remains completely intact
  sim.currentAuth = { uid: uidAlice, emailVerified: true };
  const aliceReloaded = await loadCloudWorkspaceCore(uidAlice, transport, createSyncSessionTracker());
  assert.equal(aliceReloaded?.planners?.length, aliceState.planners.length);

  // Unverified email user cannot write even to their own UID
  sim.currentAuth = { uid: uidBob, emailVerified: false };
  const bobState = buildFullTestWorkspace(uidBob);
  await assert.rejects(
    () => syncWorkspaceToCloudCore(uidBob, bobState, transport, createSyncSessionTracker(), SIM_SENTINELS),
    /Verified email required/
  );
});

test('Scenario 16: legacy and Firestore Timestamp objects normalize into canonical date strings safely', async () => {
  const sim = new RulesEnforcingFirestoreSim();
  const transport = sim.createTransport();
  const uid = 'user_legacy';
  sim.currentAuth = { uid, emailVerified: true };

  // Directly seed legacy Firestore documents with Timestamp objects, plain {seconds, nanoseconds}, missing optional fields
  const tsObj = makeTimestamp(Date.UTC(2026, 4, 15, 10, 30, 0));
  sim.docs.set(`users/${uid}`, {
    userId: uid,
    displayName: 'Legacy Student',
    preferredLanguage: 'en',
    dailyAvailableMinutes: 240,
    theme: 'light',
    createdAt: tsObj,
    updatedAt: { seconds: 1778841000, nanoseconds: 0 },
  });
  sim.docs.set(`users/${uid}/planners/p_legacy`, {
    id: 'p_legacy',
    userId: uid,
    name: 'Legacy Planner',
    status: 'active',
    isPrimary: true,
    schedulingMode: 'balanced',
    dailyCapacityMinutes: 240,
    createdAt: tsObj,
    updatedAt: tsObj,
  });
  sim.docs.set(`users/${uid}/tasks/t_legacy`, {
    id: 't_legacy',
    userId: uid,
    plannerId: 'p_legacy',
    date: '2026-05-15',
    taskType: 'custom',
    title: 'Legacy Task Without isManual',
    estimatedMinutes: 30,
    priority: 'medium',
    sequence: 1,
    status: 'pending',
    // intentionally omit createdAt, updatedAt, isManual
  });
  sim.docs.set(`users/${uid}/taskHistory/h_legacy`, {
    id: 'h_legacy',
    userId: uid,
    plannerId: 'p_legacy',
    taskId: 't_legacy',
    action: 'created',
    toStatus: 'pending',
    createdAt: tsObj,
    // intentionally omit taskTitle and timestamp
  });
  sim.docs.set(`users/${uid}/customExamNotices/n_legacy`, {
    id: 'n_legacy',
    userId: uid,
    title: 'Legacy Notice',
    examName: 'NEET',
    category: 'Official Notice',
    isOfficial: false,
    createdAt: tsObj,
    // intentionally omit summary
  });

  const loaded = await loadCloudWorkspaceCore(uid, transport, createSyncSessionTracker());
  assert.ok(loaded);
  assert.equal(loaded.profile?.createdAt, '2026-05-15T10:30:00.000Z');
  assert.equal(loaded.profile?.updatedAt, new Date(1778841000 * 1000).toISOString());
  assert.equal(loaded.tasks?.[0].isManual, false);
  assert.ok(typeof loaded.tasks?.[0].createdAt === 'string' && loaded.tasks[0].createdAt.length > 0);
  assert.equal(loaded.taskHistory?.[0].taskTitle, '');
  assert.equal(loaded.taskHistory?.[0].timestamp, '2026-05-15T10:30:00.000Z');
  assert.equal(loaded.customExamNotices?.[0].summary, '');

  // Helper edge cases
  assert.equal(normalizeTimestampValue(undefined, 'fallback'), 'fallback');
  assert.equal(normalizeTimestampValue('2026-11-30', 'fallback'), '2026-11-30');
  assert.equal(normalizeTimestampValue({ _seconds: 1700000000, _nanoseconds: 0 }), new Date(1700000000 * 1000).toISOString());

  // Verify collectWorkspaceDocKeys includes all 12 subcollection keys cleanly
  const full = buildFullTestWorkspace(uid);
  const keys = collectWorkspaceDocKeys(full);
  assert.ok(keys.has('customExamNotices/notice_custom_1'));
  assert.ok(keys.has(`dailyPlans/${full.dailyPlans[0].id}`));
  assert.ok(keys.has(`taskHistory/${full.taskHistory[0].id}`));

  // Verify planWorkspaceSyncOps never emits update for immutable docs already known on server
  const known = new Set<string>([
    `users/${uid}`,
    `users/${uid}/taskHistory/${full.taskHistory[0].id}`,
    `users/${uid}/customExamNotices/notice_custom_1`,
  ]);
  const ops = planWorkspaceSyncOps(uid, full, known, new Set(), SIM_SENTINELS);
  assert.equal(
    ops.some(
      (o) =>
        (o.col === 'taskHistory' && o.id === full.taskHistory[0].id) ||
        (o.col === 'customExamNotices' && o.id === 'notice_custom_1')
    ),
    false
  );
});

test('Connection check returns false when offline or unauthenticated and tombstone reconciliation is scoped per UID', async () => {
  const client = await import('./firebaseClient');
  const origNavigator = globalThis.navigator;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: false },
      configurable: true,
    });
    const offlineCheck = await client.checkFirestoreConnection();
    assert.equal(offlineCheck.ok, false);
    assert.equal(offlineCheck.status, 'offline');
    assert.equal(await client.testFirestoreConnection(), false);
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: origNavigator,
      configurable: true,
    });
  }

  // Test tombstone diffing & per-UID isolation via in-memory localStorage mock
  const store = new Map<string, string>();
  const origStorage = (globalThis as Record<string, unknown>).localStorage;
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };

  try {
    const s1 = buildFullTestWorkspace('uid_1');
    const s2: StudyWorkspaceState = {
      ...s1,
      tasks: s1.tasks.filter((t) => t.id !== 'task_today_2'),
      customExamNotices: [],
    };
    client.reconcilePendingDeletionsFromState('uid_1', s1, s2);
    const pending1 = client.getPendingDeletesForUid('uid_1');
    assert.ok(pending1.includes('tasks/task_today_2'));
    assert.ok(pending1.includes('customExamNotices/notice_custom_1'));
    assert.equal(client.getPendingDeletesForUid('uid_2').length, 0);

    // Re-adding task_today_2 clears its tombstone while keeping notice_custom_1
    const s3: StudyWorkspaceState = {
      ...s2,
      tasks: s1.tasks,
    };
    client.reconcilePendingDeletionsFromState('uid_1', s2, s3);
    const pendingAfterReadd = client.getPendingDeletesForUid('uid_1');
    assert.equal(pendingAfterReadd.includes('tasks/task_today_2'), false);
    assert.ok(pendingAfterReadd.includes('customExamNotices/notice_custom_1'));

    // Error formatter turns offline JSON errors into clear human-readable text
    const msg = client.formatSyncErrorMessage(
      new Error(JSON.stringify({ error: 'Failed because the client is offline.' }))
    );
    assert.match(msg, /Offline/i);
  } finally {
    if (origStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      (globalThis as Record<string, unknown>).localStorage = origStorage;
    }
  }
});

test('Task 0.2A.5: DailyPlan deduplication, legacy backwards-compatibility, and failed-chunk deletion retry under rules', async () => {
  const sim = new RulesEnforcingFirestoreSim();
  const transport = sim.createTransport();
  const tracker = createSyncSessionTracker();
  const uid = 'user_rules_02a5';
  sim.currentAuth = { uid, emailVerified: true };

  // 1. Legacy DailyPlan without removedTaskIds & with duplicate taskIds normalizes cleanly
  const legacyRawDp = {
    id: 'dp_legacy_1',
    userId: uid,
    plannerId: 'plan_1',
    date: '2026-11-30',
    capacityMinutes: 300,
    taskIds: ['t1', 't2', 't1', 't3', 't2'],
    isLocked: false,
    createdAt: makeTimestamp(sim.clockMs),
    updatedAt: makeTimestamp(sim.clockMs),
  };
  sim.docs.set(`users/${uid}/dailyPlans/dp_legacy_1`, legacyRawDp);

  const normalizedLegacy = normalizeLoadedDoc(
    'dailyPlans',
    'dp_legacy_1',
    legacyRawDp,
    uid,
    '2026-11-30T00:00:00.000Z'
  ) as StudyWorkspaceState['dailyPlans'][number];
  assert.deepEqual(normalizedLegacy.taskIds, ['t1', 't2', 't3']);
  assert.equal(normalizedLegacy.removedTaskIds, undefined);

  // Merge local plan with duplicate taskIds and removedTaskIds against legacy remote doc
  const merged = mergeConcurrentDailyPlan(
    {
      ...normalizedLegacy,
      taskIds: ['t1', 't1', 't4', 't3', 't4'],
      removedTaskIds: ['t2', 't2'],
    },
    legacyRawDp,
    uid,
    new Set()
  );
  assert.deepEqual(merged.taskIds, ['t1', 't4', 't3']);
  assert.deepEqual(merged.removedTaskIds, ['t2']);

  // Deduplication in backup import
  const seed = createInitialSeedState(uid);
  seed.dailyPlans[0].taskIds = ['task_today_1', 'task_today_1', 'task_today_2', 'task_today_2'];
  seed.dailyPlans[0].removedTaskIds = ['task_old', 'task_old'];
  const imported = validateAndNormalizeImportedWorkspace(seed, uid);
  assert.equal(imported.ok, true);
  if (imported.ok) {
    assert.deepEqual(imported.workspace.dailyPlans[0].taskIds, ['task_today_1', 'task_today_2']);
    assert.deepEqual(imported.workspace.dailyPlans[0].removedTaskIds, ['task_old']);
  }

  // Helper add/remove transitions keep removedTaskIds and taskIds mutually consistent and deduplicated
  const afterRemove = removeTaskIdsFromDailyPlan(normalizedLegacy, ['t2', 't2']);
  assert.deepEqual(afterRemove.taskIds, ['t1', 't3']);
  assert.deepEqual(afterRemove.removedTaskIds, ['t2']);
  const afterReadd = addTaskIdsToDailyPlan(afterRemove, ['t2', 't2']);
  assert.deepEqual(afterReadd.taskIds, ['t1', 't3', 't2']);
  assert.equal(afterReadd.removedTaskIds, undefined);

  // Syncing with rules-enforcing sim commits removedTaskIds updates and clears removedTaskIds cleanly
  const syncState = createInitialSeedState(uid);
  await syncWorkspaceToCloudCore(uid, syncState, transport, tracker, SIM_SENTINELS);
  const removedState: StudyWorkspaceState = {
    ...syncState,
    dailyPlans: [removeTaskIdsFromDailyPlan(syncState.dailyPlans[0], [syncState.tasks[0].id])],
  };
  await syncWorkspaceToCloudCore(uid, removedState, transport, tracker, SIM_SENTINELS);
  const remoteAfterRemove = sim.docs.get(`users/${uid}/dailyPlans/${syncState.dailyPlans[0].id}`)!;
  assert.deepEqual(remoteAfterRemove.removedTaskIds, [syncState.tasks[0].id]);

  // Explicit re-add clears remote removedTaskIds
  const readdedState: StudyWorkspaceState = {
    ...syncState,
    dailyPlans: [addTaskIdsToDailyPlan(removedState.dailyPlans[0], [syncState.tasks[0].id])],
  };
  await syncWorkspaceToCloudCore(uid, readdedState, transport, tracker, SIM_SENTINELS);
  const remoteAfterReadd = sim.docs.get(`users/${uid}/dailyPlans/${syncState.dailyPlans[0].id}`)!;
  assert.deepEqual(remoteAfterReadd.removedTaskIds, []);
  assert.ok((remoteAfterReadd.taskIds as string[]).includes(syncState.tasks[0].id));

  // 2. Failed-chunk deletion retry preserves remaining tombstones & clears cleanly on retry
  const chunkTracker = createSyncSessionTracker();
  const baseChunk = createInitialSeedState(uid);
  const manyTasks: StudyTask[] = [];
  for (let i = 0; i < 12; i++) {
    manyTasks.push({
      ...baseChunk.tasks[0],
      id: `chunk_task_${i}`,
      title: `Chunk Task ${i}`,
    });
  }
  const fullChunkState: StudyWorkspaceState = {
    ...baseChunk,
    tasks: [...baseChunk.tasks, ...manyTasks],
  };
  await syncWorkspaceToCloudCore(uid, fullChunkState, transport, chunkTracker, SIM_SENTINELS);
  assert.ok(sim.docs.has(`users/${uid}/tasks/chunk_task_11`));

  // Delete all 12 extra tasks locally, force chunk #2 to fail with chunkSize = 5
  const afterMassDelete: StudyWorkspaceState = {
    ...baseChunk,
  };
  const pendingSet = new Set(manyTasks.map((t) => deleteKey('tasks', t.id)));
  chunkTracker.pendingDeletesByUid.set(uid, pendingSet);

  let deleteChunksSeen = 0;
  const flakyTransport: SyncTransport = {
    ...transport,
    commitOps: async (ops) => {
      if (ops.some((o) => o.kind === 'delete')) {
        deleteChunksSeen++;
        if (deleteChunksSeen === 2) {
          throw new Error('Transient chunk 2 failure');
        }
      }
      return transport.commitOps(ops);
    },
  };

  await assert.rejects(
    () => syncWorkspaceToCloudCore(uid, afterMassDelete, flakyTransport, chunkTracker, SIM_SENTINELS, 5),
    /Transient chunk 2 failure/
  );
  // First chunk's tombstones succeeded and cleared; remaining chunk tombstones stayed queued!
  assert.ok(chunkTracker.pendingDeletesByUid.get(uid)!.size > 0);
  const remainingBeforeRetry = Array.from(sim.docs.keys()).filter((k) =>
    k.includes('chunk_task_')
  );
  assert.ok(remainingBeforeRetry.length > 0 && remainingBeforeRetry.length < 12);

  // Retry succeeds and deletes all remaining chunk tasks
  await syncWorkspaceToCloudCore(uid, afterMassDelete, transport, chunkTracker, SIM_SENTINELS, 5);
  const remainingAfterRetry = Array.from(sim.docs.keys()).filter((k) =>
    k.includes('chunk_task_')
  );
  assert.equal(remainingAfterRetry.length, 0);
  assert.equal(chunkTracker.pendingDeletesByUid.get(uid)!.size, 0);
  assert.deepEqual(dedupeStringList(['a', 'b', 'a', 'c']), ['a', 'b', 'c']);
});

test('0.2A.7-boundary: DailyPlan removedTaskIds allows 1000 markers, rejects >1000 pre-commit without silent truncation, and succeeds on retry after reduction', async () => {
  const sim = new RulesEnforcingFirestoreSim();
  const baseTransport = sim.createTransport();
  let commitCalls = 0;
  const countingTransport: SyncTransport = {
    ...baseTransport,
    commitOps: async (ops) => {
      commitCalls++;
      return baseTransport.commitOps(ops);
    },
  };
  const tracker = createSyncSessionTracker();
  const uid = 'user_dp_boundary';
  sim.currentAuth = { uid, emailVerified: true };

  // Seed initial workspace
  const base = createInitialSeedState(uid);
  const dpId = base.dailyPlans[0].id;
  await syncWorkspaceToCloudCore(uid, base, countingTransport, tracker, SIM_SENTINELS);

  // 1. Exactly 1,000 unique removedTaskIds succeeds cleanly under RulesEnforcingFirestoreSim
  const exact1000 = Array.from({ length: MAX_DAILY_PLAN_REMOVED_TASK_IDS }, (_, i) => `rem_1k_${i}`);
  const state1000: StudyWorkspaceState = {
    ...base,
    dailyPlans: [
      {
        ...base.dailyPlans[0],
        removedTaskIds: exact1000,
      },
    ],
  };
  await syncWorkspaceToCloudCore(uid, state1000, countingTransport, tracker, SIM_SENTINELS);
  const remote1000 = sim.docs.get(`users/${uid}/dailyPlans/${dpId}`)!;
  assert.equal((remote1000.removedTaskIds as string[]).length, 1000);

  const loaded1000 = await loadCloudWorkspaceCore(uid, baseTransport, tracker);
  assert.equal(loaded1000?.dailyPlans?.[0].removedTaskIds?.length, 1000);

  // 2. 1,001 unique markers (direct) fails cleanly BEFORE commitOps is ever called
  const direct1001 = [...exact1000, 'rem_1k_overflow'];
  const state1001: StudyWorkspaceState = {
    ...state1000,
    dailyPlans: [
      {
        ...state1000.dailyPlans[0],
        removedTaskIds: direct1001,
      },
    ],
  };
  const commitsBeforeDirectOverflow = commitCalls;
  await assert.rejects(
    () => syncWorkspaceToCloudCore(uid, state1001, countingTransport, tracker, SIM_SENTINELS),
    (err: unknown) =>
      err instanceof DailyPlanRemovedLimitError &&
      err.dailyPlanId === dpId &&
      err.markerCount === 1001 &&
      err.maxAllowed === 1000
  );
  assert.equal(commitCalls, commitsBeforeDirectOverflow);
  assert.equal((sim.docs.get(`users/${uid}/dailyPlans/${dpId}`)!.removedTaskIds as string[]).length, 1000);
  // Zero silent truncation of local markers
  assert.equal(state1001.dailyPlans[0].removedTaskIds?.length, 1001);

  // 3. Concurrent union exceeding 1,000 (600 existing remote + 500 distinct local = 1,100 unique)
  //    also fails pre-commit before emitting batch ops!
  const simConcurrent = new RulesEnforcingFirestoreSim();
  simConcurrent.currentAuth = { uid, emailVerified: true };
  const baseTransportConcurrent = simConcurrent.createTransport();
  let commitCallsConcurrent = 0;
  const countingTransportConcurrent: SyncTransport = {
    ...baseTransportConcurrent,
    commitOps: async (ops) => {
      commitCallsConcurrent++;
      return baseTransportConcurrent.commitOps(ops);
    },
  };
  const trackerDeviceA = createSyncSessionTracker();
  const remote600 = Array.from({ length: 600 }, (_, i) => `rem_remote_${i}`);
  const state600: StudyWorkspaceState = {
    ...base,
    dailyPlans: [
      {
        ...base.dailyPlans[0],
        removedTaskIds: remote600,
      },
    ],
  };
  await syncWorkspaceToCloudCore(
    uid,
    state600,
    countingTransportConcurrent,
    trackerDeviceA,
    SIM_SENTINELS
  );

  const trackerDeviceB = createSyncSessionTracker();
  const local500 = Array.from({ length: 500 }, (_, i) => `rem_local_${i}`);
  const deviceBOverflow: StudyWorkspaceState = {
    ...base,
    dailyPlans: [
      {
        ...base.dailyPlans[0],
        removedTaskIds: local500,
      },
    ],
  };
  const commitsBeforeMergeOverflow = commitCallsConcurrent;
  await assert.rejects(
    () =>
      syncWorkspaceToCloudCore(
        uid,
        deviceBOverflow,
        countingTransportConcurrent,
        trackerDeviceB,
        SIM_SENTINELS
      ),
    (err: unknown) =>
      err instanceof DailyPlanRemovedLimitError && err.markerCount === 1100
  );
  assert.equal(commitCallsConcurrent, commitsBeforeMergeOverflow);
  assert.equal(
    (simConcurrent.docs.get(`users/${uid}/dailyPlans/${dpId}`)!.removedTaskIds as string[]).length,
    600
  );

  // 4. Retry once reduced <= 1,000 (e.g., re-adding 'rem_1k_overflow') succeeds cleanly
  const trackerRetry = createSyncSessionTracker();
  await syncWorkspaceToCloudCore(uid, state1000, countingTransport, trackerRetry, SIM_SENTINELS);
  const overflowReadded = addTaskIdsToDailyPlan(state1001.dailyPlans[0], ['rem_1k_overflow']);
  trackerRetry.pendingDailyPlanReaddsByUid.set(uid, new Set([`${dpId}::rem_1k_overflow`]));
  const retryRes = await syncWorkspaceToCloudCore(
    uid,
    { ...state1001, dailyPlans: [overflowReadded] },
    countingTransport,
    trackerRetry,
    SIM_SENTINELS
  );
  assert.ok(retryRes.writtenCount >= 1);
  assert.ok(retryRes.effectiveState.dailyPlans[0].taskIds.includes('rem_1k_overflow'));
  assert.equal(retryRes.effectiveState.dailyPlans[0].removedTaskIds?.length, 1000);
});

test('0.2B.2B-G01: validateAndNormalizeImportedWorkspace and normalizeLoadedDoc sanitize corrupt/out-of-range numeric fields', () => {
  const uid = 'user_num_norm';
  const seed = createInitialSeedState(uid);
  const corruptImport = {
    ...seed,
    profile: {
      ...seed.profile,
      dailyAvailableMinutes: Number.NaN,
      preferredStudyDays: [0, 1, 9, -2, Number.NaN, 3.4],
      revisionIntervals: [0, -3, Number.POSITIVE_INFINITY, 7],
      chapterWeights: {
        lectures: Number.NaN,
        notes: 250,
        practice: -10,
        pyq: Number.POSITIVE_INFINITY,
        revision: 20,
      },
    },
    planners: [
      {
        ...seed.planners[0],
        dailyCapacityMinutes: 0,
        studyDays: [1, 2, 12, Number.NaN],
      },
      ...seed.planners.slice(1),
    ],
    examProfiles: [
      {
        ...seed.examProfiles[0],
        targetYear: 1800,
      },
      ...seed.examProfiles.slice(1),
    ],
    chapters: [
      {
        ...seed.chapters[0],
        estimatedHours: Number.POSITIVE_INFINITY,
        progress: {
          lectures: Number.POSITIVE_INFINITY,
          notes: -25,
          practice: 50,
          pyq: Number.NaN,
          revision: 150,
        },
      },
      ...seed.chapters.slice(1),
    ],
  };

  const imported = validateAndNormalizeImportedWorkspace(corruptImport, uid);
  assert.equal(imported.ok, true);
  if (imported.ok) {
    assert.equal(imported.workspace.profile.dailyAvailableMinutes, 300);
    assert.deepEqual(imported.workspace.profile.preferredStudyDays, [0, 1, 6, 0, 3]);
    assert.deepEqual(imported.workspace.profile.revisionIntervals, [1, 1, 7]);
    assert.equal(imported.workspace.profile.chapterWeights.lectures, 35);
    assert.equal(imported.workspace.profile.chapterWeights.notes, 100);
    assert.equal(imported.workspace.profile.chapterWeights.practice, 0);
    assert.equal(imported.workspace.profile.chapterWeights.pyq, 15);
    assert.equal(imported.workspace.planners[0].dailyCapacityMinutes, 30);
    assert.deepEqual(imported.workspace.planners[0].studyDays, [1, 2, 6]);
    assert.equal(imported.workspace.examProfiles[0].targetYear, 2024);
    assert.equal(imported.workspace.chapters[0].estimatedHours, 0);
    assert.equal(imported.workspace.chapters[0].progress.lectures, 0);
    assert.equal(imported.workspace.chapters[0].progress.notes, 0);
    assert.equal(imported.workspace.chapters[0].progress.revision, 100);
  }

  const normalizedTest = normalizeLoadedDoc(
    'tests',
    'test_nan',
    {
      plannerId: seed.planners[0].id,
      title: 'Test NaN',
      obtainedMarks: Number.NaN,
      maxMarks: 300,
    },
    uid,
    '2026-12-01T00:00:00.000Z'
  ) as StudyWorkspaceState['tests'][number];
  assert.equal(normalizedTest.obtainedMarks, undefined);
});

// ============================================================================
// Practice Record Persistence Sanitization & KPI Alignment (R-01, R-02)
// ============================================================================

test('R-01: normalizeLoadedDoc sanitizes cross-field, negative, fractional, and non-finite practice counts and preserves immutability', () => {
  const uid = 'user_prac_norm';
  const fallback = '2026-12-01T00:00:00.000Z';

  const crossFieldRaw = Object.freeze({
    plannerId: 'planner_1',
    subjectId: 'sub_1',
    chapterId: 'ch_1',
    title: 'Corrupt Cross-Field',
    practiceType: 'dpp',
    status: 'completed',
    totalQuestions: 20,
    attemptedQuestions: 50,
    correctAnswers: 18,
    incorrectAnswers: 10,
    skippedQuestions: 99,
    completionDate: '2026-12-10',
  });
  const crossField = normalizeLoadedDoc(
    'practiceRecords',
    'prac_cross',
    crossFieldRaw,
    uid,
    fallback
  ) as PracticeRecord;
  assert.equal(crossField.status, 'completed');
  assert.equal(crossField.totalQuestions, 20);
  assert.equal(crossField.attemptedQuestions, 20);
  assert.equal(crossField.correctAnswers, 18);
  assert.equal(crossField.incorrectAnswers, 2);
  assert.equal(crossField.skippedQuestions, 0);
  assert.equal(crossField.completionDate, '2026-12-10');

  const nonFinite = normalizeLoadedDoc(
    'practiceRecords',
    'prac_nonfinite',
    {
      plannerId: 'planner_1',
      subjectId: 'sub_1',
      chapterId: 'ch_1',
      title: 'Non-finite',
      practiceType: 'pyq',
      status: 'completed',
      totalQuestions: Number.NaN,
      attemptedQuestions: Number.POSITIVE_INFINITY,
      correctAnswers: -5,
      incorrectAnswers: -0,
      skippedQuestions: -10,
    },
    uid,
    fallback
  ) as PracticeRecord;
  assert.equal(nonFinite.totalQuestions, 10);
  assert.equal(nonFinite.attemptedQuestions, 0);
  assert.equal(nonFinite.correctAnswers, 0);
  assert.equal(Object.is(nonFinite.incorrectAnswers, 0), true);
  assert.equal(nonFinite.skippedQuestions, 10);

  const fractional = normalizeLoadedDoc(
    'practiceRecords',
    'prac_frac',
    {
      plannerId: 'planner_1',
      subjectId: 'sub_1',
      chapterId: 'ch_1',
      title: 'Fractional',
      practiceType: 'dpp',
      status: 'completed',
      totalQuestions: 20.6,
      attemptedQuestions: 10.4,
      correctAnswers: 5.7,
      incorrectAnswers: 4.9,
      skippedQuestions: 1,
    },
    uid,
    fallback
  ) as PracticeRecord;
  assert.equal(fractional.totalQuestions, 21);
  assert.equal(fractional.attemptedQuestions, 10);
  assert.equal(fractional.correctAnswers, 6);
  assert.equal(fractional.incorrectAnswers, 4);
  assert.equal(fractional.skippedQuestions, 11);

  const outOfBoundsLow = normalizeLoadedDoc(
    'practiceRecords',
    'prac_low',
    {
      plannerId: 'planner_1',
      subjectId: 'sub_1',
      chapterId: 'ch_1',
      title: 'Low Bound',
      practiceType: 'dpp',
      status: 'completed',
      totalQuestions: 0,
      attemptedQuestions: -1,
      correctAnswers: -2,
      incorrectAnswers: -3,
    },
    uid,
    fallback
  ) as PracticeRecord;
  assert.equal(outOfBoundsLow.totalQuestions, 1);
  assert.equal(outOfBoundsLow.attemptedQuestions, 0);
  assert.equal(outOfBoundsLow.correctAnswers, 0);
  assert.equal(outOfBoundsLow.incorrectAnswers, 0);
  assert.equal(outOfBoundsLow.skippedQuestions, 1);

  const outOfBoundsHigh = normalizeLoadedDoc(
    'practiceRecords',
    'prac_high',
    {
      plannerId: 'planner_1',
      subjectId: 'sub_1',
      chapterId: 'ch_1',
      title: 'High Bound',
      practiceType: 'dpp',
      status: 'completed',
      totalQuestions: 2500,
      attemptedQuestions: 2500,
      correctAnswers: 1500,
      incorrectAnswers: 1500,
    },
    uid,
    fallback
  ) as PracticeRecord;
  assert.equal(outOfBoundsHigh.totalQuestions, 1000);
  assert.equal(outOfBoundsHigh.attemptedQuestions, 1000);
  assert.equal(outOfBoundsHigh.correctAnswers, 1000);
  assert.equal(outOfBoundsHigh.incorrectAnswers, 0);
  assert.equal(outOfBoundsHigh.skippedQuestions, 0);
});

test('R-01: malformed status normalizes to pending, clears counts and completionDate, and enables subsequent non-count edits', () => {
  const uid = 'user_prac_status';
  const seed = createInitialSeedState(uid);
  const fallback = '2026-12-01T00:00:00.000Z';

  const malformedStatuses: unknown[] = ['pending', undefined, null, 'done', '', 123];
  for (let i = 0; i < malformedStatuses.length; i++) {
    const rec = normalizeLoadedDoc(
      'practiceRecords',
      `prac_status_${i}`,
      {
        plannerId: seed.planners[0].id,
        subjectId: seed.subjects[0].id,
        chapterId: seed.chapters[0].id,
        title: `Status Test ${i}`,
        practiceType: 'dpp',
        status: malformedStatuses[i],
        totalQuestions: 30,
        attemptedQuestions: 15,
        correctAnswers: 12,
        incorrectAnswers: 3,
        skippedQuestions: 0,
        completionDate: '2026-12-10',
      },
      uid,
      fallback
    ) as PracticeRecord;
    assert.equal(rec.status, 'pending');
    assert.equal(rec.totalQuestions, 30);
    assert.equal(rec.attemptedQuestions, 0);
    assert.equal(rec.correctAnswers, 0);
    assert.equal(rec.incorrectAnswers, 0);
    assert.equal(rec.skippedQuestions, 30);
    assert.equal(rec.completionDate, undefined);
  }

  const sanitizedPending = normalizeLoadedDoc(
    'practiceRecords',
    'prac_pending_edit',
    {
      plannerId: seed.practiceRecords[1].plannerId,
      subjectId: seed.practiceRecords[1].subjectId,
      chapterId: seed.practiceRecords[1].chapterId,
      title: 'Corrupt Pending',
      practiceType: 'pyq',
      status: 'pending',
      totalQuestions: 40,
      attemptedQuestions: 20,
      correctAnswers: 16,
      incorrectAnswers: 4,
      skippedQuestions: 0,
      completionDate: '2026-12-05',
    },
    uid,
    fallback
  ) as PracticeRecord;

  const ws: StudyWorkspaceState = {
    ...seed,
    practiceRecords: [...seed.practiceRecords, sanitizedPending],
  };
  const updated = updatePracticeRecordInWorkspace(
    ws,
    'prac_pending_edit',
    { title: 'Renamed Pending' },
    '2026-12-20'
  );
  assert.equal(updated.ok, true);
  if (updated.ok) {
    assert.equal(updated.record.title, 'Renamed Pending');
    assert.equal(updated.record.status, 'pending');
    assert.equal(updated.record.skippedQuestions, 40);
    assert.equal(updated.record.completionDate, undefined);
  }
});

test('R-01: outbound buildPracticePayloads sanitizes corrupt in-memory records under RulesEnforcingFirestoreSim and round-trips idempotently', async () => {
  const uid = 'user_prac_sync';
  const sim = new RulesEnforcingFirestoreSim();
  sim.currentAuth = { uid, emailVerified: true };
  const transport = sim.createTransport();
  const tracker = createSyncSessionTracker();

  const seed = createInitialSeedState(uid);
  const corruptCompleted: PracticeRecord = {
    ...seed.practiceRecords[0],
    id: 'prac_corrupt_out_done',
    totalQuestions: 25,
    attemptedQuestions: 40,
    correctAnswers: 20,
    incorrectAnswers: 10,
    skippedQuestions: 99,
    status: 'completed',
    completionDate: '2026-12-10',
  };
  const corruptPending: PracticeRecord = {
    ...seed.practiceRecords[1],
    id: 'prac_corrupt_out_pend',
    totalQuestions: Number.NaN,
    attemptedQuestions: 10,
    correctAnswers: 7,
    incorrectAnswers: 3,
    skippedQuestions: 0,
    status: 'pending',
    completionDate: '2026-12-11',
  };
  const state: StudyWorkspaceState = {
    ...seed,
    practiceRecords: [...seed.practiceRecords, corruptCompleted, corruptPending],
  };

  await syncWorkspaceToCloudCore(uid, state, transport, tracker, SIM_SENTINELS);

  const rawDone = sim.docs.get(`users/${uid}/practiceRecords/prac_corrupt_out_done`)!;
  assert.equal(rawDone.status, 'completed');
  assert.equal(rawDone.totalQuestions, 25);
  assert.equal(rawDone.attemptedQuestions, 25);
  assert.equal(rawDone.correctAnswers, 20);
  assert.equal(rawDone.incorrectAnswers, 5);
  assert.equal(rawDone.skippedQuestions, 0);
  assert.equal(rawDone.completionDate, '2026-12-10');

  const rawPend = sim.docs.get(`users/${uid}/practiceRecords/prac_corrupt_out_pend`)!;
  assert.equal(rawPend.status, 'pending');
  assert.equal(rawPend.totalQuestions, 10);
  assert.equal(rawPend.attemptedQuestions, 0);
  assert.equal(rawPend.correctAnswers, 0);
  assert.equal(rawPend.incorrectAnswers, 0);
  assert.equal(rawPend.skippedQuestions, 10);
  assert.equal(rawPend.completionDate, '');

  const rawSeedPend = sim.docs.get(`users/${uid}/practiceRecords/prac_2`)!;
  assert.equal(rawSeedPend.status, 'pending');
  assert.equal(rawSeedPend.totalQuestions, 40);
  assert.equal(rawSeedPend.skippedQuestions, 40);

  const rawSeedDone = sim.docs.get(`users/${uid}/practiceRecords/prac_1`)!;
  assert.equal(rawSeedDone.totalQuestions, 30);
  assert.equal(rawSeedDone.attemptedQuestions, 26);
  assert.equal(rawSeedDone.correctAnswers, 22);
  assert.equal(rawSeedDone.incorrectAnswers, 4);
  assert.equal(rawSeedDone.skippedQuestions, 4);

  // Reload + idempotency check
  const freshTracker = createSyncSessionTracker();
  const loaded = await loadCloudWorkspaceCore(uid, transport, freshTracker);
  assert.ok(loaded && loaded.practiceRecords);
  const loadedDone = loaded.practiceRecords.find((r) => r.id === 'prac_corrupt_out_done')!;
  const loadedPend = loaded.practiceRecords.find((r) => r.id === 'prac_corrupt_out_pend')!;
  const loadedSeedDone = loaded.practiceRecords.find((r) => r.id === 'prac_1')!;
  const loadedSeedPend = loaded.practiceRecords.find((r) => r.id === 'prac_2')!;

  assert.equal(loadedPend.completionDate, undefined);
  assert.equal(loadedSeedPend.skippedQuestions, 40);
  assert.equal(loadedSeedDone.attemptedQuestions, 26);
  assert.equal(loadedSeedDone.correctAnswers, 22);
  assert.equal(loadedSeedDone.incorrectAnswers, 4);
  assert.equal(loadedSeedDone.skippedQuestions, 4);

  const reloadTwiceDone = normalizeLoadedDoc(
    'practiceRecords',
    loadedDone.id,
    loadedDone as unknown as Record<string, unknown>,
    uid,
    loadedDone.createdAt
  ) as PracticeRecord;
  const reloadTwicePend = normalizeLoadedDoc(
    'practiceRecords',
    loadedPend.id,
    loadedPend as unknown as Record<string, unknown>,
    uid,
    loadedPend.createdAt
  ) as PracticeRecord;
  assert.deepEqual(reloadTwiceDone, loadedDone);
  assert.deepEqual(reloadTwicePend, loadedPend);

  // Second sync + reload yields identical counts & status
  await syncWorkspaceToCloudCore(
    uid,
    { ...state, practiceRecords: loaded.practiceRecords },
    transport,
    tracker,
    SIM_SENTINELS
  );
  const loadedAgain = await loadCloudWorkspaceCore(uid, transport, createSyncSessionTracker());
  assert.ok(loadedAgain && loadedAgain.practiceRecords);
  assert.deepEqual(
    loadedAgain.practiceRecords.map(({ id, status, totalQuestions, attemptedQuestions, correctAnswers, incorrectAnswers, skippedQuestions, completionDate }) => ({
      id,
      status,
      totalQuestions,
      attemptedQuestions,
      correctAnswers,
      incorrectAnswers,
      skippedQuestions,
      completionDate,
    })),
    loaded.practiceRecords.map(({ id, status, totalQuestions, attemptedQuestions, correctAnswers, incorrectAnswers, skippedQuestions, completionDate }) => ({
      id,
      status,
      totalQuestions,
      attemptedQuestions,
      correctAnswers,
      incorrectAnswers,
      skippedQuestions,
      completionDate,
    }))
  );
});

test('R-01: JSON backup import normalizes corrupt practice records identically to Firestore load without mutating input', () => {
  const uid = 'user_prac_import';
  const seed = createInitialSeedState(uid);
  const rawImport = {
    ...seed,
    practiceRecords: [
      {
        ...seed.practiceRecords[0],
        id: 'imp_done',
        totalQuestions: 15,
        attemptedQuestions: 25,
        correctAnswers: 10,
        incorrectAnswers: 9,
        skippedQuestions: 50,
        status: 'completed',
      },
      {
        ...seed.practiceRecords[1],
        id: 'imp_bad_status',
        totalQuestions: 20,
        attemptedQuestions: 12,
        correctAnswers: 8,
        incorrectAnswers: 4,
        skippedQuestions: 8,
        status: 'invalid_state',
        completionDate: '2026-12-09',
      },
    ],
  };
  const snapshot = JSON.stringify(rawImport);
  const res = validateAndNormalizeImportedWorkspace(rawImport, uid);
  assert.equal(res.ok, true);
  if (res.ok) {
    const impDone = res.workspace.practiceRecords.find((r) => r.id === 'imp_done')!;
    assert.equal(impDone.status, 'completed');
    assert.equal(impDone.totalQuestions, 15);
    assert.equal(impDone.attemptedQuestions, 15);
    assert.equal(impDone.correctAnswers, 10);
    assert.equal(impDone.incorrectAnswers, 5);
    assert.equal(impDone.skippedQuestions, 0);

    const impBad = res.workspace.practiceRecords.find((r) => r.id === 'imp_bad_status')!;
    assert.equal(impBad.status, 'pending');
    assert.equal(impBad.totalQuestions, 20);
    assert.equal(impBad.attemptedQuestions, 0);
    assert.equal(impBad.correctAnswers, 0);
    assert.equal(impBad.incorrectAnswers, 0);
    assert.equal(impBad.skippedQuestions, 20);
    assert.equal(impBad.completionDate, undefined);
  }
  assert.equal(JSON.stringify(rawImport), snapshot);
});

test('R-02: completed-only PracticeView KPI formula matches computeDashboardMetrics accuracy including zero-attempt null state', () => {
  const uid = 'user_prac_kpi';
  const seed = createInitialSeedState(uid);
  const plannerId = seed.planners[0].id;

  // Formula mirrored from PracticeView.tsx (calculation parity check; no DOM render)
  const computePracticeViewKpis = (records: PracticeRecord[]) => {
    const completedRecords = records.filter((r) => r.status === 'completed');
    const totalAttempted = completedRecords.reduce(
      (s, r) => s + sanitizeFiniteNonNegative(r.attemptedQuestions, 0),
      0
    );
    const totalCorrect = completedRecords.reduce(
      (s, r) => s + sanitizeFiniteNonNegative(r.correctAnswers, 0),
      0
    );
    const totalIncorrect = completedRecords.reduce(
      (s, r) => s + sanitizeFiniteNonNegative(r.incorrectAnswers, 0),
      0
    );
    const totalValid = totalCorrect + totalIncorrect;
    const overallAccuracy =
      totalValid > 0
        ? Math.min(100, Math.max(0, Math.round((totalCorrect / totalValid) * 1000) / 10))
        : null;
    const pendingCount = records.filter((r) => r.status === 'pending').length;
    return { totalAttempted, totalIncorrect, overallAccuracy, pendingCount };
  };

  // Mixed completed + corrupt pending record with non-zero counts
  const wsMixed: StudyWorkspaceState = {
    ...seed,
    practiceRecords: [
      {
        ...seed.practiceRecords[0],
        plannerId,
        status: 'completed',
        totalQuestions: 30,
        attemptedQuestions: 26,
        correctAnswers: 22,
        incorrectAnswers: 4,
        skippedQuestions: 4,
      },
      {
        ...seed.practiceRecords[1],
        plannerId,
        status: 'pending',
        totalQuestions: 40,
        attemptedQuestions: 30,
        correctAnswers: 5,
        incorrectAnswers: 25,
        skippedQuestions: 10,
      },
    ],
  };
  const kpisMixed = computePracticeViewKpis(wsMixed.practiceRecords.filter((r) => r.plannerId === plannerId));
  const dashMixed = computeDashboardMetrics(wsMixed, plannerId, '2026-12-20');
  assert.equal(kpisMixed.totalAttempted, 26);
  assert.equal(kpisMixed.totalIncorrect, 4);
  assert.equal(kpisMixed.pendingCount, 1);
  assert.equal(kpisMixed.overallAccuracy, dashMixed.practiceAccuracyPercent);
  assert.equal(kpisMixed.overallAccuracy, 84.6);

  // Zero valid attempts (pending only, even with corrupt counts) -> null (renders '—')
  const wsZero: StudyWorkspaceState = {
    ...seed,
    practiceRecords: [wsMixed.practiceRecords[1]],
  };
  const kpisZero = computePracticeViewKpis(wsZero.practiceRecords.filter((r) => r.plannerId === plannerId));
  const dashZero = computeDashboardMetrics(wsZero, plannerId, '2026-12-20');
  assert.equal(kpisZero.totalAttempted, 0);
  assert.equal(kpisZero.totalIncorrect, 0);
  assert.equal(kpisZero.pendingCount, 1);
  assert.equal(kpisZero.overallAccuracy, null);
  assert.equal(dashZero.practiceAccuracyPercent, null);
});

// ============================================================================
// R-03 Backup Import Validation Preflight & Atomicity
// ============================================================================

class RecordingInMemoryStorage implements StorageLike {
  public readonly map = new Map<string, string>();
  public setCalls = 0;
  public removeCalls = 0;

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.setCalls += 1;
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.removeCalls += 1;
    this.map.delete(key);
  }
}

function makeR03ValidWorkspace(uid = 'user_r03') {
  return createInitialSeedState(uid);
}

test('R-03: schemaVersion accepts missing/undefined and numeric 1, rejects all invalid/unsupported values', () => {
  const uid = 'user_r03_ver';
  const base = makeR03ValidWorkspace(uid);

  const missingVer: Record<string, unknown> = { ...base };
  delete missingVer.schemaVersion;
  const resMissing = validateAndNormalizeImportedWorkspace(missingVer, uid);
  assert.equal(resMissing.ok, true);
  if (resMissing.ok) assert.equal(resMissing.workspace.schemaVersion, 1);

  const resOne = validateAndNormalizeImportedWorkspace({ ...base, schemaVersion: 1 }, uid);
  assert.equal(resOne.ok, true);
  if (resOne.ok) assert.equal(resOne.workspace.schemaVersion, 1);

  for (const badVersion of [0, 2, -1, 1.5, '1', null, true, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
    const res = validateBackupBeforeNormalize({ ...base, schemaVersion: badVersion });
    assert.equal(res.ok, false, `Expected schemaVersion=${String(badVersion)} to be rejected`);
  }
});

test('R-03: rejects non-object elements, missing/empty/non-string IDs, and intra-collection post-sanitizeId duplicates while allowing cross-collection duplicate IDs', () => {
  const uid = 'user_r03_ids';
  const base = makeR03ValidWorkspace(uid);

  // Non-object elements
  for (const badEl of [null, 'str', 42, []]) {
    assert.equal(
      validateBackupBeforeNormalize({ ...base, subjects: [badEl] }).ok,
      false
    );
  }

  // Missing, empty, whitespace, and non-string IDs (no synthesis)
  for (const badId of [undefined, '', '   ', 123, null, {}]) {
    assert.equal(
      validateBackupBeforeNormalize({
        ...base,
        subjects: [{ ...base.subjects[0], id: badId }],
      }).ok,
      false
    );
    assert.equal(
      validateBackupBeforeNormalize({
        ...base,
        customExamNotices: [
          {
            id: badId,
            title: 'Notice',
            examName: 'Custom',
            category: 'Official Notice',
            source: 'Source',
            publicationDate: '2026-12-01',
            lastVerifiedDate: '2026-12-01',
            sourceUrl: '',
            summary: '',
            isOfficial: false,
          },
        ],
      }).ok,
      false
    );
  }

  // Exact duplicate within same collection
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      subjects: [base.subjects[0], { ...base.subjects[0] }],
    }).ok,
    false
  );

  // Post-sanitizeId collision within same collection ('sub.1' and 'sub_1' both -> 'sub_1')
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      planners: [
        base.planners[0],
        { ...base.planners[0], id: 'plan.x' },
        { ...base.planners[0], id: 'plan_x' },
      ],
    }).ok,
    false
  );

  // Cross-collection duplicate IDs are allowed
  const sharedId = 'shared_id_01';
  const crossCol = makeR03ValidWorkspace(uid);
  const plannerId = crossCol.planners[0].id;
  crossCol.examProfiles = [{ ...crossCol.examProfiles[0], id: sharedId, plannerId }];
  crossCol.subjects = [{ ...crossCol.subjects[0], id: sharedId, plannerId, examProfileIds: [sharedId] }];
  crossCol.chapters = [{ ...crossCol.chapters[0], id: sharedId, plannerId, subjectId: sharedId, prerequisiteIds: [] }];
  crossCol.lectures = [{ ...crossCol.lectures[0], id: sharedId, plannerId, subjectId: sharedId, chapterId: sharedId }];
  crossCol.tasks = [{ ...crossCol.tasks[0], id: sharedId, plannerId, subjectId: sharedId, chapterId: sharedId, lectureId: sharedId }];
  crossCol.dailyPlans = [{ ...crossCol.dailyPlans[0], id: sharedId, plannerId, taskIds: [sharedId], removedTaskIds: [] }];
  crossCol.practiceRecords = [{ ...crossCol.practiceRecords[0], id: sharedId, plannerId, subjectId: sharedId, chapterId: sharedId }];
  crossCol.tests = [{ ...crossCol.tests[0], id: sharedId, plannerId, examProfileId: sharedId, subjectIds: [sharedId], chapterIds: [sharedId] }];
  crossCol.revisionRecords = [{ ...crossCol.revisionRecords[0], id: sharedId, plannerId, subjectId: sharedId, chapterId: sharedId }];
  crossCol.taskHistory = [{ ...crossCol.taskHistory[0], id: sharedId, plannerId, taskId: sharedId }];
  assert.equal(validateAndNormalizeImportedWorkspace(crossCol, uid).ok, true);
});

test('R-03: rejects dangerous prototype keys and circular references while preserving legitimate extra fields', () => {
  const uid = 'user_r03_proto';
  const base = makeR03ValidWorkspace(uid);

  const jsonWithRootProto = JSON.stringify(base).replace('{', '{"__proto__":{"polluted":true},');
  const parsedRootProto = JSON.parse(jsonWithRootProto);
  assert.equal(validateBackupBeforeNormalize(parsedRootProto).ok, false);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  const nestedCtor = JSON.parse(
    JSON.stringify({
      ...base,
      subjects: [{ ...base.subjects[0], nested: { constructor: { prototype: { hacked: true } } } }],
    })
  );
  assert.equal(validateBackupBeforeNormalize(nestedCtor).ok, false);

  const nestedProtoKey = JSON.parse(
    JSON.stringify({
      ...base,
      profile: { ...base.profile, prototype: { x: 1 } },
    })
  );
  assert.equal(validateBackupBeforeNormalize(nestedProtoKey).ok, false);

  // Circular reference must return ok: false without throwing
  const cyclic: Record<string, unknown> = { ...base };
  cyclic.self = cyclic;
  const cyclicRes = validateBackupBeforeNormalize(cyclic);
  assert.equal(cyclicRes.ok, false);

  // Legitimate unknown extra properties are preserved
  const withExtra = {
    ...base,
    planners: [{ ...base.planners[0], customMeta: 'keep-me' }, ...base.planners.slice(1)],
  };
  const extraRes = validateAndNormalizeImportedWorkspace(withExtra, uid);
  assert.equal(extraRes.ok, true);
  if (extraRes.ok) {
    assert.equal(
      (extraRes.workspace.planners[0] as unknown as Record<string, unknown>).customMeta,
      'keep-me'
    );
  }
});

test('R-03: enforces strict enum rejection (excluding practiceRecords.status per Option A) and preserves free-form string fields', () => {
  const uid = 'user_r03_enum';
  const base = makeR03ValidWorkspace(uid);

  const enumBadCases: Array<[string, Record<string, unknown>]> = [
    ['profile.preferredLanguage', { ...base, profile: { ...base.profile, preferredLanguage: 'fr' } }],
    ['profile.theme', { ...base, profile: { ...base.profile, theme: 'sepia' } }],
    ['planners.status', { ...base, planners: [{ ...base.planners[0], status: 'deleted' }] }],
    ['planners.schedulingMode', { ...base, planners: [{ ...base.planners[0], schedulingMode: 'turbo' }] }],
    ['examProfiles.category', { ...base, examProfiles: [{ ...base.examProfiles[0], category: 'Quiz' }] }],
    ['examProfiles.priority', { ...base, examProfiles: [{ ...base.examProfiles[0], priority: 'urgent' }] }],
    ['examProfiles.status', { ...base, examProfiles: [{ ...base.examProfiles[0], status: 'archived' }] }],
    ['subjects.priority', { ...base, subjects: [{ ...base.subjects[0], priority: 'urgent' }] }],
    ['chapters.status', { ...base, chapters: [{ ...base.chapters[0], status: 'done' }] }],
    ['chapters.difficulty', { ...base, chapters: [{ ...base.chapters[0], difficulty: 'extreme' }] }],
    ['chapters.priority', { ...base, chapters: [{ ...base.chapters[0], priority: 1 }] }],
    ['lectures.priority', { ...base, lectures: [{ ...base.lectures[0], priority: 'urgent' }] }],
    ['lectures.status', { ...base, lectures: [{ ...base.lectures[0], status: 'paused' }] }],
    ['tasks.taskType', { ...base, tasks: [{ ...base.tasks[0], taskType: 'reading' }] }],
    ['tasks.priority', { ...base, tasks: [{ ...base.tasks[0], priority: 'critical' }] }],
    ['tasks.status', { ...base, tasks: [{ ...base.tasks[0], status: 'cancelled' }] }],
    ['practiceRecords.practiceType', { ...base, practiceRecords: [{ ...base.practiceRecords[0], practiceType: 'quiz' }] }],
    ['practiceRecords.difficulty', { ...base, practiceRecords: [{ ...base.practiceRecords[0], difficulty: 'brutal' }] }],
    ['tests.status', { ...base, tests: [{ ...base.tests[0], status: 'cancelled' }] }],
    ['revisionRecords.status', { ...base, revisionRecords: [{ ...base.revisionRecords[0], status: 'skipped' }] }],
    ['taskHistory.action', { ...base, taskHistory: [{ ...base.taskHistory[0], action: 'deleted' }] }],
    ['taskHistory.fromStatus', { ...base, taskHistory: [{ ...base.taskHistory[0], fromStatus: 'unknown' }] }],
    ['taskHistory.toStatus', { ...base, taskHistory: [{ ...base.taskHistory[0], toStatus: 'unknown' }] }],
    [
      'customExamNotices.category',
      {
        ...base,
        customExamNotices: [
          {
            id: 'notice_1',
            title: 'T',
            examName: 'Custom Exam',
            category: 'Blog Post',
            source: 'Custom Source',
            publicationDate: '2026-12-01',
            lastVerifiedDate: '2026-12-01',
            sourceUrl: '',
            summary: '',
            isOfficial: false,
          },
        ],
      },
    ],
  ];

  for (const [label, payload] of enumBadCases) {
    assert.equal(validateBackupBeforeNormalize(payload).ok, false, `Expected ${label} invalid enum to be rejected`);
  }

  // Option A preserved: invalid practiceRecords.status coerces to 'pending' and passes
  const badPrStatus = {
    ...base,
    practiceRecords: [
      {
        ...base.practiceRecords[0],
        status: 'corrupt_legacy_status',
        attemptedQuestions: 10,
        correctAnswers: 5,
        incorrectAnswers: 5,
        completionDate: '2026-12-01',
      },
    ],
  };
  const prRes = validateAndNormalizeImportedWorkspace(badPrStatus, uid);
  assert.equal(prRes.ok, true);
  if (prRes.ok) {
    assert.equal(prRes.workspace.practiceRecords[0].status, 'pending');
    assert.equal(prRes.workspace.practiceRecords[0].attemptedQuestions, 0);
    assert.equal(prRes.workspace.practiceRecords[0].completionDate, undefined);
  }

  // Free-form string fields accept arbitrary valid strings
  const freeForm = {
    ...base,
    profile: {
      ...base.profile,
      educationLevel: 'Self-Study Postgraduate',
      board: 'International Baccalaureate',
      country: 'Singapore',
      timezone: 'Asia/Singapore',
    },
    subjects: [{ ...base.subjects[0], category: 'Elective STEM' }, ...base.subjects.slice(1)],
    examProfiles: [{ ...base.examProfiles[0], examType: 'Custom Olympiad 2027' }, ...base.examProfiles.slice(1)],
    customExamNotices: [
      {
        id: 'notice_ff',
        title: 'Custom Update',
        examName: 'Regional Math Contest',
        category: 'Official Notice',
        source: 'Teacher Telegram Channel',
        publicationDate: '2026-12-01',
        lastVerifiedDate: '2026-12-01',
        sourceUrl: '',
        summary: 'Summary text',
        isOfficial: true,
      },
    ],
  };
  assert.equal(validateAndNormalizeImportedWorkspace(freeForm, uid).ok, true);
});

test('R-03: validates nested subtopics and auditHistory bounds/elements without throwing on null entries', () => {
  const uid = 'user_r03_nested';
  const base = makeR03ValidWorkspace(uid);

  // chapter.subtopics > 50, non-object, duplicate id, bad completed type
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      chapters: [
        {
          ...base.chapters[0],
          subtopics: Array.from({ length: 51 }, (_, i) => ({
            id: `st_${i}`,
            title: `Topic ${i}`,
            completed: false,
          })),
        },
      ],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      chapters: [{ ...base.chapters[0], subtopics: [null] }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      chapters: [
        {
          ...base.chapters[0],
          subtopics: [
            { id: 'dup', title: 'A', completed: true },
            { id: 'dup', title: 'B', completed: false },
          ],
        },
      ],
    }).ok,
    false
  );

  // tests.auditHistory: [null] rejected cleanly without throwing
  const nullAudit = {
    ...base,
    tests: [{ ...base.tests[0], auditHistory: [null] }],
  };
  const nullAuditRes = validateAndNormalizeImportedWorkspace(nullAudit, uid);
  assert.equal(nullAuditRes.ok, false);

  // tests.auditHistory > 50, duplicate id, non-finite marks, invalid editedAt
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tests: [
        {
          ...base.tests[0],
          auditHistory: Array.from({ length: 51 }, (_, i) => ({
            id: `a_${i}`,
            editedAt: '2026-12-01T10:00:00.000Z',
            summary: 'Edit',
          })),
        },
      ],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tests: [
        {
          ...base.tests[0],
          auditHistory: [
            { id: 'a1', editedAt: '2026-12-01T10:00:00.000Z', summary: 'S', previousMarks: Number.NaN },
          ],
        },
      ],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tests: [
        {
          ...base.tests[0],
          auditHistory: [{ id: 'a1', editedAt: '2026-02-30', summary: 'Bad date' }],
        },
      ],
    }).ok,
    false
  );
  assert.equal(
    validateAndNormalizeImportedWorkspace(
      {
        ...base,
        tests: [
          {
            ...base.tests[0],
            auditHistory: Array.from({ length: 50 }, (_, i) => ({
              id: `ok_${i}`,
              editedAt: '2026-12-01T10:00:00.000Z',
              summary: 'Valid edit',
              previousMarks: 100,
              newMarks: 105,
              previousNotes: 'Note',
            })),
          },
        ],
      },
      uid
    ).ok,
    true
  );
});

test('R-03: validates real calendar dates, supported timestamps, and outbound string-op field types', () => {
  const uid = 'user_r03_dates';
  const base = makeR03ValidWorkspace(uid);

  // Impossible calendar dates and garbage strings rejected
  for (const badDate of ['2026-02-29', '2026-02-30', '2026-13-01', 'not-a-date', '2026-02-30T10:00:00.000Z']) {
    assert.equal(
      validateBackupBeforeNormalize({
        ...base,
        tasks: [{ ...base.tasks[0], date: badDate }],
      }).ok,
      false,
      `Expected bad date "${badDate}" to be rejected`
    );
  }
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      planners: [{ ...base.planners[0], holidays: ['2026-02-30'] }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      profile: { ...base.profile, createdAt: { seconds: Number.NaN } },
    }).ok,
    false
  );

  // Valid leap year date, ISO-8601, epoch ms, Date, Firestore timestamp shapes accepted
  assert.equal(
    validateAndNormalizeImportedWorkspace(
      {
        ...base,
        planners: [
          {
            ...base.planners[0],
            holidays: ['2024-02-29'],
            createdAt: 1700000000000,
            updatedAt: new Date('2026-12-01T12:00:00.000Z'),
          },
          ...base.planners.slice(1),
        ],
        profile: {
          ...base.profile,
          createdAt: { seconds: 1700000000, nanoseconds: 0 },
          updatedAt: { _seconds: 1700000000, _nanoseconds: 500000000 },
        },
      },
      uid
    ).ok,
    true
  );

  // Non-string values on outbound string-op fields rejected
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tasks: [{ ...base.tasks[0], skipReason: 123 }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      profile: {
        ...base.profile,
        notificationPrefs: { ...base.profile.notificationPrefs, dailyReminderTime: 800 },
      },
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      lectures: [{ ...base.lectures[0], teacherName: ['Prof A'] }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tests: [{ ...base.tests[0], analysisNotes: { text: 'obj' } }],
    }).ok,
    false
  );
});

test('R-03: enforces FK relationship matrix, 0.2B.6 task participation, 0.2B.7B legacy foreign-planner tolerance, and taskHistory historical tolerance', () => {
  const uid = 'user_r03_refs';
  const base = makeR03ValidWorkspace(uid);
  const p1 = base.planners[0].id;
  const p2 = base.planners[1].id;
  const p1Sub = base.subjects.find((s) => s.plannerId === p1)!;
  const p2Sub = base.subjects.find((s) => s.plannerId === p2)!;
  const p1Ch = base.chapters.find((c) => c.plannerId === p1)!;
  const p2Ch = base.chapters.find((c) => c.plannerId === p2)!;
  const p1OtherCh = base.chapters.find((c) => c.plannerId === p1 && c.subjectId !== p1Sub.id);
  const p2Ep = base.examProfiles.find((e) => e.plannerId === p2)!;

  // Missing plannerId
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      subjects: [{ ...p1Sub, plannerId: 'missing_planner' }, ...base.subjects.filter((s) => s.id !== p1Sub.id)],
    }).ok,
    false
  );

  // Chapter subject missing or cross-planner
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      chapters: [{ ...p1Ch, subjectId: 'missing_sub' }, ...base.chapters.filter((c) => c.id !== p1Ch.id)],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      chapters: [{ ...p1Ch, subjectId: p2Sub.id }, ...base.chapters.filter((c) => c.id !== p1Ch.id)],
    }).ok,
    false
  );

  // Chapter self-prerequisite & cross-planner prerequisite
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      chapters: [{ ...p1Ch, prerequisiteIds: [p1Ch.id] }, ...base.chapters.filter((c) => c.id !== p1Ch.id)],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      chapters: [{ ...p1Ch, prerequisiteIds: [p2Ch.id] }, ...base.chapters.filter((c) => c.id !== p1Ch.id)],
    }).ok,
    false
  );

  // Subject cross-planner examProfileId
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      subjects: [{ ...p1Sub, examProfileIds: [p2Ep.id] }, ...base.subjects.filter((s) => s.id !== p1Sub.id)],
    }).ok,
    false
  );

  // Task missing / cross-planner optional ref rejected; empty/null allowed
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tasks: [{ ...base.tasks[0], plannerId: p1, subjectId: p2Sub.id }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tasks: [{ ...base.tasks[0], plannerId: p1, subjectId: '', chapterId: null, lectureId: undefined }],
    }).ok,
    true
  );

  // Same-planner task with chapterId from another subject in same planner allowed (0.2B.6 participation)
  if (p1OtherCh) {
    assert.equal(
      validateBackupBeforeNormalize({
        ...base,
        tasks: [{ ...base.tasks[0], plannerId: p1, subjectId: p1Sub.id, chapterId: p1OtherCh.id, lectureId: undefined }],
      }).ok,
      true
    );
  }

  // Test cross-planner examProfileId/subjectIds/chapterIds rejected
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tests: [{ ...base.tests[0], plannerId: p1, examProfileId: p2Ep.id }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tests: [{ ...base.tests[0], plannerId: p1, subjectIds: [p2Sub.id] }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      tests: [{ ...base.tests[0], plannerId: p1, chapterIds: [p2Ch.id] }],
    }).ok,
    false
  );

  // Task 0.2B.7B legacy foreign-planner tolerance for lectures, practiceRecords, revisionRecords
  const legacyCrossPlanner = {
    ...base,
    lectures: [{ ...base.lectures[0], plannerId: p1, subjectId: p2Sub.id, chapterId: p2Ch.id }, ...base.lectures.slice(1)],
    practiceRecords: [{ ...base.practiceRecords[0], plannerId: p1, subjectId: p2Sub.id, chapterId: p2Ch.id }, ...base.practiceRecords.slice(1)],
    revisionRecords: [{ ...base.revisionRecords[0], plannerId: p1, subjectId: p2Sub.id, chapterId: p2Ch.id }, ...base.revisionRecords.slice(1)],
  };
  assert.equal(validateAndNormalizeImportedWorkspace(legacyCrossPlanner, uid).ok, true);

  // Truly missing subjectId/chapterId on legacy-tolerant collections MUST still be rejected
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      lectures: [{ ...base.lectures[0], plannerId: p1, subjectId: 'ghost_sub', chapterId: p2Ch.id }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      practiceRecords: [{ ...base.practiceRecords[0], plannerId: p1, subjectId: p2Sub.id, chapterId: 'ghost_ch' }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      revisionRecords: [{ ...base.revisionRecords[0], plannerId: p1, subjectId: 'ghost_sub', chapterId: p2Ch.id }],
    }).ok,
    false
  );

  // taskHistory allows missing historical plannerId/taskId (must still be non-empty strings)
  assert.equal(
    validateAndNormalizeImportedWorkspace(
      {
        ...base,
        taskHistory: [
          {
            id: 'hist_orphan',
            userId: uid,
            plannerId: 'deleted_planner',
            taskId: 'deleted_task',
            taskTitle: 'Old Task',
            action: 'completed',
            toStatus: 'completed',
            timestamp: '2026-11-01T10:00:00.000Z',
          },
        ],
      },
      uid
    ).ok,
    true
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      taskHistory: [
        {
          id: 'hist_empty_task',
          userId: uid,
          plannerId: p1,
          taskId: '',
          taskTitle: 'Old Task',
          action: 'completed',
          toStatus: 'completed',
          timestamp: '2026-11-01T10:00:00.000Z',
        },
      ],
    }).ok,
    false
  );
});

test('R-03: prunes missing dailyPlans.taskIds deterministically (Owner Decision C) and enforces removedTaskIds <= 1000 after deduplication (Owner Decision E)', () => {
  const uid = 'user_r03_dp';
  const base = makeR03ValidWorkspace(uid);
  const validTaskA = base.tasks[0].id;
  const validTaskB = base.tasks[1].id;

  // Owner Decision C: missing task IDs pruned, valid preserved in order, unrelated fields unchanged, input not mutated
  const dpInput = {
    ...base.dailyPlans[0],
    capacityMinutes: 240,
    isLocked: true,
    taskIds: [
      'ghost_1',
      ...Array.from({ length: 100 }, (_, i) => `missing_${i}`),
      validTaskB,
      validTaskA,
      validTaskB,
    ],
    removedTaskIds: ['deleted_tombstone_1', 'deleted_tombstone_1'],
  };
  const rawImport = { ...base, dailyPlans: [dpInput] };
  const snapshot = JSON.stringify(rawImport);
  const pruneRes = validateAndNormalizeImportedWorkspace(rawImport, uid);
  assert.equal(pruneRes.ok, true);
  if (pruneRes.ok) {
    assert.deepEqual(pruneRes.workspace.dailyPlans[0].taskIds, [validTaskB, validTaskA]);
    assert.equal(pruneRes.workspace.dailyPlans[0].capacityMinutes, 240);
    assert.equal(pruneRes.workspace.dailyPlans[0].isLocked, true);
    assert.deepEqual(pruneRes.workspace.dailyPlans[0].removedTaskIds, ['deleted_tombstone_1']);
  }
  assert.equal(JSON.stringify(rawImport), snapshot);

  // Owner Decision E: 1000 unique accepted
  const thousandUnique = Array.from({ length: 1000 }, (_, i) => `rem_${i}`);
  assert.equal(
    validateAndNormalizeImportedWorkspace(
      { ...base, dailyPlans: [{ ...base.dailyPlans[0], removedTaskIds: thousandUnique }] },
      uid
    ).ok,
    true
  );

  // 1500 raw items with 500 unique -> accepted because limit applies after deduplication
  const fifteenHundredWith500Unique = Array.from({ length: 1500 }, (_, i) => `rem_${i % 500}`);
  const dedupRes = validateAndNormalizeImportedWorkspace(
    { ...base, dailyPlans: [{ ...base.dailyPlans[0], removedTaskIds: fifteenHundredWith500Unique }] },
    uid
  );
  assert.equal(dedupRes.ok, true);
  if (dedupRes.ok) {
    assert.equal(dedupRes.workspace.dailyPlans[0].removedTaskIds?.length, 500);
  }

  // 1001 unique -> rejected
  const thousandAndOne = Array.from({ length: 1001 }, (_, i) => `rem_${i}`);
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      dailyPlans: [{ ...base.dailyPlans[0], removedTaskIds: thousandAndOne }],
    }).ok,
    false
  );

  // Non-string / empty removedTaskIds items -> rejected
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      dailyPlans: [{ ...base.dailyPlans[0], removedTaskIds: ['ok', 42] }],
    }).ok,
    false
  );
  assert.equal(
    validateBackupBeforeNormalize({
      ...base,
      dailyPlans: [{ ...base.dailyPlans[0], removedTaskIds: [''] }],
    }).ok,
    false
  );
});

test('R-03: importBackupForSession enforces full atomicity on rejected backups (no storage writes, no sync markers, no uncaught exceptions)', () => {
  const uid = 'user_r03_atomic';
  const prevState = makeR03ValidWorkspace(uid);
  const prevSnapshot = JSON.stringify(prevState);

  const badPayloads: Array<[string, string]> = [
    ['auditHistory null', JSON.stringify({ ...prevState, tests: [{ ...prevState.tests[0], auditHistory: [null] }] })],
    [
      'post-sanitizeId duplicate',
      JSON.stringify({
        ...prevState,
        subjects: [
          prevState.subjects[0],
          { ...prevState.subjects[0], id: 'dup.id' },
          { ...prevState.subjects[0], id: 'dup_id' },
        ],
      }),
    ],
    ['invalid enum', JSON.stringify({ ...prevState, tasks: [{ ...prevState.tasks[0], status: 'exploded' }] })],
    ['broken reference', JSON.stringify({ ...prevState, tasks: [{ ...prevState.tasks[0], subjectId: 'missing_subject' }] })],
    [
      'removedTaskIds > 1000 unique',
      JSON.stringify({
        ...prevState,
        dailyPlans: [{ ...prevState.dailyPlans[0], removedTaskIds: Array.from({ length: 1001 }, (_, i) => `r_${i}`) }],
      }),
    ],
    ['__proto__ key', JSON.stringify(prevState).replace('{', '{"__proto__":{"evil":true},')],
  ];

  for (const [label, jsonText] of badPayloads) {
    const storage = new RecordingInMemoryStorage();
    const runtime = createWorkspaceSyncRuntime();
    const res = importBackupForSession({
      jsonText,
      activeUid: uid,
      prevState,
      runtime,
      storage,
    });
    assert.equal(res.ok, false, `Expected "${label}" to be rejected`);
    assert.equal(storage.setCalls, 0, `Expected zero storage writes for "${label}"`);
    assert.equal(storage.removeCalls, 0, `Expected zero storage deletes for "${label}"`);
    assert.equal(hasPendingBackupImport(uid, storage), false, `Expected no pending import marker for "${label}"`);
    assert.equal(hasPendingCloudSync(uid, storage), false, `Expected no pending sync marker for "${label}"`);
    assert.equal(JSON.stringify(prevState), prevSnapshot);
  }

  // Nonexistent activePlannerId still auto-repairs on otherwise valid import
  const repairBackup = makeR03ValidWorkspace(uid);
  repairBackup.profile.activePlannerId = 'deleted_nonexistent_planner';
  const repairStorage = new RecordingInMemoryStorage();
  const repairRuntime = createWorkspaceSyncRuntime();
  const repairRes = importBackupForSession({
    jsonText: JSON.stringify(repairBackup),
    activeUid: uid,
    prevState,
    runtime: repairRuntime,
    storage: repairStorage,
  });
  assert.equal(repairRes.ok, true);
  if (repairRes.ok) {
    assert.equal(repairRes.workspace.profile.activePlannerId, repairRes.workspace.planners[0].id);
  }
});

test('R-03 (F-R03A-01): rejects arbitrary non-ISO date strings and invalid ISO timestamp components while preserving valid date/timestamp contracts', () => {
  const uid = 'user_r03_p2_dates';
  const base = makeR03ValidWorkspace(uid);

  const rejectedStrings = [
    '1',
    '2026',
    '2026-1-5',
    'foo 2026',
    'May 99',
    '2026-12-01T24:00:00Z',
    '2026-12-01T10:60:00Z',
    '2026-12-01T10:00:60Z',
    '2026-12-01T10:00:00+24:00',
    '2026-12-01T10:00:00-05:60',
    '2026-04-31T00:00:00Z',
    '2026-02-29T12:00:00Z',
    '2026-12-01 10:00:00',
  ];

  for (const bad of rejectedStrings) {
    assert.equal(
      validateBackupBeforeNormalize({
        ...base,
        tasks: [{ ...base.tasks[0], date: bad }, ...base.tasks.slice(1)],
      }).ok,
      false,
      `Expected tasks[0].date="${bad}" to be rejected`
    );
    assert.equal(
      validateBackupBeforeNormalize({
        ...base,
        profile: { ...base.profile, createdAt: bad },
      }).ok,
      false,
      `Expected profile.createdAt="${bad}" to be rejected`
    );
  }

  const acceptedStrings = [
    '2026-12-01',
    '2024-02-29',
    '2024-02-29T23:59:59.999Z',
    '2026-12-01T10:30:00Z',
    '2026-12-01T10:30:00+05:30',
    '2026-12-01T10:30:00-08:00',
    '2026-12-01T10:30',
    '2026-12-01T10:30:00',
  ];

  for (const good of acceptedStrings) {
    assert.equal(
      validateAndNormalizeImportedWorkspace(
        {
          ...base,
          tasks: [{ ...base.tasks[0], date: good }, ...base.tasks.slice(1)],
        },
        uid
      ).ok,
      true,
      `Expected tasks[0].date="${good}" to be accepted`
    );
  }

  // Preserve numeric epoch, Date, and Firestore timestamp objects
  assert.equal(
    validateAndNormalizeImportedWorkspace(
      {
        ...base,
        profile: {
          ...base.profile,
          createdAt: 1700000000000,
          updatedAt: new Date('2026-12-01T12:00:00.000Z'),
        },
        planners: [
          {
            ...base.planners[0],
            createdAt: { seconds: 1700000000, nanoseconds: 0 },
            updatedAt: { _seconds: 1700000000, _nanoseconds: 250000000 },
            lastGeneratedAt: { toDate: () => new Date('2026-12-01T12:00:00.000Z') },
          },
          ...base.planners.slice(1),
        ],
      },
      uid
    ).ok,
    true
  );
});

test('R-03 (F-R03A-02): matches and retains canonical sanitized dailyPlans.taskIds without mutating raw input', () => {
  const uid = 'user_r03_p2_dp';
  const base = makeR03ValidWorkspace(uid);
  const canonicalTask = base.tasks[1];
  const rawDotTask = { ...base.tasks[0], id: 't.1' };

  const rawImport = {
    ...base,
    tasks: [rawDotTask, ...base.tasks.slice(1)],
    dailyPlans: [
      {
        ...base.dailyPlans[0],
        capacityMinutes: 270,
        isLocked: true,
        removedTaskIds: ['deleted_tombstone'],
        // 1) 't.1' -> canonical 't_1' retained
        // 2) 't_1' alongside 't.1' -> deduplicates deterministically to single 't_1'
        // 3) canonicalTask.id -> retained in order
        // 4) 'missing_task_id' -> pruned
        taskIds: ['missing_task_id', 't.1', canonicalTask.id, 't_1'],
      },
      ...base.dailyPlans.slice(1),
    ],
  };
  const snapshot = JSON.stringify(rawImport);

  const res = validateAndNormalizeImportedWorkspace(rawImport, uid);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.workspace.tasks[0].id, 't_1');
    assert.deepEqual(res.workspace.dailyPlans[0].taskIds, ['t_1', canonicalTask.id]);
    assert.equal(res.workspace.dailyPlans[0].capacityMinutes, 270);
    assert.equal(res.workspace.dailyPlans[0].isLocked, true);
    assert.deepEqual(res.workspace.dailyPlans[0].removedTaskIds, ['deleted_tombstone']);
  }
  assert.equal(JSON.stringify(rawImport), snapshot);

  // Two distinct tasks sanitizing to the same ID ('t.1' and 't_1') remain rejected
  const collidingTasks = {
    ...base,
    tasks: [
      { ...base.tasks[0], id: 't.1' },
      { ...base.tasks[1], id: 't_1' },
      ...base.tasks.slice(2),
    ],
  };
  assert.equal(validateBackupBeforeNormalize(collidingTasks).ok, false);
});


test('R-03 (F-R03A-01): rejects arbitrary non-ISO date strings and invalid ISO timestamp components while preserving valid date/timestamp contracts', () => {
  const uid = 'user_r03_p2_dates';
  const base = makeR03ValidWorkspace(uid);

  const rejectedStrings = [
    '1',
    '2026',
    '2026-1-5',
    'foo 2026',
    'May 99',
    '2026-12-01T24:00:00Z',
    '2026-12-01T10:60:00Z',
    '2026-12-01T10:00:60Z',
    '2026-12-01T10:00:00+24:00',
    '2026-12-01T10:00:00-05:60',
    '2026-04-31T00:00:00Z',
    '2026-02-29T12:00:00Z',
    '2026-12-01 10:00:00',
  ];

  for (const bad of rejectedStrings) {
    assert.equal(
      validateBackupBeforeNormalize({
        ...base,
        tasks: [{ ...base.tasks[0], date: bad }, ...base.tasks.slice(1)],
      }).ok,
      false,
      `Expected tasks[0].date="${bad}" to be rejected`
    );
    assert.equal(
      validateBackupBeforeNormalize({
        ...base,
        profile: { ...base.profile, createdAt: bad },
      }).ok,
      false,
      `Expected profile.createdAt="${bad}" to be rejected`
    );
  }

  const acceptedStrings = [
    '2026-12-01',
    '2024-02-29',
    '2024-02-29T23:59:59.999Z',
    '2026-12-01T10:30:00Z',
    '2026-12-01T10:30:00+05:30',
    '2026-12-01T10:30:00-08:00',
    '2026-12-01T10:30',
    '2026-12-01T10:30:00',
  ];

  for (const good of acceptedStrings) {
    assert.equal(
      validateAndNormalizeImportedWorkspace(
        {
          ...base,
          tasks: [{ ...base.tasks[0], date: good }, ...base.tasks.slice(1)],
        },
        uid
      ).ok,
      true,
      `Expected tasks[0].date="${good}" to be accepted`
    );
  }

  // Preserve numeric epoch, Date, and Firestore timestamp objects
  assert.equal(
    validateAndNormalizeImportedWorkspace(
      {
        ...base,
        profile: {
          ...base.profile,
          createdAt: 1700000000000,
          updatedAt: new Date('2026-12-01T12:00:00.000Z'),
        },
        planners: [
          {
            ...base.planners[0],
            createdAt: { seconds: 1700000000, nanoseconds: 0 },
            updatedAt: { _seconds: 1700000000, _nanoseconds: 250000000 },
            lastGeneratedAt: { toDate: () => new Date('2026-12-01T12:00:00.000Z') },
          },
          ...base.planners.slice(1),
        ],
      },
      uid
    ).ok,
    true
  );
});

test('R-03 (F-R03A-02): matches and retains canonical sanitized dailyPlans.taskIds without mutating raw input', () => {
  const uid = 'user_r03_p2_dp';
  const base = makeR03ValidWorkspace(uid);
  const canonicalTask = base.tasks[1];
  const rawDotTask = { ...base.tasks[0], id: 't.1' };

  const rawImport = {
    ...base,
    tasks: [rawDotTask, ...base.tasks.slice(1)],
    dailyPlans: [
      {
        ...base.dailyPlans[0],
        capacityMinutes: 270,
        isLocked: true,
        removedTaskIds: ['deleted_tombstone'],
        // 1) 't.1' -> canonical 't_1' retained
        // 2) 't_1' alongside 't.1' -> deduplicates deterministically to single 't_1'
        // 3) canonicalTask.id -> retained in order
        // 4) 'missing_task_id' -> pruned
        taskIds: ['missing_task_id', 't.1', canonicalTask.id, 't_1'],
      },
      ...base.dailyPlans.slice(1),
    ],
  };
  const snapshot = JSON.stringify(rawImport);

  const res = validateAndNormalizeImportedWorkspace(rawImport, uid);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.workspace.tasks[0].id, 't_1');
    assert.deepEqual(res.workspace.dailyPlans[0].taskIds, ['t_1', canonicalTask.id]);
    assert.equal(res.workspace.dailyPlans[0].capacityMinutes, 270);
    assert.equal(res.workspace.dailyPlans[0].isLocked, true);
    assert.deepEqual(res.workspace.dailyPlans[0].removedTaskIds, ['deleted_tombstone']);
  }
  assert.equal(JSON.stringify(rawImport), snapshot);

  // Two distinct tasks sanitizing to the same ID ('t.1' and 't_1') remain rejected
  const collidingTasks = {
    ...base,
    tasks: [
      { ...base.tasks[0], id: 't.1' },
      { ...base.tasks[1], id: 't_1' },
      ...base.tasks.slice(2),
    ],
  };
  assert.equal(validateBackupBeforeNormalize(collidingTasks).ok, false);
});




