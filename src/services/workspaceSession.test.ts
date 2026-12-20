import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialSeedState } from '../data/seedData';
import {
  addPracticeRecordToWorkspace,
  sanitizeFiniteIntRange,
  updatePracticeRecordInWorkspace,
  type PracticeRecordMutationResult,
} from '../engine/numericValidation';
import { generateStudyPlan } from '../engine/scheduler';
import type { Chapter, DailyPlan, ExamProfile, Lecture, LectureStatus, PracticeRecord, RevisionRecord, StudyTask, StudyWorkspaceState, Subject, TaskHistoryEntry, TaskStatus, TestRecord } from '../types/study';
import {
  addTaskIdsToDailyPlan,
  DailyPlanRemovedLimitError,
  deleteKey,
  loadCloudWorkspaceCore,
  MAX_LOCAL_TASK_HISTORY,
  removeTaskIdsFromDailyPlan,
  sanitizeId,
  SUBCOLLECTIONS,
  syncWorkspaceToCloudCore,
  type SubcollectionName,
  type SyncSentinels,
  type SyncTransport,
  type SyncWriteOp,
} from './firebaseSyncCore';
import {
  addChapterToWorkspace,
  addExamProfileToWorkspace,
  addLectureToWorkspace,
  addRevisionRecordToWorkspace,
  addSubjectToWorkspace,
  addTaskToWorkspace,
  addTestRecordToWorkspace,
  allocateUniqueHistoryId,
  applyBacklogRecoveryToWorkspace,
  applyDeleteChapterToWorkspace,
  applyDeleteExamProfileToWorkspace,
  applyDeleteLectureToWorkspace,
  applyDeleteSubjectToWorkspace,
  applyDeleteTaskToWorkspace,
  applyGeneratedScheduleToWorkspace,
  bulkImportLecturesToWorkspace,
  clampText,
  clearPendingBackupImport,
  cmpCodeUnitAsc,
  createWorkspaceStateController,
  createWorkspaceSyncRuntime,
  deleteAccountWithRuntime,
  deriveLectureStatusFromLinkedTasks,
  evaluateAuthenticatedStateSyncAction,
  executeGuardedAccountDeletion,
  executeGuardedForceSync,
  executeGuardedHydration,
  executeGuardedSignOut,
  generateChapterRevisionsInWorkspace,
  GUEST_STORAGE_KEY,
  GUEST_UID,
  hasPendingBackupImport,
  hasPendingCloudSync,
  hydrateWorkspaceSession,
  importBackupForSession,
  importSyllabusTemplateToWorkspace,
  isOnlyMergedDailyPlansDiff,
  LEGACY_STORAGE_KEY,
  loadGuestWorkspace,
  loadUserWorkspaceCache,
  markPendingCloudSync,
  normalizeLectureProgress,
  PENDING_CLEAR_HISTORY_PREFIX,
  PENDING_DAILY_PLAN_READDS_PREFIX,
  PENDING_DELETES_PREFIX,
  PENDING_IMPORT_PREFIX,
  PENDING_PLANNER_HISTORY_DELETES_PREFIX,
  PENDING_SYNC_PREFIX,
  persistGuestWorkspace,
  persistUserWorkspaceCache,
  queueIntentionalPlannerHistoryDeletion,
  queueIntentionalTaskHistoryDeletions,
  queuePendingDeletions,
  reconcileAppliedDailyPlansInWorkspace,
  reconcileCalendarFilterState,
  reconcileLecturesForIds,
  reconcilePendingDeletionsFromState,
  reconcilePlannerDraftStateOnPlannerChange,
  resolveAuthStateChangeSession,
  resolvePostSyncUiStatus,
  selectTaskToReopen,
  selectTaskToStart,
  signOutWorkspaceSession,
  syncWorkspaceWithRuntime,
  transitionTaskStatusInWorkspace,
  updateChapterInWorkspace,
  updateExamProfileInWorkspace,
  updateLectureInWorkspace,
  updateSubjectInWorkspace,
  updateTaskInWorkspace,
  updateTestRecordInWorkspace,
  USER_STORAGE_PREFIX,
  validateScheduleDraftAcceptance,
  type CalendarFilterState,
  type OwnedRecoveryPreview,
  type OwnedScheduleDraft,
  type PlannerDraftControlState,
  type StorageLike,
} from './workspaceSession';

// ============================================================================
// In-Memory Storage & Rules-Faithful Firestore Simulator
// ============================================================================

class InMemoryStorage implements StorageLike {
  public store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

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
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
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

class RulesEnforcingSim {
  public docs = new Map<string, Record<string, unknown>>();
  public clockMs = Date.UTC(2026, 10, 30, 5, 0, 0);
  public online = true;
  public currentAuth: { uid: string; emailVerified: boolean } | null = null;
  public onBeforeCommit?: (ops: SyncWriteOp[]) => Promise<void>;
  public failDeleteDirectError: Error | null = null;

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
      throw new Error('PERMISSION_DENIED: Unauthenticated.');
    }
    if (this.currentAuth.uid !== pathUserId) {
      throw new Error(`PERMISSION_DENIED: Cross-user access (${this.currentAuth.uid} vs ${pathUserId}).`);
    }
    if (!this.currentAuth.emailVerified) {
      throw new Error('PERMISSION_DENIED: Email must be verified.');
    }
  }

  private resolveSentinels(
    data: Record<string, unknown>,
    requestTime: FakeTimestamp,
    base?: Record<string, unknown>
  ): Record<string, unknown> {
    const target: Record<string, unknown> = base ? clonePlain(base) : {};
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) throw new Error(`Invalid undefined field "${k}"`);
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

  private validateImmutableAndTimestamps(
    col: SubcollectionName | 'users',
    pathUserId: string,
    docId: string,
    incoming: Record<string, unknown>,
    existing: Record<string, unknown> | undefined,
    requestTime: FakeTimestamp
  ) {
    if (incoming.userId !== pathUserId || incoming.userId !== this.currentAuth?.uid) {
      throw new Error(`PERMISSION_DENIED: userId mismatch on ${col}/${docId}`);
    }
    if (col !== 'users' && incoming.id !== docId) {
      throw new Error(`PERMISSION_DENIED: id mismatch on ${col}/${docId}`);
    }
    if (col === 'taskHistory' || col === 'customExamNotices') {
      if (existing) {
        throw new Error(`PERMISSION_DENIED: ${col}/${docId} is immutable.`);
      }
      if (!sameTimestamp(incoming.createdAt, requestTime)) {
        throw new Error(`PERMISSION_DENIED: ${col}/${docId} createdAt != request.time.`);
      }
      return;
    }
    if (!existing) {
      if (!sameTimestamp(incoming.createdAt, requestTime) || !sameTimestamp(incoming.updatedAt, requestTime)) {
        throw new Error(`PERMISSION_DENIED: ${col}/${docId} create timestamps != request.time.`);
      }
    } else {
      if (!sameTimestamp(incoming.createdAt, existing.createdAt)) {
        throw new Error(`PERMISSION_DENIED: ${col}/${docId} createdAt immutable.`);
      }
      if (!sameTimestamp(incoming.updatedAt, requestTime)) {
        throw new Error(`PERMISSION_DENIED: ${col}/${docId} updatedAt != request.time.`);
      }
    }
  }

  createTransport(): SyncTransport {
    return {
      isOnline: () => this.online,
      getProfileExists: async (uid: string) => {
        this.assertOnline();
        this.assertVerifiedOwner(uid);
        return this.docs.has(`users/${uid}`);
      },
      getProfileData: async (uid: string) => {
        this.assertOnline();
        this.assertVerifiedOwner(uid);
        const doc = this.docs.get(`users/${uid}`);
        return doc ? clonePlain(doc) : null;
      },
      getDocData: async (path: string) => {
        this.assertOnline();
        const parts = path.split('/');
        this.assertVerifiedOwner(parts[1]);
        const doc = this.docs.get(path);
        return doc ? clonePlain(doc) : null;
      },
      listSubcollectionDocs: async (uid: string, col: SubcollectionName) => {
        this.assertOnline();
        this.assertVerifiedOwner(uid);
        const prefix = `users/${uid}/${col}/`;
        const out: Array<{ id: string; data: Record<string, unknown> }> = [];
        for (const [path, data] of this.docs.entries()) {
          if (path.startsWith(prefix)) {
            out.push({ id: path.slice(prefix.length), data: clonePlain(data) });
          }
        }
        return out;
      },
      commitOps: async (ops: SyncWriteOp[]) => {
        if (this.onBeforeCommit) {
          await this.onBeforeCommit(ops);
        }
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
            staged.set(op.path, null);
          } else if (op.kind === 'update') {
            if (!existing) {
              throw new Error(`NOT_FOUND: ${op.path}`);
            }
            const nextDoc = this.resolveSentinels(op.data, requestTime, existing);
            this.validateImmutableAndTimestamps(op.col, pathUserId, docId, nextDoc, existing, requestTime);
            staged.set(op.path, nextDoc);
          } else {
            const nextDoc = this.resolveSentinels(op.data, requestTime);
            this.validateImmutableAndTimestamps(op.col, pathUserId, docId, nextDoc, existing, requestTime);
            staged.set(op.path, nextDoc);
          }
        }

        for (const [path, val] of staged.entries()) {
          if (val === null) this.docs.delete(path);
          else this.docs.set(path, val);
        }
      },
      deleteDocDirect: async (path: string) => {
        this.assertOnline();
        if (this.failDeleteDirectError) {
          throw this.failDeleteDirectError;
        }
        const parts = path.split('/');
        this.assertVerifiedOwner(parts[1]);
        this.docs.delete(path);
      },
    };
  }
}

function makeCustomTask(uid: string, id: string, title: string, plannerId: string, date: string): StudyTask {
  return {
    id,
    userId: uid,
    plannerId,
    date,
    originalDate: date,
    taskType: 'custom',
    title,
    estimatedMinutes: 45,
    actualMinutes: 0,
    priority: 'high',
    sequence: 10,
    status: 'pending',
    isFixed: false,
    isManual: true,
    createdAt: date,
    updatedAt: date,
  };
}

// ============================================================================
// Task A — Account Isolation Regression Tests
// ============================================================================

test('Task A: Account switching & sign-out strictly isolate User A, User B, and Guest workspaces', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();

  const uidA = 'user_A';
  const uidB = 'user_B';

  // 0. Guest creates legitimate guest data before any sign-in
  const initialGuest = loadGuestWorkspace(storage);
  const guestTask = makeCustomTask(
    GUEST_UID,
    'task_guest_only',
    'Guest Organic Chemistry Revision',
    initialGuest.planners[0].id,
    initialGuest.tasks[0].date
  );
  const guestWithEdit: StudyWorkspaceState = {
    ...initialGuest,
    tasks: [...initialGuest.tasks, guestTask],
  };
  persistGuestWorkspace(guestWithEdit, storage);

  // 1. User A signs in (first-time) from guest -> adopts guest data into A's cloud, creates secret task A
  sim.currentAuth = { uid: uidA, emailVerified: true };
  const resA1 = await hydrateWorkspaceSession({
    uid: uidA,
    displayName: 'Alice Student',
    isOnline: true,
    currentState: guestWithEdit,
    transport,
    runtime,
    sentinels: SIM_SENTINELS,
    storage,
  });
  assert.equal(resA1.status, 'synced');
  assert.ok(resA1.workspace);
  assert.equal(resA1.workspace.profile.userId, uidA);

  const secretTaskA = makeCustomTask(
    uidA,
    'task_secret_A',
    'Alice Secret Mock Analysis',
    resA1.workspace.planners[0].id,
    resA1.workspace.tasks[0].date
  );
  const stateAWithSecret: StudyWorkspaceState = {
    ...resA1.workspace,
    tasks: [...resA1.workspace.tasks, secretTaskA],
  };
  await syncWorkspaceWithRuntime(uidA, stateAWithSecret, transport, runtime, SIM_SENTINELS, storage);
  assert.ok(sim.docs.has(`users/${uidA}/tasks/task_secret_A`));

  // 2. User A signs out -> guest workspace restored WITHOUT Alice's secret task
  const postSignOutGuest = signOutWorkspaceSession(uidA, runtime, storage);
  sim.currentAuth = null;
  assert.equal(postSignOutGuest.profile.userId, GUEST_UID);
  assert.equal(postSignOutGuest.tasks.some((t) => t.id === 'task_secret_A'), false);
  assert.equal(postSignOutGuest.tasks.some((t) => t.id === 'task_guest_only'), true);

  // 3. User B signs in with an empty cloud account -> B MUST NOT receive A's data
  sim.currentAuth = { uid: uidB, emailVerified: true };
  const resB = await hydrateWorkspaceSession({
    uid: uidB,
    displayName: 'Bob Student',
    isOnline: true,
    currentState: postSignOutGuest,
    transport,
    runtime,
    sentinels: SIM_SENTINELS,
    storage,
  });
  assert.equal(resB.status, 'synced');
  assert.ok(resB.workspace);
  assert.equal(resB.workspace.profile.userId, uidB);
  assert.equal(resB.workspace.tasks.some((t) => t.id === 'task_secret_A'), false);
  assert.equal(sim.docs.has(`users/${uidB}/tasks/task_secret_A`), false);

  // 3b. Even if A->B account switch occurred directly while currentState still held A's state,
  //     hydrateWorkspaceSession MUST block migration of A's authenticated state into B!
  const uidC = 'user_C';
  sim.currentAuth = { uid: uidC, emailVerified: true };
  const resC = await hydrateWorkspaceSession({
    uid: uidC,
    displayName: 'Charlie Student',
    isOnline: true,
    currentState: stateAWithSecret, // adversarial stale authenticated state from User A!
    transport,
    runtime,
    sentinels: SIM_SENTINELS,
    storage,
  });
  assert.equal(resC.status, 'synced');
  assert.equal(resC.workspace?.tasks.some((t) => t.id === 'task_secret_A'), false);
  assert.equal(sim.docs.has(`users/${uidC}/tasks/task_secret_A`), false);

  // 4. User A signs back in -> A receives A's own cloud data (including task_secret_A)
  sim.currentAuth = { uid: uidA, emailVerified: true };
  const resA2 = await hydrateWorkspaceSession({
    uid: uidA,
    displayName: 'Alice Student',
    isOnline: true,
    currentState: loadGuestWorkspace(storage),
    transport,
    runtime,
    sentinels: SIM_SENTINELS,
    storage,
  });
  assert.equal(resA2.status, 'synced');
  assert.equal(resA2.workspace?.profile.userId, uidA);
  assert.equal(resA2.workspace?.tasks.some((t) => t.id === 'task_secret_A'), true);

  // 5. Guest mode continues working independently after signing out
  const guestAgain = signOutWorkspaceSession(uidA, runtime, storage);
  sim.currentAuth = null;
  const newGuestTask = makeCustomTask(
    GUEST_UID,
    'task_guest_after_signout',
    'Guest Offline Practice',
    guestAgain.planners[0].id,
    guestAgain.tasks[0].date
  );
  persistGuestWorkspace({ ...guestAgain, tasks: [...guestAgain.tasks, newGuestTask] }, storage);
  const reloadedGuest = loadGuestWorkspace(storage);
  assert.equal(reloadedGuest.tasks.some((t) => t.id === 'task_guest_after_signout'), true);
  assert.equal(reloadedGuest.tasks.some((t) => t.id === 'task_secret_A'), false);
});

test('Task A: Legacy shared storage key with authenticated UID migrates only to that UID cache, never to guest or User B', () => {
  const storage = new InMemoryStorage();
  const uidA = 'legacy_user_A';
  const legacyState = createInitialSeedState(uidA);
  legacyState.tasks.push(
    makeCustomTask(uidA, 'legacy_secret_task', 'Legacy Private Task', legacyState.planners[0].id, legacyState.tasks[0].date)
  );
  storage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(legacyState));

  // Guest boot must NOT expose legacy authenticated user's data
  const guest = loadGuestWorkspace(storage);
  assert.equal(guest.profile.userId, GUEST_UID);
  assert.equal(guest.tasks.some((t) => t.id === 'legacy_secret_task'), false);
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), null);
  assert.equal(storage.getItem(GUEST_STORAGE_KEY), null);

  // User A's private cache received it; User B's cache is null
  const cacheA = loadUserWorkspaceCache(uidA, storage);
  assert.ok(cacheA);
  assert.equal(cacheA.tasks.some((t) => t.id === 'legacy_secret_task'), true);
  assert.equal(loadUserWorkspaceCache('user_B', storage), null);
});

// ============================================================================
// Task B — Task History Retention Regression Tests
// ============================================================================

test('Task B: Local 200-item taskHistory cap preserves all >200 remote Firestore history records without spurious deletion', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'user_hist';
  sim.currentAuth = { uid, emailVerified: true };

  // Start with a baseline workspace whose taskHistory is empty so counts are exact
  let state: StudyWorkspaceState = {
    ...createInitialSeedState(uid),
    taskHistory: [],
  };

  await syncWorkspaceWithRuntime(uid, state, transport, runtime, SIM_SENTINELS, storage);

  const appendHistoryLikeContext = (prev: StudyWorkspaceState, index: number): StudyWorkspaceState => {
    const ts = new Date(Date.UTC(2026, 10, 1, 0, 0, index)).toISOString();
    const entry: TaskHistoryEntry = {
      id: `hist_seq_${String(index).padStart(4, '0')}`,
      userId: uid,
      plannerId: prev.planners[0].id,
      taskId: prev.tasks[0].id,
      taskTitle: `History Event #${index}`,
      action: 'completed',
      fromStatus: 'pending',
      toStatus: 'completed',
      timestamp: ts,
    };
    const next: StudyWorkspaceState = {
      ...prev,
      taskHistory: [entry, ...prev.taskHistory.slice(0, MAX_LOCAL_TASK_HISTORY - 1)],
    };
    reconcilePendingDeletionsFromState(uid, prev, next, runtime.tracker, storage);
    return next;
  };

  // Add entries 1..199 and sync
  for (let i = 1; i <= 199; i++) {
    state = appendHistoryLikeContext(state, i);
  }
  assert.equal(state.taskHistory.length, 199);
  await syncWorkspaceWithRuntime(uid, state, transport, runtime, SIM_SENTINELS, storage);

  // Add entry 200, then 201..205 (trimming entries 1..5 locally!)
  for (let i = 200; i <= 205; i++) {
    state = appendHistoryLikeContext(state, i);
  }
  assert.equal(state.taskHistory.length, MAX_LOCAL_TASK_HISTORY);
  assert.equal(state.taskHistory.some((h) => h.id === 'hist_seq_0001'), false);
  assert.equal(storage.getItem(`${PENDING_DELETES_PREFIX}${uid}`), null);

  // Sync after local pruning -> must NOT delete remote entries 1..5
  const pruneSyncRes = await syncWorkspaceWithRuntime(uid, state, transport, runtime, SIM_SENTINELS, storage);
  assert.equal(pruneSyncRes.deletedCount, 0);

  const remoteHistoryKeys = Array.from(sim.docs.keys()).filter((k) =>
    k.startsWith(`users/${uid}/taskHistory/`)
  );
  assert.equal(remoteHistoryKeys.length, 205);
  assert.ok(sim.docs.has(`users/${uid}/taskHistory/hist_seq_0001`));
  assert.ok(sim.docs.has(`users/${uid}/taskHistory/hist_seq_0205`));

  // Reload from cloud in a fresh session -> all 205 entries returned newest-first
  const reloadRuntime = createWorkspaceSyncRuntime();
  const reloadRes = await hydrateWorkspaceSession({
    uid,
    isOnline: true,
    currentState: createInitialSeedState(GUEST_UID),
    transport,
    runtime: reloadRuntime,
    sentinels: SIM_SENTINELS,
    storage: new InMemoryStorage(),
  });
  assert.equal(reloadRes.workspace?.taskHistory.length, 205);
  assert.equal(reloadRes.workspace?.taskHistory[0].id, 'hist_seq_0205');
  assert.equal(reloadRes.workspace?.taskHistory[204].id, 'hist_seq_0001');

  // Subsequent sync with trimmed 200-entry local state is idempotent (0 taskHistory writes, 0 deletes)
  const resIdempotent = await syncWorkspaceWithRuntime(uid, state, transport, runtime, SIM_SENTINELS, storage);
  assert.equal(resIdempotent.deletedCount, 0);

  // Intentional clearing (e.g. resetProgressKeepStructure) MUST delete ALL remote taskHistory
  // including entries beyond the 200-item local cap!
  queueIntentionalTaskHistoryDeletions(
    uid,
    state.taskHistory.map((h) => h.id),
    runtime.tracker,
    storage
  );
  const clearedState: StudyWorkspaceState = { ...state, taskHistory: [] };
  reconcilePendingDeletionsFromState(uid, state, clearedState, runtime.tracker, storage);
  const clearSyncRes = await syncWorkspaceWithRuntime(
    uid,
    clearedState,
    transport,
    runtime,
    SIM_SENTINELS,
    storage
  );
  assert.equal(clearSyncRes.deletedCount, 205);
  const remainingRemoteHistory = Array.from(sim.docs.keys()).filter((k) =>
    k.startsWith(`users/${uid}/taskHistory/`)
  );
  assert.equal(remainingRemoteHistory.length, 0);

  // Intentional planner deletion also removes that planner's taskHistory via explicit queuePendingDeletions
  const extraHist: TaskHistoryEntry = {
    id: 'hist_plan_2_only',
    userId: uid,
    plannerId: 'plan_2',
    taskId: 't_p2',
    taskTitle: 'Plan 2 Task',
    action: 'created',
    toStatus: 'pending',
    timestamp: '2026-11-30T10:00:00.000Z',
  };
  const withHist: StudyWorkspaceState = { ...clearedState, taskHistory: [extraHist] };
  await syncWorkspaceWithRuntime(uid, withHist, transport, runtime, SIM_SENTINELS, storage);
  assert.ok(sim.docs.has(`users/${uid}/taskHistory/hist_plan_2_only`));

  queuePendingDeletions(uid, [{ col: 'taskHistory', id: 'hist_plan_2_only' }], runtime.tracker, storage);
  await syncWorkspaceWithRuntime(uid, clearedState, transport, runtime, SIM_SENTINELS, storage);
  assert.equal(sim.docs.has(`users/${uid}/taskHistory/hist_plan_2_only`), false);
});

// ============================================================================
// Task C — Backup Import Safety Regression Tests
// ============================================================================

test('Task C: Backup import validates structure, normalizes ownership, and survives offline reload without cloud overwrite', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'user_import';
  sim.currentAuth = { uid, emailVerified: true };

  // 1. Pre-existing cloud workspace has cloud_only_task
  const existingCloudState = createInitialSeedState(uid);
  existingCloudState.tasks.push(
    makeCustomTask(
      uid,
      'cloud_only_task',
      'Pre-existing Cloud Task',
      existingCloudState.planners[0].id,
      existingCloudState.tasks[0].date
    )
  );
  await syncWorkspaceWithRuntime(uid, existingCloudState, transport, runtime, SIM_SENTINELS, storage);

  // 2. Reject invalid backup payloads without corrupting state
  const badJson = importBackupForSession({
    jsonText: '{ not valid json',
    activeUid: uid,
    prevState: existingCloudState,
    runtime,
    storage,
  });
  assert.equal(badJson.ok, false);

  const badStructure = importBackupForSession({
    jsonText: JSON.stringify({ profile: {}, planners: [] }),
    activeUid: uid,
    prevState: existingCloudState,
    runtime,
    storage,
  });
  assert.equal(badStructure.ok, false);

  // 3. Import a backup belonging to a foreign/guest userId while OFFLINE
  sim.online = false;
  const foreignBackup = createInitialSeedState('foreign_user_999');
  foreignBackup.tasks.push(
    makeCustomTask(
      'foreign_user_999',
      'imported_backup_task',
      'Imported Master Revision Plan',
      foreignBackup.planners[0].id,
      foreignBackup.tasks[0].date
    )
  );
  foreignBackup.profile.activePlannerId = 'deleted_nonexistent_planner';

  const importRes = importBackupForSession({
    jsonText: JSON.stringify(foreignBackup),
    activeUid: uid,
    prevState: existingCloudState,
    runtime,
    storage,
  });
  assert.equal(importRes.ok, true);
  if (!importRes.ok) return;

  // Verify ownership normalized across profile and all subcollections & activePlannerId repaired
  assert.equal(importRes.workspace.profile.userId, uid);
  assert.equal(importRes.workspace.tasks.every((t) => t.userId === uid), true);
  assert.equal(importRes.workspace.planners.every((p) => p.userId === uid), true);
  assert.equal(importRes.workspace.profile.activePlannerId, importRes.workspace.planners[0].id);
  assert.equal(hasPendingBackupImport(uid, storage), true);
  assert.equal(hasPendingCloudSync(uid, storage), true);

  // Pre-existing cloud state is still untouched because we are offline
  assert.ok(sim.docs.has(`users/${uid}/tasks/cloud_only_task`));
  assert.equal(sim.docs.has(`users/${uid}/tasks/imported_backup_task`), false);

  // Attempt sync while offline -> fails, preserves pending import marker & cloud data
  await assert.rejects(
    () => syncWorkspaceWithRuntime(uid, importRes.workspace, transport, runtime, SIM_SENTINELS, storage),
    /offline/i
  );
  assert.equal(hasPendingBackupImport(uid, storage), true);

  // 4. Reload app while STILL OFFLINE (fresh runtime, only persistent storage survives)
  const offlineReloadRuntime = createWorkspaceSyncRuntime();
  const offlineHydrate = await hydrateWorkspaceSession({
    uid,
    isOnline: false,
    currentState: createInitialSeedState(GUEST_UID),
    transport,
    runtime: offlineReloadRuntime,
    sentinels: SIM_SENTINELS,
    storage,
  });
  assert.equal(offlineHydrate.status, 'offline_error');
  assert.equal(offlineHydrate.workspace?.tasks.some((t) => t.id === 'imported_backup_task'), true);
  assert.equal(hasPendingBackupImport(uid, storage), true);

  // 5. Reconnect and hydrate -> MUST push imported backup to cloud instead of overwriting with old cloud data!
  sim.online = true;
  const reconnectHydrate = await hydrateWorkspaceSession({
    uid,
    isOnline: true,
    currentState: offlineHydrate.workspace!,
    transport,
    runtime: offlineReloadRuntime,
    sentinels: SIM_SENTINELS,
    storage,
  });
  assert.equal(reconnectHydrate.status, 'synced');
  assert.equal(reconnectHydrate.workspace?.tasks.some((t) => t.id === 'imported_backup_task'), true);
  assert.equal(hasPendingBackupImport(uid, storage), false);
  assert.equal(hasPendingCloudSync(uid, storage), false);

  // Verify cloud now reflects imported backup and removed cloud_only_task
  assert.ok(sim.docs.has(`users/${uid}/tasks/imported_backup_task`));
  assert.equal(sim.docs.has(`users/${uid}/tasks/cloud_only_task`), false);

  // Subsequent fresh reload confirms persistence on Firestore
  const finalReload = await hydrateWorkspaceSession({
    uid,
    isOnline: true,
    currentState: createInitialSeedState(GUEST_UID),
    transport,
    runtime: createWorkspaceSyncRuntime(),
    sentinels: SIM_SENTINELS,
    storage: new InMemoryStorage(),
  });
  assert.equal(finalReload.workspace?.tasks.some((t) => t.id === 'imported_backup_task'), true);
  clearPendingBackupImport(uid, storage);
});

// ============================================================================
// Task D — Account Deletion Race Regression Tests
// ============================================================================

test('Task D: Account deletion serializes behind in-flight sync, blocks new syncs, preserves guest, and handles failures safely', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'user_delete_race';
  sim.currentAuth = { uid, emailVerified: true };

  // Seed separate guest data that must survive user account deletion
  const guestBase = createInitialSeedState(GUEST_UID);
  guestBase.tasks.push(
    makeCustomTask(GUEST_UID, 'guest_keep_task', 'Keep Guest Data', guestBase.planners[0].id, guestBase.tasks[0].date)
  );
  persistGuestWorkspace(guestBase, storage);

  const userState = createInitialSeedState(uid);
  await syncWorkspaceWithRuntime(uid, userState, transport, runtime, SIM_SENTINELS, storage);
  storage.setItem(`${PENDING_IMPORT_PREFIX}${uid}`, '1');
  storage.setItem(`${PENDING_SYNC_PREFIX}${uid}`, '1');
  storage.setItem(`${PENDING_DELETES_PREFIX}${uid}`, JSON.stringify(['tasks/nonexistent']));

  // Pause an in-flight sync right before commitOps executes
  let releaseInFlightCommit!: () => void;
  let commitEntered!: () => void;
  const commitGate = new Promise<void>((resolve) => {
    releaseInFlightCommit = resolve;
  });
  const enteredPromise = new Promise<void>((resolve) => {
    commitEntered = resolve;
  });

  sim.onBeforeCommit = async () => {
    commitEntered();
    await commitGate;
  };

  const editedWhileDeleting = {
    ...userState,
    tasks: [
      ...userState.tasks,
      makeCustomTask(uid, 'task_inflight_race', 'In-flight Race Task', userState.planners[0].id, userState.tasks[0].date),
    ],
  };

  // Start in-flight sync
  const inFlightPromise = syncWorkspaceWithRuntime(
    uid,
    editedWhileDeleting,
    transport,
    runtime,
    SIM_SENTINELS,
    storage
  );
  await enteredPromise;

  // Trigger account deletion while in-flight sync is paused
  const deletePromise = deleteAccountWithRuntime(uid, transport, runtime, storage);
  assert.equal(runtime.deletingUids.has(uid), true);

  // Any new sync attempted during deletion must be skipped immediately
  const blockedSync = await syncWorkspaceWithRuntime(
    uid,
    editedWhileDeleting,
    transport,
    runtime,
    SIM_SENTINELS,
    storage
  );
  assert.equal(blockedSync.skipped, true);

  // Release the in-flight sync commit and await both
  sim.onBeforeCommit = undefined;
  releaseInFlightCommit();
  await inFlightPromise;
  await deletePromise;

  assert.equal(runtime.deletingUids.has(uid), false);

  // All remote docs (including task_inflight_race written by the in-flight sync) MUST be deleted
  const userRemoteDocs = Array.from(sim.docs.keys()).filter((k) => k.startsWith(`users/${uid}`));
  assert.equal(userRemoteDocs.length, 0);

  // UID-specific markers and cache must be cleared
  assert.equal(storage.getItem(`${USER_STORAGE_PREFIX}${uid}`), null);
  assert.equal(storage.getItem(`${PENDING_DELETES_PREFIX}${uid}`), null);
  assert.equal(storage.getItem(`${PENDING_SYNC_PREFIX}${uid}`), null);
  assert.equal(storage.getItem(`${PENDING_IMPORT_PREFIX}${uid}`), null);

  // Separate guest workspace must remain untouched
  const guestAfterDelete = loadGuestWorkspace(storage);
  assert.equal(guestAfterDelete.tasks.some((t) => t.id === 'guest_keep_task'), true);

  // Failure scenario: if deletion fails, error MUST propagate and local UID data/markers MUST NOT be cleared
  const uidFail = 'user_delete_fail';
  sim.currentAuth = { uid: uidFail, emailVerified: true };
  const failState = createInitialSeedState(uidFail);
  await syncWorkspaceWithRuntime(uidFail, failState, transport, runtime, SIM_SENTINELS, storage);
  storage.setItem(`${PENDING_SYNC_PREFIX}${uidFail}`, '1');

  sim.failDeleteDirectError = new Error('PERMISSION_DENIED: Simulated deletion failure.');
  await assert.rejects(
    () => deleteAccountWithRuntime(uidFail, transport, runtime, storage),
    /Simulated deletion failure/
  );
  assert.equal(runtime.deletingUids.has(uidFail), false);
  assert.ok(loadUserWorkspaceCache(uidFail, storage));
  assert.equal(storage.getItem(`${PENDING_SYNC_PREFIX}${uidFail}`), '1');
});

// ============================================================================
// Task E — Concurrent Deterministic DailyPlan Conflict Resolution Tests
// ============================================================================

test('Task E: Concurrent deterministic DailyPlan creation/update merges taskIds without PERMISSION_DENIED or duplicates', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const uid = 'user_multi_device';
  sim.currentAuth = { uid, emailVerified: true };

  // Device A bootstraps BEFORE today's DailyPlan exists remotely
  const stateDeviceA = createInitialSeedState(uid);
  const dpId = stateDeviceA.dailyPlans[0].id; // deterministic: dp_${plannerId}_${todayStr}
  const stateWithoutDp: StudyWorkspaceState = {
    ...stateDeviceA,
    dailyPlans: [],
  };
  const trackerA = createWorkspaceSyncRuntime().tracker;
  await syncWorkspaceToCloudCore(uid, stateWithoutDp, transport, trackerA, SIM_SENTINELS);
  assert.equal(sim.docs.has(`users/${uid}/dailyPlans/${dpId}`), false);

  // Device B independently creates the same deterministic dpId remotely with Device B's taskIds
  const trackerB = createWorkspaceSyncRuntime().tracker;
  const stateDeviceB: StudyWorkspaceState = {
    ...stateDeviceA,
    dailyPlans: [
      {
        ...stateDeviceA.dailyPlans[0],
        taskIds: ['task_shared_1', 'task_devB_only'],
        updatedAt: '2026-11-30T10:00:00.000Z',
      },
    ],
  };
  await syncWorkspaceToCloudCore(uid, stateDeviceB, transport, trackerB, SIM_SENTINELS);
  const createdTsAfterB = sim.docs.get(`users/${uid}/dailyPlans/${dpId}`)!.createdAt;

  // Device A now syncs its own local DailyPlan with the SAME deterministic ID!
  // Without conflict resolution, Device A doesn't have dpId in knownPathsByUid and would emit set(),
  // triggering PERMISSION_DENIED on createdAt and clobbering task_devB_only.
  const stateAWithNewDp: StudyWorkspaceState = {
    ...stateDeviceA,
    dailyPlans: [
      {
        ...stateDeviceA.dailyPlans[0],
        capacityMinutes: 360,
        taskIds: ['task_shared_1', 'task_devA_only'],
        updatedAt: '2026-11-30T09:00:00.000Z',
      },
    ],
  };

  await syncWorkspaceToCloudCore(uid, stateAWithNewDp, transport, trackerA, SIM_SENTINELS);

  const remoteDailyPlans = Array.from(sim.docs.keys()).filter((k) =>
    k.startsWith(`users/${uid}/dailyPlans/`)
  );
  assert.equal(remoteDailyPlans.length, 1, 'Must never duplicate deterministic DailyPlan doc');

  const mergedDoc = sim.docs.get(`users/${uid}/dailyPlans/${dpId}`)!;
  assert.ok(sameTimestamp(mergedDoc.createdAt, createdTsAfterB), 'Original createdAt must stay preserved');
  assert.equal(mergedDoc.capacityMinutes, 360);
  assert.deepEqual(mergedDoc.taskIds, ['task_shared_1', 'task_devA_only', 'task_devB_only']);

  // Now simulate concurrent UPDATE where Device B adds task_devB_later and Device A deleted task_devB_only
  sim.advanceClock(5000);
  const stateBUpdated: StudyWorkspaceState = {
    ...stateDeviceB,
    dailyPlans: [
      {
        ...stateDeviceB.dailyPlans[0],
        taskIds: ['task_shared_1', 'task_devB_only', 'task_devB_later'],
      },
    ],
  };
  await syncWorkspaceToCloudCore(uid, stateBUpdated, transport, trackerB, SIM_SENTINELS);

  // Device A queues deletion of task_devB_only and edits capacityMinutes locally
  let pendingA = trackerA.pendingDeletesByUid.get(uid);
  if (!pendingA) {
    pendingA = new Set();
    trackerA.pendingDeletesByUid.set(uid, pendingA);
  }
  pendingA.add(deleteKey('tasks', 'task_devB_only'));

  const stateAUpdated: StudyWorkspaceState = {
    ...stateAWithNewDp,
    dailyPlans: [
      {
        ...stateAWithNewDp.dailyPlans[0],
        capacityMinutes: 420,
        taskIds: ['task_shared_1', 'task_devA_only'],
        updatedAt: '2026-11-30T04:00:00.000Z', // earlier than server's requestTime
      },
    ],
  };

  await syncWorkspaceToCloudCore(uid, stateAUpdated, transport, trackerA, SIM_SENTINELS);

  const postUpdateDoc = sim.docs.get(`users/${uid}/dailyPlans/${dpId}`)!;
  const taskIds = postUpdateDoc.taskIds as string[];
  assert.equal(postUpdateDoc.capacityMinutes, 420);
  assert.equal(taskIds.includes('task_devB_only'), false, 'Deleted task must stay excluded');
  assert.equal(taskIds.includes('task_devA_only'), true);
  assert.equal(taskIds.includes('task_devB_later'), true);
  assert.equal(new Set(taskIds).size, taskIds.length, 'No duplicate taskIds');

  // Verify SUBCOLLECTIONS stays complete
  assert.ok(SUBCOLLECTIONS.includes('dailyPlans'));
});

// ============================================================================
// Task 0.2A.3 Regression Tests (Findings A, B, C, D)
// ============================================================================

test('0.2A.3-A: DailyPlan concurrent updates merge cleanly in Asia/Kolkata 00:00-05:29, UTC, and UTC- without YYYY-MM-DD timestamp skew', async () => {
  const sim = new RulesEnforcingSim();
  // Set server UTC clock to 2026-11-30T20:00:00Z -> Asia/Kolkata (UTC+05:30) is 2026-12-01 01:30 AM!
  sim.clockMs = Date.UTC(2026, 10, 30, 20, 0, 0);
  const transport = sim.createTransport();
  const uid = 'user_ist_tz';
  sim.currentAuth = { uid, emailVerified: true };

  const base = createInitialSeedState(uid);
  const dpId = base.dailyPlans[0].id;

  const trackerA = createWorkspaceSyncRuntime().tracker;
  const trackerB = createWorkspaceSyncRuntime().tracker;

  // Both Device A and Device B bootstrap and know dpId already (wasKnown === true)
  await syncWorkspaceToCloudCore(uid, base, transport, trackerA, SIM_SENTINELS);
  await loadCloudWorkspaceCore(uid, transport, trackerB);
  const createdTs = sim.docs.get(`users/${uid}/dailyPlans/${dpId}`)!.createdAt;

  // Device B (in IST at 01:30 AM, local date '2026-12-01') adds task_devB_ist and syncs
  const stateB: StudyWorkspaceState = {
    ...base,
    dailyPlans: [
      {
        ...base.dailyPlans[0],
        taskIds: [...base.dailyPlans[0].taskIds, 'task_devB_ist'],
        updatedAt: '2026-12-01',
      },
    ],
  };
  await syncWorkspaceToCloudCore(uid, stateB, transport, trackerB, SIM_SENTINELS);

  // Device A (also in IST 00:00-05:29 with date-only updatedAt '2026-12-01', whose UTC midnight
  // is AFTER server's 2026-11-30T20:00:01Z!) simultaneously adds task_devA_ist and syncs
  const stateA: StudyWorkspaceState = {
    ...base,
    dailyPlans: [
      {
        ...base.dailyPlans[0],
        taskIds: [...base.dailyPlans[0].taskIds, 'task_devA_ist'],
        updatedAt: '2026-12-01',
      },
    ],
  };
  const syncResA = await syncWorkspaceToCloudCore(uid, stateA, transport, trackerA, SIM_SENTINELS);
  assert.equal(syncResA.dailyPlansMerged, true);

  const remoteDoc = sim.docs.get(`users/${uid}/dailyPlans/${dpId}`)!;
  assert.ok(sameTimestamp(remoteDoc.createdAt, createdTs), 'createdAt remains immutable');
  const remoteTaskIds = remoteDoc.taskIds as string[];
  assert.ok(remoteTaskIds.includes('task_devA_ist'));
  assert.ok(remoteTaskIds.includes('task_devB_ist'));
  assert.equal(new Set(remoteTaskIds).size, remoteTaskIds.length, 'no duplicates');

  // Verify UTC and UTC-5 (New York at 22:00 local, UTC is next day 03:00Z) simultaneous updates
  const stateBUtcMinus: StudyWorkspaceState = {
    ...stateB,
    dailyPlans: [
      {
        ...stateB.dailyPlans[0],
        taskIds: [...remoteTaskIds, 'task_utc_minus_B'],
        updatedAt: '2026-11-30',
      },
    ],
  };
  await syncWorkspaceToCloudCore(uid, stateBUtcMinus, transport, trackerB, SIM_SENTINELS);

  const stateAUtc: StudyWorkspaceState = {
    ...stateA,
    dailyPlans: [
      {
        ...stateA.dailyPlans[0],
        taskIds: [...stateA.dailyPlans[0].taskIds, 'task_utc_A'],
        updatedAt: '2026-12-01T03:00:00.000Z',
      },
    ],
  };
  const syncResUtc = await syncWorkspaceToCloudCore(uid, stateAUtc, transport, trackerA, SIM_SENTINELS);
  assert.equal(syncResUtc.dailyPlansMerged, true);
  const postUtcIds = sim.docs.get(`users/${uid}/dailyPlans/${dpId}`)!.taskIds as string[];
  assert.ok(postUtcIds.includes('task_devA_ist'));
  assert.ok(postUtcIds.includes('task_devB_ist'));
  assert.ok(postUtcIds.includes('task_utc_minus_B'));
  assert.ok(postUtcIds.includes('task_utc_A'));
});

test('0.2A.3-B: Merged DailyPlans propagate to cache and hydrate result without overwriting newer local edits', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtimeA = createWorkspaceSyncRuntime();
  const runtimeB = createWorkspaceSyncRuntime();
  const storageA = new InMemoryStorage();
  const storageB = new InMemoryStorage();
  const uid = 'user_merge_prop';
  sim.currentAuth = { uid, emailVerified: true };

  const base = createInitialSeedState(uid);
  const dpId = base.dailyPlans[0].id;
  await syncWorkspaceWithRuntime(uid, base, transport, runtimeA, SIM_SENTINELS, storageA);
  await hydrateWorkspaceSession({
    uid,
    isOnline: true,
    currentState: createInitialSeedState(GUEST_UID),
    transport,
    runtime: runtimeB,
    sentinels: SIM_SENTINELS,
    storage: storageB,
  });

  // Device B adds a task to DailyPlan and syncs
  const stateB: StudyWorkspaceState = {
    ...base,
    dailyPlans: [
      {
        ...base.dailyPlans[0],
        taskIds: [...base.dailyPlans[0].taskIds, 'task_remote_B'],
      },
    ],
  };
  await syncWorkspaceWithRuntime(uid, stateB, transport, runtimeB, SIM_SENTINELS, storageB);

  // Case 1: Device A edits DailyPlan and syncs while snapshot is still current -> cache updates with merged taskIds
  const stateA: StudyWorkspaceState = {
    ...base,
    dailyPlans: [
      {
        ...base.dailyPlans[0],
        taskIds: [...base.dailyPlans[0].taskIds, 'task_local_A'],
      },
    ],
  };
  const resA = await syncWorkspaceWithRuntime(
    uid,
    stateA,
    transport,
    runtimeA,
    SIM_SENTINELS,
    storageA,
    undefined,
    () => true
  );
  assert.equal(resA.dailyPlansMerged, true);
  assert.ok(resA.effectiveState?.dailyPlans[0].taskIds.includes('task_remote_B'));
  assert.ok(resA.effectiveState?.dailyPlans[0].taskIds.includes('task_local_A'));

  const cachedA = loadUserWorkspaceCache(uid, storageA);
  assert.ok(cachedA?.dailyPlans.find((d) => d.id === dpId)?.taskIds.includes('task_remote_B'));

  // Case 2: Newer local edit occurs while sync snapshot S1 is in-flight (isSnapshotCurrent = () => false)
  const stateNewerLocal: StudyWorkspaceState = {
    ...stateA,
    profile: { ...stateA.profile, displayName: 'Newer Local Edit Name' },
  };
  persistUserWorkspaceCache(uid, stateNewerLocal, storageA);
  markPendingCloudSync(uid, storageA);

  const staleRes = await syncWorkspaceWithRuntime(
    uid,
    stateA,
    transport,
    runtimeA,
    SIM_SENTINELS,
    storageA,
    undefined,
    () => false
  );
  assert.equal(staleRes.writtenCount > 0, true);
  // Newer local cache & pending flag must NOT be overwritten/cleared by stale snapshot completion
  assert.equal(loadUserWorkspaceCache(uid, storageA)?.profile.displayName, 'Newer Local Edit Name');
  assert.equal(hasPendingCloudSync(uid, storageA), true);
});

test('0.2A.3-C: External sign-out & cross-tab switch reset visible workspace to guest while preserving prior UID cache', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uidA = 'user_ext_A';

  // Seed separate guest workspace
  const guestBase = createInitialSeedState(GUEST_UID);
  guestBase.tasks.push(
    makeCustomTask(GUEST_UID, 'guest_tab_task', 'Guest Tab Task', guestBase.planners[0].id, guestBase.tasks[0].date)
  );
  persistGuestWorkspace(guestBase, storage);

  // User A signs in and caches private data + pending sync marker
  sim.currentAuth = { uid: uidA, emailVerified: true };
  const stateA = createInitialSeedState(uidA);
  stateA.tasks.push(
    makeCustomTask(uidA, 'secret_tab_A', 'Secret Tab A Task', stateA.planners[0].id, stateA.tasks[0].date)
  );
  await syncWorkspaceWithRuntime(uidA, stateA, transport, runtime, SIM_SENTINELS, storage);
  markPendingCloudSync(uidA, storage);

  // Simulate cross-tab external sign-out (onAuthStateChanged fires null without signOutUser button)
  const extSignOut = resolveAuthStateChangeSession({
    prevUid: uidA,
    nextUid: null,
    currentStateUserId: stateA.profile.userId,
    isDeletingAccount: false,
    runtime,
    storage,
  });
  assert.equal(extSignOut.shouldResetToGuest, true);
  assert.equal(extSignOut.workspace?.profile.userId, GUEST_UID);
  assert.equal(extSignOut.workspace?.tasks.some((t) => t.id === 'secret_tab_A'), false);
  assert.equal(extSignOut.workspace?.tasks.some((t) => t.id === 'guest_tab_task'), true);

  // Previous user's UID-scoped cache and pending sync marker MUST be preserved!
  assert.equal(loadUserWorkspaceCache(uidA, storage)?.tasks.some((t) => t.id === 'secret_tab_A'), true);
  assert.equal(hasPendingCloudSync(uidA, storage), true);

  // Simulate direct cross-account switch (user_ext_A -> user_ext_B)
  const crossSwitch = resolveAuthStateChangeSession({
    prevUid: uidA,
    nextUid: 'user_ext_B',
    currentStateUserId: stateA.profile.userId,
    isDeletingAccount: false,
    runtime,
    storage,
  });
  assert.equal(crossSwitch.shouldResetToGuest, true);
  assert.equal(crossSwitch.workspace?.tasks.some((t) => t.id === 'secret_tab_A'), false);

  // Initial guest boot (never signed in) does not trigger unnecessary reset
  const initialGuest = resolveAuthStateChangeSession({
    prevUid: null,
    nextUid: null,
    currentStateUserId: GUEST_UID,
    isDeletingAccount: false,
    runtime,
    storage,
  });
  assert.equal(initialGuest.shouldResetToGuest, false);
});

test('0.2A.3-D: Intentional deletePlanner & resetAllToDemo delete >200 remote taskHistory entries while backup import preserves remote history', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'user_hist_purge';
  sim.currentAuth = { uid, emailVerified: true };

  const base = createInitialSeedState(uid);
  const p1 = base.planners[0].id; // planner_jee_2027
  const p2 = base.planners[1].id; // planner_cbse_12

  // Create 230 history records for p1 and 10 for p2 (total 240 on cloud, > 200 cap)
  const allP1History: TaskHistoryEntry[] = [];
  for (let i = 1; i <= 230; i++) {
    allP1History.push({
      id: `hist_p1_${String(i).padStart(3, '0')}`,
      userId: uid,
      plannerId: p1,
      taskId: base.tasks[0].id,
      taskTitle: `P1 History #${i}`,
      action: 'completed',
      toStatus: 'completed',
      timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString(),
    });
  }
  const allP2History: TaskHistoryEntry[] = [];
  for (let i = 1; i <= 10; i++) {
    allP2History.push({
      id: `hist_p2_${String(i).padStart(2, '0')}`,
      userId: uid,
      plannerId: p2,
      taskId: base.tasks[0].id,
      taskTitle: `P2 History #${i}`,
      action: 'completed',
      toStatus: 'completed',
      timestamp: new Date(Date.UTC(2026, 10, 2, 0, 0, i)).toISOString(),
    });
  }

  // Upload all 240 to Firestore
  const seededFull: StudyWorkspaceState = {
    ...base,
    taskHistory: [...allP1History, ...allP2History],
  };
  await syncWorkspaceWithRuntime(uid, seededFull, transport, runtime, SIM_SENTINELS, storage);
  assert.equal(
    Array.from(sim.docs.keys()).filter((k) => k.startsWith(`users/${uid}/taskHistory/`)).length,
    240
  );

  // Local state has ONLY the newest 200 entries (190 from p1 + 10 from p2 -> 40 p1 entries exist ONLY remotely)
  const newest200 = [...allP2History, ...allP1History.slice(-190)].reverse();
  const localTrimmed: StudyWorkspaceState = {
    ...base,
    taskHistory: newest200,
  };

  // Delete planner p1 while OFFLINE, then reload before reconnecting
  sim.online = false;
  const localP1Ids = localTrimmed.taskHistory.filter((h) => h.plannerId === p1).map((h) => h.id);
  queueIntentionalPlannerHistoryDeletion(uid, p1, localP1Ids, runtime.tracker, storage);
  assert.ok(storage.getItem(`${PENDING_PLANNER_HISTORY_DELETES_PREFIX}${uid}`));

  const afterDeleteP1: StudyWorkspaceState = {
    ...localTrimmed,
    planners: localTrimmed.planners.filter((p) => p.id !== p1),
    examProfiles: localTrimmed.examProfiles.filter((e) => e.plannerId !== p1),
    subjects: localTrimmed.subjects.filter((s) => s.plannerId !== p1),
    chapters: localTrimmed.chapters.filter((c) => c.plannerId !== p1),
    lectures: localTrimmed.lectures.filter((l) => l.plannerId !== p1),
    tasks: localTrimmed.tasks.filter((t) => t.plannerId !== p1),
    dailyPlans: localTrimmed.dailyPlans.filter((d) => d.plannerId !== p1),
    practiceRecords: localTrimmed.practiceRecords.filter((r) => r.plannerId !== p1),
    tests: localTrimmed.tests.filter((t) => t.plannerId !== p1),
    revisionRecords: localTrimmed.revisionRecords.filter((r) => r.plannerId !== p1),
    taskHistory: localTrimmed.taskHistory.filter((h) => h.plannerId !== p1),
    profile: { ...localTrimmed.profile, activePlannerId: p2 },
  };
  reconcilePendingDeletionsFromState(uid, localTrimmed, afterDeleteP1, runtime.tracker, storage);
  persistUserWorkspaceCache(uid, afterDeleteP1, storage);
  markPendingCloudSync(uid, storage);

  // Simulate app reload + reconnect in a fresh runtime (only storage persists!)
  sim.online = true;
  const freshRuntime = createWorkspaceSyncRuntime();
  await hydrateWorkspaceSession({
    uid,
    isOnline: true,
    currentState: createInitialSeedState(GUEST_UID),
    transport,
    runtime: freshRuntime,
    sentinels: SIM_SENTINELS,
    storage,
  });

  // ALL 230 p1 taskHistory docs (including the 40 beyond local 200 cap) MUST be deleted,
  // while ALL 10 p2 taskHistory docs remain intact!
  const remainingAfterPlannerDelete = Array.from(sim.docs.keys()).filter((k) =>
    k.startsWith(`users/${uid}/taskHistory/`)
  );
  assert.equal(remainingAfterPlannerDelete.length, 10);
  assert.equal(remainingAfterPlannerDelete.every((k) => k.includes('hist_p2_')), true);
  assert.equal(storage.getItem(`${PENDING_PLANNER_HISTORY_DELETES_PREFIX}${uid}`), null);

  // Next, test backup import preserving existing remote taskHistory by default:
  const backupWithoutP2History = createInitialSeedState(uid);
  backupWithoutP2History.taskHistory = [];
  const imp = importBackupForSession({
    jsonText: JSON.stringify(backupWithoutP2History),
    activeUid: uid,
    prevState: afterDeleteP1,
    runtime: freshRuntime,
    storage,
  });
  assert.equal(imp.ok, true);
  if (!imp.ok) return;
  await syncWorkspaceWithRuntime(uid, imp.workspace, transport, freshRuntime, SIM_SENTINELS, storage);
  // Existing remote p2 history must STILL exist after backup import
  assert.ok(sim.docs.has(`users/${uid}/taskHistory/hist_p2_01`));
  assert.ok(sim.docs.has(`users/${uid}/taskHistory/hist_p2_10`));

  // Finally, test resetAllToDemo intentionally clearing ALL previous custom taskHistory (even after offline reload!)
  const demoFresh = createInitialSeedState(uid);
  const resetRuntimeOffline = createWorkspaceSyncRuntime();
  // Note: resetRuntimeOffline has empty knownPathsByUid (simulating post-offline-reload resetAllToDemo)
  queueIntentionalTaskHistoryDeletions(
    uid,
    imp.workspace.taskHistory.map((h) => h.id),
    resetRuntimeOffline.tracker,
    storage
  );
  assert.equal(storage.getItem(`${PENDING_CLEAR_HISTORY_PREFIX}${uid}`), '1');

  await syncWorkspaceWithRuntime(
    uid,
    demoFresh,
    transport,
    resetRuntimeOffline,
    SIM_SENTINELS,
    storage
  );
  // Custom hist_p2_* docs are all deleted; only demo seed taskHistory remains!
  const postResetKeys = Array.from(sim.docs.keys()).filter((k) =>
    k.startsWith(`users/${uid}/taskHistory/`)
  );
  assert.equal(postResetKeys.some((k) => k.includes('hist_p2_')), false);
  assert.equal(postResetKeys.length, demoFresh.taskHistory.length);
  assert.equal(storage.getItem(`${PENDING_CLEAR_HISTORY_PREFIX}${uid}`), null);
});

// ============================================================================
// Task 0.2A.5 Regression Tests (P1/P2/P3 Fixes)
// ============================================================================

test('0.2A.5-A: deleteTask, deleteSubject, deleteChapter, and applyGeneratedSchedule prune affected DailyPlans and prevent resurrection', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtimeA = createWorkspaceSyncRuntime();
  const runtimeB = createWorkspaceSyncRuntime();
  const storageA = new InMemoryStorage();
  const storageB = new InMemoryStorage();
  const uid = 'user_del_prop';
  sim.currentAuth = { uid, emailVerified: true };

  const base = createInitialSeedState(uid);
  const pId = base.planners[0].id;
  const subKeep = base.subjects[0].id;
  const subDel = base.subjects[1]?.id || 'sub_del_2';
  const chKeep = base.chapters[0].id;
  const chDel = base.chapters[1]?.id || 'ch_del_2';

  const t1 = makeCustomTask(uid, 'task_keep_1', 'Keep Task', pId, '2026-12-01');
  t1.subjectId = subKeep;
  t1.chapterId = chKeep;
  const tDelTask = makeCustomTask(uid, 'task_del_direct', 'Direct Delete Task', pId, '2026-12-01');
  tDelTask.subjectId = subKeep;
  tDelTask.chapterId = chKeep;
  const tDelCh = makeCustomTask(uid, 'task_del_chapter', 'Chapter Delete Task', pId, '2026-12-01');
  tDelCh.subjectId = subKeep;
  tDelCh.chapterId = chDel;
  const tDelSub = makeCustomTask(uid, 'task_del_subject', 'Subject Delete Task', pId, '2026-12-02');
  tDelSub.subjectId = subDel;
  tDelSub.chapterId = 'ch_other_sub';

  const dp1: DailyPlan = {
    id: 'dp_multi_1',
    userId: uid,
    plannerId: pId,
    date: '2026-12-01',
    capacityMinutes: 300,
    taskIds: ['task_keep_1', 'task_del_direct', 'task_del_chapter'],
    isLocked: false,
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };
  const dp2: DailyPlan = {
    id: 'dp_multi_2',
    userId: uid,
    plannerId: pId,
    date: '2026-12-02',
    capacityMinutes: 300,
    taskIds: ['task_del_direct', 'task_del_chapter', 'task_del_subject', 'task_keep_1'],
    isLocked: false,
    createdAt: '2026-12-02',
    updatedAt: '2026-12-02',
  };

  const initial: StudyWorkspaceState = {
    ...base,
    tasks: [t1, tDelTask, tDelCh, tDelSub],
    dailyPlans: [dp1, dp2],
  };

  await syncWorkspaceWithRuntime(uid, initial, transport, runtimeA, SIM_SENTINELS, storageA);
  // Stale offline Device B hydrates BEFORE deletions occur
  const devBHydrate = await hydrateWorkspaceSession({
    uid,
    isOnline: true,
    currentState: createInitialSeedState(GUEST_UID),
    transport,
    runtime: runtimeB,
    sentinels: SIM_SENTINELS,
    storage: storageB,
  });
  assert.ok(devBHydrate.workspace);

  // Device A executes deleteTask, deleteChapter, deleteSubject across multiple DailyPlans
  let stateA = applyDeleteTaskToWorkspace(initial, 'task_del_direct');
  assert.equal(stateA.tasks.some((t) => t.id === 'task_del_direct'), false);
  assert.deepEqual(stateA.dailyPlans[0].taskIds, ['task_keep_1', 'task_del_chapter']);
  assert.deepEqual(stateA.dailyPlans[1].taskIds, ['task_del_chapter', 'task_del_subject', 'task_keep_1']);
  assert.ok(stateA.dailyPlans[0].removedTaskIds?.includes('task_del_direct'));
  assert.ok(stateA.dailyPlans[1].removedTaskIds?.includes('task_del_direct'));

  stateA = applyDeleteChapterToWorkspace(stateA, chDel, '2026-12-01');
  assert.equal(stateA.tasks.some((t) => t.id === 'task_del_chapter'), false);
  assert.deepEqual(stateA.dailyPlans[0].taskIds, ['task_keep_1']);
  assert.deepEqual(stateA.dailyPlans[1].taskIds, ['task_del_subject', 'task_keep_1']);

  stateA = applyDeleteSubjectToWorkspace(stateA, subDel);
  assert.equal(stateA.tasks.some((t) => t.id === 'task_del_subject'), false);
  assert.deepEqual(stateA.dailyPlans[1].taskIds, ['task_keep_1']);
  assert.ok(stateA.dailyPlans[1].removedTaskIds?.includes('task_del_subject'));

  reconcilePendingDeletionsFromState(uid, initial, stateA, runtimeA.tracker, storageA);
  persistUserWorkspaceCache(uid, stateA, storageA);
  await syncWorkspaceWithRuntime(uid, stateA, transport, runtimeA, SIM_SENTINELS, storageA);

  // Stale offline Device B syncs later with its stale DailyPlans (including deleted task IDs
  // and a new concurrent task) AFTER Device A's pendingDeletes was already cleared!
  // None of the deleted task IDs may resurrect!
  const staleDeviceBState: StudyWorkspaceState = {
    ...stateA,
    tasks: [
      ...stateA.tasks,
      makeCustomTask(uid, 'task_devB_concurrent', 'Concurrent B Task', pId, '2026-12-01'),
    ],
    dailyPlans: [
      { ...dp1, taskIds: [...dp1.taskIds, 'task_devB_concurrent'] },
      dp2,
    ],
  };
  const staleResB = await syncWorkspaceWithRuntime(
    uid,
    staleDeviceBState,
    transport,
    runtimeB,
    SIM_SENTINELS,
    storageB
  );
  const remoteDp1 = sim.docs.get(`users/${uid}/dailyPlans/dp_multi_1`)!;
  const remoteDp2 = sim.docs.get(`users/${uid}/dailyPlans/dp_multi_2`)!;
  assert.deepEqual(remoteDp1.taskIds, ['task_keep_1', 'task_devB_concurrent']);
  assert.deepEqual(remoteDp2.taskIds, ['task_keep_1']);
  assert.equal(staleResB.effectiveState?.dailyPlans[0].taskIds.includes('task_del_direct'), false);
  assert.equal(staleResB.effectiveState?.dailyPlans[0].taskIds.includes('task_del_chapter'), false);
  assert.equal(staleResB.effectiveState?.dailyPlans[1].taskIds.includes('task_del_subject'), false);

  // applyGeneratedScheduleToWorkspace prunes replaced tasks for that planner only
  const tNewGen = makeCustomTask(uid, 'task_regen_1', 'Regenerated Task', pId, '2026-12-01');
  const afterGen = applyGeneratedScheduleToWorkspace(stateA, pId, [tNewGen], '2026-12-01');
  assert.deepEqual(afterGen.dailyPlans[0].taskIds, []);
  assert.ok(afterGen.dailyPlans[0].removedTaskIds?.includes('task_keep_1'));
});

test('0.2A.5-B: Explicit DailyPlan removedTaskIds handles retained StudyTask, both sync orders, offline re-addition, and >100 markers', async () => {
  // Test both concurrent sync orders (Remover first vs Offline Adder first)
  for (const order of ['remover_first', 'adder_first'] as const) {
    const sim = new RulesEnforcingSim();
    const transport = sim.createTransport();
    const runtimeA = createWorkspaceSyncRuntime();
    const runtimeB = createWorkspaceSyncRuntime();
    const storageA = new InMemoryStorage();
    const storageB = new InMemoryStorage();
    const uid = `user_dp_order_${order}`;
    sim.currentAuth = { uid, emailVerified: true };

    const base = createInitialSeedState(uid);
    const pId = base.planners[0].id;
    const t1 = makeCustomTask(uid, 't1', 'Task 1', pId, '2026-12-01');
    const t2 = makeCustomTask(uid, 't2', 'Task 2 (kept in tasks, removed from plan)', pId, '2026-12-01');
    const t3 = makeCustomTask(uid, 't3', 'Task 3 (added offline on B)', pId, '2026-12-01');
    const dpBase: DailyPlan = {
      id: 'dp_concurrent',
      userId: uid,
      plannerId: pId,
      date: '2026-12-01',
      capacityMinutes: 300,
      taskIds: ['t1', 't2'],
      isLocked: false,
      createdAt: '2026-12-01',
      updatedAt: '2026-12-01',
    };
    const seeded: StudyWorkspaceState = { ...base, tasks: [t1, t2, t3], dailyPlans: [dpBase] };
    await syncWorkspaceWithRuntime(uid, seeded, transport, runtimeA, SIM_SENTINELS, storageA);
    await hydrateWorkspaceSession({
      uid,
      isOnline: true,
      currentState: createInitialSeedState(GUEST_UID),
      transport,
      runtime: runtimeB,
      sentinels: SIM_SENTINELS,
      storage: storageB,
    });

    // Device A removes 't2' from DailyPlan WHILE retaining StudyTask 't2' in state.tasks
    const stateA: StudyWorkspaceState = {
      ...seeded,
      dailyPlans: [removeTaskIdsFromDailyPlan(dpBase, ['t2'])],
    };
    assert.equal(stateA.tasks.some((t) => t.id === 't2'), true);

    // Device B (concurrent/offline) still has ['t1', 't2'] and adds 't3'
    const stateB: StudyWorkspaceState = {
      ...seeded,
      dailyPlans: [addTaskIdsToDailyPlan(dpBase, ['t3'])],
    };

    if (order === 'remover_first') {
      await syncWorkspaceWithRuntime(uid, stateA, transport, runtimeA, SIM_SENTINELS, storageA);
      await syncWorkspaceWithRuntime(uid, stateB, transport, runtimeB, SIM_SENTINELS, storageB);
    } else {
      await syncWorkspaceWithRuntime(uid, stateB, transport, runtimeB, SIM_SENTINELS, storageB);
      await syncWorkspaceWithRuntime(uid, stateA, transport, runtimeA, SIM_SENTINELS, storageA);
    }

    const remoteDoc = sim.docs.get(`users/${uid}/dailyPlans/dp_concurrent`)!;
    assert.deepEqual((remoteDoc.taskIds as string[]).slice().sort(), ['t1', 't3']);
    assert.deepEqual(remoteDoc.removedTaskIds, ['t2']);

    // Repeated syncs must NEVER resurrect 't2'
    const repeatA = await syncWorkspaceWithRuntime(
      uid,
      {
        ...stateA,
        dailyPlans: [
          {
            ...stateA.dailyPlans[0],
            taskIds: remoteDoc.taskIds as string[],
            removedTaskIds: remoteDoc.removedTaskIds as string[],
          },
        ],
      },
      transport,
      runtimeA,
      SIM_SENTINELS,
      storageA
    );
    assert.equal(repeatA.effectiveState?.dailyPlans[0].taskIds.includes('t2'), false);
  }

  // Test explicit re-addition surviving OFFLINE RELOAD before sync + >100 removed markers not truncated
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'user_readd_offline';
  sim.currentAuth = { uid, emailVerified: true };

  const base = createInitialSeedState(uid);
  const pId = base.planners[0].id;
  const manyRemoved = Array.from({ length: 130 }, (_, i) => `old_del_${i}`);
  const dpLarge: DailyPlan = {
    id: 'dp_large_removed',
    userId: uid,
    plannerId: pId,
    date: '2026-12-01',
    capacityMinutes: 300,
    taskIds: ['t1', 't2'],
    removedTaskIds: manyRemoved,
    isLocked: false,
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };
  const removedT2Plan = removeTaskIdsFromDailyPlan(dpLarge, ['t2']);
  const stateRemoved: StudyWorkspaceState = { ...base, dailyPlans: [removedT2Plan] };
  await syncWorkspaceWithRuntime(uid, stateRemoved, transport, runtime, SIM_SENTINELS, storage);
  assert.equal((sim.docs.get(`users/${uid}/dailyPlans/dp_large_removed`)!.removedTaskIds as string[]).length, 131);

  // Offline: explicitly re-add 't2', reconcile deletions/readds, reload runtime from storage BEFORE reconnecting
  sim.online = false;
  const stateReadded: StudyWorkspaceState = {
    ...stateRemoved,
    dailyPlans: [addTaskIdsToDailyPlan(removedT2Plan, ['t2'])],
  };
  reconcilePendingDeletionsFromState(uid, stateRemoved, stateReadded, runtime.tracker, storage);
  persistUserWorkspaceCache(uid, stateReadded, storage);
  markPendingCloudSync(uid, storage);
  assert.ok(storage.getItem(`${PENDING_DAILY_PLAN_READDS_PREFIX}${uid}`));

  // Fresh runtime after offline reload
  const reloadedRuntime = createWorkspaceSyncRuntime();
  sim.online = true;
  const hydrated = await hydrateWorkspaceSession({
    uid,
    isOnline: true,
    currentState: createInitialSeedState(GUEST_UID),
    transport,
    runtime: reloadedRuntime,
    sentinels: SIM_SENTINELS,
    storage,
  });
  assert.equal(hydrated.status, 'synced');
  assert.ok(hydrated.workspace?.dailyPlans[0].taskIds.includes('t2'));
  assert.equal(hydrated.workspace?.dailyPlans[0].removedTaskIds?.includes('t2'), false);
  // All 130 older removal markers remained intact (never truncated!)
  assert.equal(hydrated.workspace?.dailyPlans[0].removedTaskIds?.length, 130);
  assert.equal(storage.getItem(`${PENDING_DAILY_PLAN_READDS_PREFIX}${uid}`), null);
});

test('0.2A.5-C: Async auth races (external sign-out, A->B switch, A->null->A, deleteAccount) reject stale resolve/reject', async () => {
  // 1. Stale hydrateWorkspaceSession after mid-flight sign-out, A->B, A->null->A, and error rejection
  for (const mode of ['signout_resolve', 'switch_AB_resolve', 'toggle_ABA_resolve', 'signout_reject'] as const) {
    let releaseLoad!: () => void;
    let rejectLoad!: (err: Error) => void;
    let enteredLoad!: () => void;
    const loadGate = new Promise<void>((res, rej) => {
      releaseLoad = res;
      rejectLoad = rej;
    });
    const loadEntered = new Promise<void>((res) => {
      enteredLoad = res;
    });

    const sim = new RulesEnforcingSim();
    const uidA = 'user_race_A';
    const uidB = 'user_race_B';
    sim.currentAuth = { uid: uidA, emailVerified: true };
    const stateA = createInitialSeedState(uidA);
    await syncWorkspaceToCloudCore(uidA, stateA, sim.createTransport(), createWorkspaceSyncRuntime().tracker, SIM_SENTINELS);

    const baseTransport = sim.createTransport();
    const deferredTransport: SyncTransport = {
      ...baseTransport,
      getProfileData: async (uid) => {
        if (uid === uidA) {
          enteredLoad();
          await loadGate;
        }
        return baseTransport.getProfileData!(uid);
      },
    };

    const runtime = createWorkspaceSyncRuntime();
    const storage = new InMemoryStorage();
    let activeUid: string | null = uidA;
    let authEpoch = 1;
    let deleting = false;
    const expectedEpoch = authEpoch;
    const isCurrent = () => !deleting && !runtime.deletingUids.has(uidA) && activeUid === uidA && authEpoch === expectedEpoch;

    let appliedWorkspace: StudyWorkspaceState | null = null;
    let cloudReadyUid: string | null = null;
    let syncStatus = 'local';
    let syncError: string | null = null;

    const hydrationPromise = executeGuardedHydration({
      uid: uidA,
      isCurrent,
      hydrateFn: (canProceed) =>
        hydrateWorkspaceSession({
          uid: uidA,
          isOnline: true,
          currentState: createInitialSeedState(GUEST_UID),
          transport: deferredTransport,
          runtime,
          sentinels: SIM_SENTINELS,
          storage,
          canProceed,
        }),
      loadCachedFn: (u) => loadUserWorkspaceCache(u, storage),
      formatErrorFn: (e) => (e instanceof Error ? e.message : String(e)),
      onStart: () => {
        syncStatus = 'syncing';
      },
      onOfflineResult: (res) => {
        appliedWorkspace = res.workspace;
        cloudReadyUid = res.cloudReadyUid;
        syncStatus = 'error';
      },
      onSyncedResult: (res) => {
        appliedWorkspace = res.workspace;
        cloudReadyUid = res.cloudReadyUid;
        syncStatus = 'synced';
      },
      onErrorResult: (cached, msg) => {
        appliedWorkspace = cached;
        syncStatus = 'error';
        syncError = msg;
      },
    });

    await loadEntered;

    // Trigger concurrent auth state change BEFORE loadCloudWorkspaceCore settles
    if (mode === 'signout_resolve' || mode === 'signout_reject') {
      activeUid = null;
      authEpoch++;
      syncStatus = 'local';
      syncError = null;
    } else if (mode === 'switch_AB_resolve') {
      activeUid = uidB;
      authEpoch++;
      syncStatus = 'synced';
      appliedWorkspace = createInitialSeedState(uidB);
      cloudReadyUid = uidB;
    } else if (mode === 'toggle_ABA_resolve') {
      activeUid = null;
      authEpoch++;
      activeUid = uidA;
      authEpoch++;
      syncStatus = 'syncing';
    }

    if (mode === 'signout_reject') {
      rejectLoad(new Error('PERMISSION_DENIED: Late auth failure'));
    } else {
      releaseLoad();
    }

    const res = await hydrationPromise;
    assert.equal(res.applied, false);
    assert.equal(res.reason, 'aborted');
    if (mode === 'switch_AB_resolve') {
      assert.equal(appliedWorkspace?.profile.userId, uidB);
      assert.equal(cloudReadyUid, uidB);
    } else {
      assert.equal(appliedWorkspace, null);
      assert.equal(cloudReadyUid, null);
    }
    assert.equal(syncError, null);
  }

  // Same-UID token refresh (authEpoch does NOT change) allows hydration to succeed
  const simSame = new RulesEnforcingSim();
  const uidSame = 'user_same_refresh';
  simSame.currentAuth = { uid: uidSame, emailVerified: true };
  const sameState = createInitialSeedState(uidSame);
  await syncWorkspaceToCloudCore(uidSame, sameState, simSame.createTransport(), createWorkspaceSyncRuntime().tracker, SIM_SENTINELS);
  let sameSynced = false;
  const sameRes = await executeGuardedHydration({
    uid: uidSame,
    isCurrent: () => true,
    hydrateFn: (canProceed) =>
      hydrateWorkspaceSession({
        uid: uidSame,
        isOnline: true,
        currentState: createInitialSeedState(GUEST_UID),
        transport: simSame.createTransport(),
        runtime: createWorkspaceSyncRuntime(),
        sentinels: SIM_SENTINELS,
        storage: new InMemoryStorage(),
        canProceed,
      }),
    loadCachedFn: () => null,
    formatErrorFn: String,
    onStart: () => {},
    onOfflineResult: () => {},
    onSyncedResult: () => {
      sameSynced = true;
    },
    onErrorResult: () => {},
  });
  assert.equal(sameRes.applied, true);
  assert.equal(sameSynced, true);

  // 2. Stale forceCloudSync / handleOnline guard when account deletion or sign-out happens mid-flight
  for (const syncOutcome of ['resolve', 'reject'] as const) {
    let settleSync!: () => void;
    let failSync!: (e: Error) => void;
    const syncPromise = new Promise<void>((res, rej) => {
      settleSync = res;
      failSync = rej;
    });
    let current = true;
    let status = 'local';
    let error: string | null = null;
    let mergedApplied = false;

    const run = executeGuardedForceSync({
      isCurrent: () => current,
      syncFn: async () => {
        await syncPromise;
        return {
          writtenCount: 1,
          deletedCount: 0,
          dailyPlansMerged: true,
          effectiveState: createInitialSeedState('user_a'),
        };
      },
      formatErrorFn: (e) => (e instanceof Error ? e.message : String(e)),
      onStart: () => {
        status = 'syncing';
      },
      onSynced: () => {
        mergedApplied = true;
        status = 'synced';
      },
      onError: (msg) => {
        status = 'error';
        error = msg;
      },
    });

    current = false;
    status = 'local';
    if (syncOutcome === 'resolve') settleSync();
    else failSync(new Error('Network fail after delete'));

    const res = await run;
    assert.equal(res.applied, false);
    assert.equal(res.outcome, 'aborted');
    assert.equal(status, 'local');
    assert.equal(error, null);
    assert.equal(mergedApplied, false);
  }
});

test('0.2A.5-D: Pure DailyPlan reconciliation handles removals, prevents post-snapshot resurrection, is StrictMode safe, and avoids redundant sync loops', () => {
  const uid = 'user_reconcile_pure';
  const base = createInitialSeedState(uid);
  const dp0 = base.dailyPlans[0];
  const snapshot: StudyWorkspaceState = {
    ...base,
    dailyPlans: [{ ...dp0, taskIds: ['t1', 't2'], removedTaskIds: [] }],
  };

  // Case 1: Remote removed 't2' and added 't3' while local is unchanged -> reconciles BOTH removal and addition!
  const mergedRemote: DailyPlan = {
    ...dp0,
    taskIds: ['t1', 't3'],
    removedTaskIds: ['t2'],
    createdAt: '2026-11-30T00:00:00.000Z',
  };
  const reconciled1 = reconcileAppliedDailyPlansInWorkspace(snapshot, uid, [mergedRemote], snapshot);
  // StrictMode double-invocation on identical `prev` produces exact same result cleanly
  const reconciled2 = reconcileAppliedDailyPlansInWorkspace(snapshot, uid, [mergedRemote], snapshot);
  assert.deepEqual(reconciled1.dailyPlans[0].taskIds, ['t1', 't3']);
  assert.deepEqual(reconciled1.dailyPlans[0].removedTaskIds, ['t2']);
  assert.deepEqual(reconciled2, reconciled1);

  // Case 2: Only merged DailyPlan diff -> isOnlyMergedDailyPlansDiff returns true (no redundant sync!)
  assert.equal(
    isOnlyMergedDailyPlansDiff(snapshot, reconciled1, uid, [mergedRemote], snapshot),
    true
  );

  // Case 3: Newer local profile edit OR capacity edit -> isOnlyMergedDailyPlansDiff returns false (triggers sync!)
  const editedProfile: StudyWorkspaceState = {
    ...snapshot,
    profile: { ...snapshot.profile, displayName: 'Edited Name' },
  };
  const reconciledWithProfileEdit = reconcileAppliedDailyPlansInWorkspace(
    editedProfile,
    uid,
    [mergedRemote],
    snapshot
  );
  assert.equal(
    isOnlyMergedDailyPlansDiff(snapshot, reconciledWithProfileEdit, uid, [mergedRemote], snapshot),
    false
  );

  // Case 4: User deletes 't1' locally AFTER sync snapshot was captured; stale mergedRemote has ['t1', 't3'] -> must NOT resurrect 't1'!
  const postSnapDeleted = applyDeleteTaskToWorkspace(
    {
      ...snapshot,
      tasks: [
        ...snapshot.tasks,
        makeCustomTask(uid, 't1', 'Task 1', snapshot.planners[0].id, '2026-11-30'),
      ],
    },
    't1'
  );
  const reconciledAfterLocalDelete = reconcileAppliedDailyPlansInWorkspace(
    postSnapDeleted,
    uid,
    [{ ...dp0, taskIds: ['t1', 't2', 't3'] }],
    snapshot
  );
  assert.equal(reconciledAfterLocalDelete.dailyPlans[0].taskIds.includes('t1'), false);
  assert.ok(reconciledAfterLocalDelete.dailyPlans[0].taskIds.includes('t3'));
  assert.ok(reconciledAfterLocalDelete.dailyPlans[0].removedTaskIds?.includes('t1'));
});

test('0.2A.5-E: Failed-chunk planner history purge retry completes deleting >200 records on reconnect', async () => {
  const sim = new RulesEnforcingSim();
  const baseTransport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'user_chunk_hist_retry';
  sim.currentAuth = { uid, emailVerified: true };

  const base = createInitialSeedState(uid);
  const p1 = base.planners[0].id;
  const histEntries: TaskHistoryEntry[] = Array.from({ length: 25 }, (_, i) => ({
    id: `hist_chunk_${String(i).padStart(2, '0')}`,
    userId: uid,
    plannerId: p1,
    taskId: base.tasks[0].id,
    taskTitle: `Chunk Hist ${i}`,
    action: 'completed',
    toStatus: 'completed',
    timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString(),
  }));
  const full: StudyWorkspaceState = { ...base, taskHistory: histEntries };
  await syncWorkspaceWithRuntime(uid, full, baseTransport, runtime, SIM_SENTINELS, storage);

  queueIntentionalPlannerHistoryDeletion(
    uid,
    p1,
    histEntries.slice(0, 10).map((h) => h.id),
    runtime.tracker,
    storage
  );
  const afterDeletePlanner: StudyWorkspaceState = {
    ...full,
    planners: full.planners.filter((p) => p.id !== p1),
    tasks: [],
    dailyPlans: [],
    taskHistory: [],
  };
  reconcilePendingDeletionsFromState(uid, full, afterDeletePlanner, runtime.tracker, storage);

  // Fail chunk #2 during sync (chunkSize = 15)
  let commits = 0;
  const flakyTransport: SyncTransport = {
    ...baseTransport,
    commitOps: async (ops) => {
      commits++;
      if (commits === 2) throw new Error('Simulated chunk failure');
      return baseTransport.commitOps(ops);
    },
  };
  await assert.rejects(
    () => syncWorkspaceToCloudCore(uid, afterDeletePlanner, flakyTransport, runtime.tracker, SIM_SENTINELS, 15),
    /Simulated chunk failure/
  );
  assert.ok(runtime.tracker.pendingPlannerHistoryDeletesByUid.get(uid)?.has(p1));
  assert.ok(runtime.tracker.pendingDeletesByUid.get(uid)!.size > 0);

  // Retry succeeds and deletes ALL remaining planner history entries
  await syncWorkspaceToCloudCore(uid, afterDeletePlanner, baseTransport, runtime.tracker, SIM_SENTINELS, 15);
  const remainingHist = Array.from(sim.docs.keys()).filter((k) =>
    k.startsWith(`users/${uid}/taskHistory/`)
  );
  assert.equal(remainingHist.length, 0);
  assert.equal(runtime.tracker.pendingPlannerHistoryDeletesByUid.get(uid), undefined);
});

test('0.2A.7-boundary-session: >1000 removedTaskIds preserves pending state without silent truncation and succeeds on retry after reduction', async () => {
  const sim = new RulesEnforcingSim();
  const baseTransport = sim.createTransport();
  let commitCalls = 0;
  const transport: SyncTransport = {
    ...baseTransport,
    commitOps: async (ops) => {
      commitCalls++;
      return baseTransport.commitOps(ops);
    },
  };
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'user_runtime_1k';
  sim.currentAuth = { uid, emailVerified: true };

  const base = createInitialSeedState(uid);
  await syncWorkspaceWithRuntime(uid, base, transport, runtime, SIM_SENTINELS, storage);

  const exact1000 = Array.from({ length: 1000 }, (_, i) => `rem_rt_${i}`);
  const overflowState: StudyWorkspaceState = {
    ...base,
    dailyPlans: [{ ...base.dailyPlans[0], removedTaskIds: [...exact1000, 'rem_rt_extra'] }],
  };
  markPendingCloudSync(uid, storage);
  persistUserWorkspaceCache(uid, overflowState, storage);
  const commitsBefore = commitCalls;

  await assert.rejects(
    () => syncWorkspaceWithRuntime(uid, overflowState, transport, runtime, SIM_SENTINELS, storage),
    (err: unknown) => err instanceof DailyPlanRemovedLimitError && err.markerCount === 1001
  );
  assert.equal(commitCalls, commitsBefore);
  assert.equal(hasPendingCloudSync(uid, storage), true);
  assert.equal(overflowState.dailyPlans[0].removedTaskIds?.length, 1001);

  // Reduce markers back to 1,000 via explicit re-addition and retry after reload
  const reducedState: StudyWorkspaceState = {
    ...overflowState,
    dailyPlans: [addTaskIdsToDailyPlan(overflowState.dailyPlans[0], ['rem_rt_extra'])],
  };
  reconcilePendingDeletionsFromState(uid, overflowState, reducedState, runtime.tracker, storage);
  persistUserWorkspaceCache(uid, reducedState, storage);

  const reloadedRuntime = createWorkspaceSyncRuntime();
  const retryRes = await syncWorkspaceWithRuntime(
    uid,
    reducedState,
    transport,
    reloadedRuntime,
    SIM_SENTINELS,
    storage
  );
  assert.ok(retryRes.writtenCount >= 1);
  assert.equal(hasPendingCloudSync(uid, storage), false);
  assert.equal(retryRes.effectiveState?.dailyPlans[0].removedTaskIds?.length, 1000);
  assert.ok(retryRes.effectiveState?.dailyPlans[0].taskIds.includes('rem_rt_extra'));
});

test('0.2A.7-auth-delete-error: deleteAccountAndData handles failure, partial sign-out failure, stale catch isolation, and opId-guarded unlock', async () => {
  const uidA = 'user_del_A';
  const uidB = 'user_del_B';

  // 1. Stale catch after external A->B switch must NOT pollute User B's syncStatus/syncError or call signOutFirebase on B
  {
    let rejectDelete!: (err: Error) => void;
    let resolveDelete!: () => void;
    for (const mode of ['delete_reject', 'delete_succeed_then_switched'] as const) {
      let authEpoch = 1;
      let activeUid: string | null = uidA;
      let deletingState: { opId: number; epoch: number } | null = null;
      let nextOpId = 0;
      let syncStatus: 'local' | 'syncing' | 'synced' | 'error' = 'synced';
      let syncError: string | null = null;
      let signOutCalled = false;

      const delPromise = executeGuardedAccountDeletion({
        targetUid: uidA,
        beginDeletion: () => {
          authEpoch += 1;
          nextOpId += 1;
          deletingState = { opId: nextOpId, epoch: authEpoch };
          return { opId: nextOpId, deleteEpoch: authEpoch };
        },
        isEpochCurrent: (e) => authEpoch === e,
        deleteCloudFn: () =>
          new Promise<void>((res, rej) => {
            resolveDelete = res;
            rejectDelete = rej;
          }),
        onCloudDeletedBeforeSignOut: () => {
          activeUid = null;
        },
        restoreActiveUidOnSignOutFailure: (uid) => {
          activeUid = uid;
        },
        signOutFirebaseFn: async () => {
          signOutCalled = true;
        },
        loadGuestFn: () => createInitialSeedState(GUEST_UID),
        resetGuestWorkspaceFn: () => createInitialSeedState(GUEST_UID),
        onSuccess: () => {
          syncStatus = 'local';
          syncError = null;
        },
        onError: (msg) => {
          syncStatus = 'error';
          syncError = msg;
        },
        endDeletion: (opId) => {
          if (deletingState?.opId === opId) deletingState = null;
        },
        formatErrorFn: (e) => (e instanceof Error ? e.message : String(e)),
      });

      // External switch to User B mid-flight
      authEpoch += 1;
      activeUid = uidB;
      syncStatus = 'synced';
      syncError = null;

      if (mode === 'delete_reject') {
        rejectDelete(new Error('Network failure deleting A'));
        await assert.rejects(() => delPromise, /Network failure deleting A/);
      } else {
        resolveDelete();
        await delPromise;
      }

      assert.equal(activeUid, uidB);
      assert.equal(syncStatus, 'synced');
      assert.equal(syncError, null);
      assert.equal(deletingState, null);
      assert.equal(signOutCalled, false);
    }
  }

  // 2. Current-epoch deleteCloudFn failure sets error, keeps activeUid/cloudReadyUid, and releases lock for retry
  {
    let authEpoch = 1;
    let activeUid: string | null = uidA;
    let cloudReadyUid: string | null = uidA;
    let deletingState: { opId: number; epoch: number } | null = null;
    let nextOpId = 0;
    let syncStatus: 'local' | 'syncing' | 'synced' | 'error' = 'synced';
    let syncError: string | null = null;

    await assert.rejects(
      () =>
        executeGuardedAccountDeletion({
          targetUid: uidA,
          beginDeletion: () => {
            authEpoch += 1;
            nextOpId += 1;
            deletingState = { opId: nextOpId, epoch: authEpoch };
            return { opId: nextOpId, deleteEpoch: authEpoch };
          },
          isEpochCurrent: (e) => authEpoch === e,
          deleteCloudFn: async () => {
            throw new Error('Permission error during deletion');
          },
          onCloudDeletedBeforeSignOut: () => {
            cloudReadyUid = null;
            activeUid = null;
          },
          restoreActiveUidOnSignOutFailure: (uid) => {
            activeUid = uid;
          },
          signOutFirebaseFn: async () => {},
          loadGuestFn: () => createInitialSeedState(GUEST_UID),
          resetGuestWorkspaceFn: () => createInitialSeedState(GUEST_UID),
          onSuccess: () => {},
          onError: (msg) => {
            syncStatus = 'error';
            syncError = msg;
          },
          endDeletion: (opId) => {
            if (deletingState?.opId === opId) deletingState = null;
          },
          formatErrorFn: (e) => (e instanceof Error ? e.message : String(e)),
        }),
      /Permission error during deletion/
    );
    assert.equal(activeUid, uidA);
    assert.equal(cloudReadyUid, uidA);
    assert.equal(syncStatus, 'error');
    assert.equal(syncError, 'Permission error during deletion');
    assert.equal(deletingState, null);
  }

  // 3. Cloud deleted + signOutFirebaseFn failure restores activeUid consistently (keeps cloudReadyUid null) and allows retry
  {
    let authEpoch = 1;
    let activeUid: string | null = uidA;
    let cloudReadyUid: string | null = uidA;
    let deletingState: { opId: number; epoch: number } | null = null;
    let nextOpId = 0;
    let syncStatus: 'local' | 'syncing' | 'synced' | 'error' = 'synced';
    let syncError: string | null = null;
    const resultRef: { finalWorkspace: StudyWorkspaceState | null } = { finalWorkspace: null };
    let failSignOut = true;

    const runDelete = () =>
      executeGuardedAccountDeletion({
        targetUid: uidA,
        beginDeletion: () => {
          authEpoch += 1;
          nextOpId += 1;
          deletingState = { opId: nextOpId, epoch: authEpoch };
          return { opId: nextOpId, deleteEpoch: authEpoch };
        },
        isEpochCurrent: (e) => authEpoch === e,
        deleteCloudFn: async () => {},
        onCloudDeletedBeforeSignOut: () => {
          cloudReadyUid = null;
          activeUid = null;
        },
        restoreActiveUidOnSignOutFailure: (uid) => {
          activeUid = uid;
        },
        signOutFirebaseFn: async () => {
          if (failSignOut) throw new Error('Sign-out failed after cloud purge');
        },
        loadGuestFn: () => createInitialSeedState(GUEST_UID),
        resetGuestWorkspaceFn: () => createInitialSeedState(GUEST_UID),
        onSuccess: (ws) => {
          resultRef.finalWorkspace = ws;
          syncStatus = 'local';
          syncError = null;
        },
        onError: (msg) => {
          syncStatus = 'error';
          syncError = msg;
        },
        endDeletion: (opId) => {
          if (deletingState?.opId === opId) deletingState = null;
        },
        formatErrorFn: (e) => (e instanceof Error ? e.message : String(e)),
      });

    await assert.rejects(() => runDelete(), /Sign-out failed after cloud purge/);
    assert.equal(activeUid, uidA);
    assert.equal(cloudReadyUid, null);
    assert.equal(syncStatus, 'error');
    assert.equal(deletingState, null);

    failSignOut = false;
    await runDelete();
    assert.equal(activeUid, null);
    assert.equal(syncStatus, 'local');
    assert.equal(syncError, null);
    assert.equal(resultRef.finalWorkspace?.profile.userId, GUEST_UID);
  }

  // 4. Overlapping deletion op 1's finally must NOT drop op 2's deletion lock
  {
    let rejectOp1!: (err: Error) => void;
    let resolveOp2!: () => void;
    const lockRef: { current: { opId: number; epoch: number } | null } = { current: null };
    let authEpoch = 1;
    let nextOpId = 0;

    const op1 = executeGuardedAccountDeletion({
      targetUid: uidA,
      beginDeletion: () => {
        authEpoch += 1;
        nextOpId += 1;
        lockRef.current = { opId: nextOpId, epoch: authEpoch };
        return { opId: nextOpId, deleteEpoch: authEpoch };
      },
      isEpochCurrent: (e) => authEpoch === e,
      deleteCloudFn: () =>
        new Promise<void>((_res, rej) => {
          rejectOp1 = rej;
        }),
      onCloudDeletedBeforeSignOut: () => {},
      restoreActiveUidOnSignOutFailure: () => {},
      signOutFirebaseFn: async () => {},
      loadGuestFn: () => createInitialSeedState(GUEST_UID),
      resetGuestWorkspaceFn: () => createInitialSeedState(GUEST_UID),
      onSuccess: () => {},
      onError: () => {},
      endDeletion: (opId) => {
        if (lockRef.current?.opId === opId) lockRef.current = null;
      },
      formatErrorFn: String,
    });

    const op2 = executeGuardedAccountDeletion({
      targetUid: uidB,
      beginDeletion: () => {
        authEpoch += 1;
        nextOpId += 1;
        lockRef.current = { opId: nextOpId, epoch: authEpoch };
        return { opId: nextOpId, deleteEpoch: authEpoch };
      },
      isEpochCurrent: (e) => authEpoch === e,
      deleteCloudFn: () =>
        new Promise<void>((res) => {
          resolveOp2 = res;
        }),
      onCloudDeletedBeforeSignOut: () => {},
      restoreActiveUidOnSignOutFailure: () => {},
      signOutFirebaseFn: async () => {},
      loadGuestFn: () => createInitialSeedState(GUEST_UID),
      resetGuestWorkspaceFn: () => createInitialSeedState(GUEST_UID),
      onSuccess: () => {},
      onError: () => {},
      endDeletion: (opId) => {
        if (lockRef.current?.opId === opId) lockRef.current = null;
      },
      formatErrorFn: String,
    });

    rejectOp1(new Error('Late failure from op1'));
    await assert.rejects(() => op1, /Late failure from op1/);
    // Op 2's lock MUST still be held!
    assert.equal(lockRef.current?.opId, 2);

    resolveOp2();
    await op2;
    assert.equal(lockRef.current, null);
  }
});

test('0.2A.7-auth-signout-error: signOutUser failure preserves session refs, UID cache, pending markers, and allows clean retry', async () => {
  const storage = new InMemoryStorage();
  const runtime = createWorkspaceSyncRuntime();
  const uidA = 'user_signout_A';
  const uidB = 'user_signout_B';
  const stateA = createInitialSeedState(uidA);
  persistUserWorkspaceCache(uidA, stateA, storage);
  markPendingCloudSync(uidA, storage);
  persistUserWorkspaceCache(uidB, createInitialSeedState(uidB), storage);

  let authEpoch = 1;
  let activeUid: string | null = uidA;
  let cloudReadyUid: string | null = uidA;
  let prevAuthState: StudyWorkspaceState | null = stateA;
  let signingOutState: { opId: number; epoch: number } | null = null;
  let nextOpId = 0;
  let currentState = stateA;
  let syncStatus: 'local' | 'syncing' | 'synced' | 'error' = 'synced';
  let syncError: string | null = null;
  let shouldFailSignOut = true;

  const runSignOut = () =>
    executeGuardedSignOut({
      prevUid: uidA,
      beginSignOut: () => {
        authEpoch += 1;
        nextOpId += 1;
        signingOutState = { opId: nextOpId, epoch: authEpoch };
        return { opId: nextOpId, signOutEpoch: authEpoch };
      },
      isEpochCurrent: (e) => authEpoch === e,
      signOutFirebaseFn: async () => {
        if (shouldFailSignOut) throw new Error('Sign-out network error');
      },
      finalizeSignedOutSessionFn: (prev) => {
        activeUid = null;
        cloudReadyUid = null;
        prevAuthState = null;
        return signOutWorkspaceSession(prev, runtime, storage);
      },
      onSuccess: (guestWs) => {
        currentState = guestWs;
        syncStatus = 'local';
        syncError = null;
      },
      onError: (msg) => {
        syncStatus = 'error';
        syncError = msg;
      },
      endSignOut: (opId) => {
        if (signingOutState?.opId === opId) signingOutState = null;
      },
      formatErrorFn: (e) => (e instanceof Error ? e.message : String(e)),
    });

  const failRes = await runSignOut();
  assert.equal(failRes.ok, false);
  assert.equal(failRes.aborted, false);
  assert.equal(syncStatus, 'error');
  assert.equal(syncError, 'Sign-out network error');
  // Refs, cache, and pending markers stay intact for still-authenticated User A!
  assert.equal(activeUid, uidA);
  assert.equal(cloudReadyUid, uidA);
  assert.equal(prevAuthState, stateA);
  assert.equal(signingOutState, null);
  assert.equal(currentState.profile.userId, uidA);
  assert.equal(hasPendingCloudSync(uidA, storage), true);
  assert.ok(loadUserWorkspaceCache(uidA, storage));

  // Retry succeeds cleanly into guest workspace without exposing User B's workspace
  shouldFailSignOut = false;
  const okRes = await runSignOut();
  assert.equal(okRes.ok, true);
  assert.equal(okRes.transitionedExternally, false);
  assert.equal(activeUid, null);
  assert.equal(cloudReadyUid, null);
  assert.equal(prevAuthState, null);
  assert.equal(currentState.profile.userId, GUEST_UID);
  assert.equal(syncStatus, 'local');
  assert.equal(syncError, null);
  // Previous user's UID cache & pending markers are preserved for offline continuity
  assert.equal(hasPendingCloudSync(uidA, storage), true);

  // Stale signOutFirebase rejection after external switch to User B does NOT touch User B
  let rejectLate!: (err: Error) => void;
  activeUid = uidA;
  cloudReadyUid = uidA;
  authEpoch = 5;
  syncStatus = 'synced';
  syncError = null;
  const stalePromise = executeGuardedSignOut({
    prevUid: uidA,
    beginSignOut: () => {
      authEpoch += 1;
      nextOpId += 1;
      signingOutState = { opId: nextOpId, epoch: authEpoch };
      return { opId: nextOpId, signOutEpoch: authEpoch };
    },
    isEpochCurrent: (e) => authEpoch === e,
    signOutFirebaseFn: () =>
      new Promise<void>((_res, rej) => {
        rejectLate = rej;
      }),
    finalizeSignedOutSessionFn: (prev) => signOutWorkspaceSession(prev, runtime, storage),
    onSuccess: () => {},
    onError: (msg) => {
      syncStatus = 'error';
      syncError = msg;
    },
    endSignOut: (opId) => {
      if (signingOutState?.opId === opId) signingOutState = null;
    },
    formatErrorFn: (e) => (e instanceof Error ? e.message : String(e)),
  });

  // External A -> B switch happens while signOutFirebase is awaiting
  authEpoch += 1;
  activeUid = uidB;
  syncStatus = 'synced';
  syncError = null;
  rejectLate(new Error('Late sign-out error'));

  const staleRes = await stalePromise;
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.aborted, true);
  assert.equal(activeUid, uidB);
  assert.equal(syncStatus, 'synced');
  assert.equal(syncError, null);
  assert.equal(signingOutState, null);
});

test('0.2A.7-stale-sync-status-and-orchestration: Older snapshot completion keeps syncing status while newer edits stay pending, and context sync evaluator handles merges vs edits cleanly', async () => {
  const sim = new RulesEnforcingSim();
  const baseTransport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'user_stale_status';
  sim.currentAuth = { uid, emailVerified: true };

  let releaseS1!: () => void;
  let holdNextCommit = false;
  const transport: SyncTransport = {
    ...baseTransport,
    commitOps: async (ops) => {
      if (holdNextCommit) {
        holdNextCommit = false;
        await new Promise<void>((res) => {
          releaseS1 = res;
        });
      }
      return baseTransport.commitOps(ops);
    },
  };

  const s0 = createInitialSeedState(uid);
  await syncWorkspaceWithRuntime(uid, s0, transport, runtime, SIM_SENTINELS, storage);

  // Edit #1 (S1) starts syncing
  const s1: StudyWorkspaceState = {
    ...s0,
    profile: { ...s0.profile, displayName: 'Edit S1' },
  };
  let liveState = s1;
  let syncStatus: 'local' | 'syncing' | 'synced' | 'error' = 'local';
  let syncError: string | null = null;
  markPendingCloudSync(uid, storage);
  holdNextCommit = true;

  const syncS1Promise = executeGuardedForceSync({
    isCurrent: () => true,
    syncFn: () =>
      syncWorkspaceWithRuntime(
        uid,
        s1,
        transport,
        runtime,
        SIM_SENTINELS,
        storage,
        () => true,
        () => liveState === s1
      ),
    formatErrorFn: String,
    onStart: () => {
      syncStatus = 'syncing';
    },
    onSynced: () => {
      const next = resolvePostSyncUiStatus({
        isCurrent: () => true,
        isSnapshotCurrent: () => liveState === s1,
        hasPendingWork: () => hasPendingCloudSync(uid, storage),
      });
      if (next) {
        syncStatus = next;
        syncError = null;
      }
    },
    onError: (msg) => {
      syncStatus = 'error';
      syncError = msg;
    },
  });

  // Yield so S1 enters commitOps
  await new Promise((res) => setTimeout(res, 10));

  // Local Edit #2 (S2) happens WHILE S1 is still in flight
  const s2: StudyWorkspaceState = {
    ...s1,
    profile: { ...s1.profile, displayName: 'Edit S2' },
  };
  liveState = s2;
  markPendingCloudSync(uid, storage);

  // S1 finishes now: syncStatus MUST stay 'syncing' (NOT 'synced'!), and pending marker stays true!
  releaseS1();
  const resS1 = await syncS1Promise;
  assert.equal(resS1.outcome, 'synced');
  assert.equal(syncStatus, 'syncing');
  assert.equal(syncError, null);
  assert.equal(hasPendingCloudSync(uid, storage), true);

  // When S2 finishes with no newer edits, syncStatus transitions to 'synced'
  const syncS2Res = await executeGuardedForceSync({
    isCurrent: () => true,
    syncFn: () =>
      syncWorkspaceWithRuntime(
        uid,
        s2,
        transport,
        runtime,
        SIM_SENTINELS,
        storage,
        () => true,
        () => liveState === s2
      ),
    formatErrorFn: String,
    onStart: () => {
      syncStatus = 'syncing';
    },
    onSynced: () => {
      const next = resolvePostSyncUiStatus({
        isCurrent: () => true,
        isSnapshotCurrent: () => liveState === s2,
        hasPendingWork: () => hasPendingCloudSync(uid, storage),
      });
      if (next) {
        syncStatus = next;
        syncError = null;
      }
    },
    onError: (msg) => {
      syncStatus = 'error';
      syncError = msg;
    },
  });
  assert.equal(syncS2Res.outcome, 'synced');
  assert.equal(syncStatus, 'synced');
  assert.equal(hasPendingCloudSync(uid, storage), false);

  // Context orchestration helper: evaluateAuthenticatedStateSyncAction
  // 1) Pure DailyPlan merge with no pending work skips redundant debounce sync
  const mergedDp: DailyPlan = { ...s0.dailyPlans[0], taskIds: ['remote_added'] };
  const afterMerge = reconcileAppliedDailyPlansInWorkspace(s0, uid, [mergedDp], s0);
  const skipMergeDecision = evaluateAuthenticatedStateSyncAction({
    uid,
    prevAuthState: s0,
    nextState: afterMerge,
    appliedMerge: { uid, mergedPlans: [mergedDp], snapshot: s0 },
    hasPendingWork: false,
  });
  assert.equal(skipMergeDecision.action, 'skip');
  assert.equal(skipMergeDecision.shouldReconcileAndMarkPending, false);
  assert.equal(skipMergeDecision.clearAppliedMerge, true);

  // 2) Pure DailyPlan merge while unrelated pending work exists STILL schedules sync
  const pendingMergeDecision = evaluateAuthenticatedStateSyncAction({
    uid,
    prevAuthState: s0,
    nextState: afterMerge,
    appliedMerge: { uid, mergedPlans: [mergedDp], snapshot: s0 },
    hasPendingWork: true,
  });
  assert.equal(pendingMergeDecision.action, 'schedule_sync');
  assert.equal(pendingMergeDecision.shouldReconcileAndMarkPending, false);

  // 3) Real user edit schedules sync and flags pending deletion reconciliation + markPendingCloudSync
  const userEditDecision = evaluateAuthenticatedStateSyncAction({
    uid,
    prevAuthState: s0,
    nextState: s1,
    appliedMerge: { uid, mergedPlans: [mergedDp], snapshot: s0 },
    hasPendingWork: false,
  });
  assert.equal(userEditDecision.action, 'schedule_sync');
  assert.equal(userEditDecision.shouldReconcileAndMarkPending, true);

  // 4) resolvePostSyncUiStatus returns null if session is stale
  assert.equal(
    resolvePostSyncUiStatus({
      isCurrent: () => false,
      isSnapshotCurrent: () => true,
      hasPendingWork: () => false,
    }),
    null
  );
});

// ============================================================================
// Task 0.2B.2A — Cross-Planner Draft Ownership & Schedule Protection Tests
// ============================================================================

test('0.2B.2A: Draft ownership, planner-switch invalidation, and stale/missing planner acceptance guards', () => {
  const uid = 'user_draft_guard';
  const base = createInitialSeedState(uid);
  const plannerA = base.planners[0];
  const plannerB = base.planners[1];
  assert.ok(plannerA && plannerB && plannerA.id !== plannerB.id);

  const today = base.tasks[0].date;
  const outputA = generateStudyPlan({
    planner: plannerA,
    exams: base.examProfiles,
    subjects: base.subjects.filter((s) => s.plannerId === plannerA.id),
    chapters: base.chapters.filter((c) => c.plannerId === plannerA.id),
    lectures: base.lectures.filter((l) => l.plannerId === plannerA.id),
    existingTasks: base.tasks,
    revisionRecords: base.revisionRecords,
    startDate: today,
    horizonDays: 7,
  });
  const draftA: OwnedScheduleDraft = {
    plannerId: plannerA.id,
    output: outputA,
  };

  // 1. Planner A draft is accepted while A remains active
  const acceptSamePlanner = validateScheduleDraftAcceptance({
    draft: draftA,
    activePlannerId: plannerA.id,
    planners: base.planners,
  });
  assert.deepEqual(acceptSamePlanner, { ok: true, plannerId: plannerA.id });

  // Unrelated updates within Planner A (e.g. capacity/holiday edit) do NOT invalidate the active draft
  const initialControls: PlannerDraftControlState = {
    activePlannerId: plannerA.id,
    genMode: plannerA.schedulingMode,
    genCapacityMin: plannerA.dailyCapacityMinutes,
    draftPlan: draftA,
    planActivatedMsg: 'Previous activation message',
    draftError: '',
  };
  const samePlannerControls = reconcilePlannerDraftStateOnPlannerChange(initialControls, {
    ...plannerA,
    dailyCapacityMinutes: plannerA.dailyCapacityMinutes + 30,
  });
  assert.equal(samePlannerControls, initialControls);
  assert.equal(samePlannerControls.draftPlan, draftA);

  // 2. Switching from Planner A to Planner B invalidates A's draft, clears preview & success msg, and resets controls
  const switchedControls = reconcilePlannerDraftStateOnPlannerChange(samePlannerControls, plannerB);
  assert.equal(switchedControls.activePlannerId, plannerB.id);
  assert.equal(switchedControls.draftPlan, null);
  assert.equal(switchedControls.planActivatedMsg, '');
  assert.equal(switchedControls.draftError, '');
  assert.equal(switchedControls.genMode, plannerB.schedulingMode);
  assert.equal(switchedControls.genCapacityMin, plannerB.dailyCapacityMinutes);

  // 3. Attempting to accept A's stale draft while B is active is rejected and does NOT modify B
  const rejectMismatched = validateScheduleDraftAcceptance({
    draft: draftA,
    activePlannerId: plannerB.id,
    planners: base.planners,
  });
  assert.equal(rejectMismatched.ok, false);
  if (!rejectMismatched.ok) {
    assert.equal(rejectMismatched.reason, 'planner_mismatch');
    assert.ok(rejectMismatched.error.length > 0);
  }

  // 4. A draft cannot be accepted if its owner planner no longer exists
  const rejectMissingPlanner = validateScheduleDraftAcceptance({
    draft: draftA,
    activePlannerId: plannerA.id,
    planners: base.planners.filter((p) => p.id !== plannerA.id),
  });
  assert.equal(rejectMissingPlanner.ok, false);
  if (!rejectMissingPlanner.ok) {
    assert.equal(rejectMissingPlanner.reason, 'planner_missing');
    assert.ok(rejectMissingPlanner.error.length > 0);
  }

  // Foreign tasks inside a draft owned by B are also rejected pre-commit
  const rejectForeignTasksInDraft = validateScheduleDraftAcceptance({
    draft: { plannerId: plannerB.id, output: outputA },
    activePlannerId: plannerB.id,
    planners: base.planners,
  });
  assert.equal(rejectForeignTasksInDraft.ok, false);
  if (!rejectForeignTasksInDraft.ok) {
    assert.equal(rejectForeignTasksInDraft.reason, 'foreign_tasks');
  }
});

test('0.2B.2A: applyGeneratedScheduleToWorkspace refuses foreign-planner tasks and preserves valid schedules & DailyPlan tombstones', () => {
  const uid = 'user_schedule_guard';
  const base = createInitialSeedState(uid);
  const plannerA = base.planners[0];
  const plannerB = base.planners[1];
  const today = base.tasks[0].date;

  const taskA1 = makeCustomTask(uid, 'task_a_keep', 'Planner A Existing Task', plannerA.id, today);
  const taskB1 = makeCustomTask(uid, 'task_b_keep', 'Planner B Existing Task', plannerB.id, today);
  const taskB2 = makeCustomTask(uid, 'task_b_replaced', 'Planner B Replaced Task', plannerB.id, today);

  const dpA: DailyPlan = {
    id: `dp_${plannerA.id}_${today}`,
    userId: uid,
    plannerId: plannerA.id,
    date: today,
    capacityMinutes: 300,
    taskIds: [taskA1.id],
    removedTaskIds: ['tombstone_a_old'],
    isLocked: false,
    createdAt: today,
    updatedAt: today,
  };
  const dpB: DailyPlan = {
    id: `dp_${plannerB.id}_${today}`,
    userId: uid,
    plannerId: plannerB.id,
    date: today,
    capacityMinutes: 150,
    taskIds: [taskB1.id, taskB2.id],
    removedTaskIds: ['tombstone_b_old'],
    isLocked: false,
    createdAt: today,
    updatedAt: today,
  };

  const state: StudyWorkspaceState = {
    ...base,
    tasks: [taskA1, taskB1, taskB2],
    dailyPlans: [dpA, dpB],
  };

  // 5. Foreign-planner tasks (Planner A tasks passed for Planner B) are refused cleanly;
  //    Planner B is NOT wiped, Planner A is NOT duplicated, and foreign plannerId is NOT rewritten.
  const foreignTask = makeCustomTask(uid, 'task_foreign_a', 'Foreign A Task', plannerA.id, today);
  const afterForeignRefusal = applyGeneratedScheduleToWorkspace(
    state,
    plannerB.id,
    [taskB1, foreignTask],
    '2026-12-01'
  );
  assert.equal(afterForeignRefusal, state);
  assert.deepEqual(
    afterForeignRefusal.tasks.filter((t) => t.plannerId === plannerB.id).map((t) => t.id),
    [taskB1.id, taskB2.id]
  );
  assert.deepEqual(afterForeignRefusal.dailyPlans[1].taskIds, [taskB1.id, taskB2.id]);
  assert.deepEqual(afterForeignRefusal.dailyPlans[1].removedTaskIds, ['tombstone_b_old']);

  // Non-existent target planner is also refused cleanly
  const afterMissingPlanner = applyGeneratedScheduleToWorkspace(
    state,
    'planner_deleted',
    [makeCustomTask(uid, 'task_orphan', 'Orphan Task', 'planner_deleted', today)],
    '2026-12-01'
  );
  assert.equal(afterMissingPlanner, state);

  // 6 & 7. Valid same-planner generation replaces only Planner B tasks, preserves Planner A untouched,
  //        prunes replaced Planner B task IDs from DailyPlan, and retains DailyPlan removedTaskIds tombstones.
  const taskBNew = makeCustomTask(uid, 'task_b_new', 'Planner B New Generated Task', plannerB.id, today);
  const afterValidB = applyGeneratedScheduleToWorkspace(
    state,
    plannerB.id,
    [taskB1, taskBNew],
    '2026-12-02'
  );

  // Planner A remains untouched
  assert.deepEqual(
    afterValidB.tasks.filter((t) => t.plannerId === plannerA.id),
    [taskA1]
  );
  assert.deepEqual(afterValidB.dailyPlans[0], dpA);

  // Planner B updated cleanly with taskB2 replaced and recorded in removedTaskIds alongside existing tombstones
  assert.deepEqual(
    afterValidB.tasks.filter((t) => t.plannerId === plannerB.id).map((t) => t.id),
    [taskB1.id, taskBNew.id]
  );
  assert.deepEqual(afterValidB.dailyPlans[1].taskIds, [taskB1.id]);
  assert.deepEqual(afterValidB.dailyPlans[1].removedTaskIds, ['tombstone_b_old', taskB2.id]);
  assert.equal(afterValidB.planners.find((p) => p.id === plannerB.id)?.lastGeneratedAt, '2026-12-02');
});

test('0.2B.2B-FIX3: WorkspaceStateController notifies subscribers strictly on actual transitions, supports unsubscribe, preserves snapshot identity, and prevents partial commits on exceptions', () => {
  const initial = createInitialSeedState('u_ctrl');
  const controller = createWorkspaceStateController(() => initial);

  // 12. Snapshot identity remains stable until a real change
  assert.strictEqual(controller.getSnapshot(), initial);
  assert.strictEqual(controller.getSnapshot(), controller.getSnapshot());

  // 11. Multiple subscribers can subscribe and unsubscribe correctly
  const observedA: number[] = [];
  const observedB: number[] = [];
  const unsubA = controller.subscribe(() => {
    observedA.push(controller.getSnapshot().practiceRecords.length);
  });
  const unsubB = controller.subscribe(() => {
    observedB.push(controller.getSnapshot().profile.dailyAvailableMinutes);
  });

  // 10. Rejected / no-op transitions do not notify subscribers or change snapshot identity
  const rejectedResult = controller.apply((current) => ({
    nextState: current,
    result: { ok: false as const, error: 'rejected' },
  }));
  assert.deepEqual(rejectedResult, { ok: false, error: 'rejected' });
  assert.strictEqual(controller.getSnapshot(), initial);
  assert.equal(controller.update((current) => current), false);
  assert.equal(controller.replace(initial), false);
  assert.deepEqual(observedA, []);
  assert.deepEqual(observedB, []);

  // 9. Subscribers are notified synchronously AFTER snapshot updates on successful commits
  let seenDuringNotify: StudyWorkspaceState | null = null;
  const unsubVerifyOrder = controller.subscribe(() => {
    seenDuringNotify = controller.getSnapshot();
  });
  const committed = controller.update((current) => ({
    ...current,
    profile: {
      ...current.profile,
      dailyAvailableMinutes: 360,
    },
  }));
  assert.equal(committed, true);
  assert.notStrictEqual(controller.getSnapshot(), initial);
  assert.strictEqual(seenDuringNotify, controller.getSnapshot());
  assert.equal(controller.getSnapshot().profile.dailyAvailableMinutes, 360);
  assert.deepEqual(observedA, [initial.practiceRecords.length]);
  assert.deepEqual(observedB, [360]);

  unsubVerifyOrder();
  unsubA();

  // Only subscriber B remains active
  controller.update((current) => ({
    ...current,
    profile: {
      ...current.profile,
      dailyAvailableMinutes: 420,
    },
  }));
  assert.deepEqual(observedA, [initial.practiceRecords.length]);
  assert.deepEqual(observedB, [360, 420]);
  unsubB();

  // 13. Exceptions inside transitions cannot partially commit workspace or notify subscribers
  const snapBeforeThrow = controller.getSnapshot();
  let notifiedOnError = false;
  const unsubErr = controller.subscribe(() => {
    notifiedOnError = true;
  });
  assert.throws(
    () =>
      controller.apply(() => {
        throw new Error('Simulated transition crash');
      }),
    /Simulated transition crash/
  );
  assert.strictEqual(controller.getSnapshot(), snapBeforeThrow);
  assert.equal(notifiedOnError, false);

  assert.throws(
    () =>
      controller.update(() => {
        throw new Error('Simulated updater crash');
      }),
    /Simulated updater crash/
  );
  assert.strictEqual(controller.getSnapshot(), snapBeforeThrow);
  assert.equal(notifiedOnError, false);
  unsubErr();
});

test('0.2B.2B-FIX3: synchronous practice mutations via WorkspaceStateController eliminate false-success races across sequential writes, deletes, resets, imports, hydration, and sync checks', async () => {
  const uid = 'u_fix3_race';
  const base = createInitialSeedState(uid);
  const controller = createWorkspaceStateController(base);
  const now = '2026-12-03';
  let seq = 0;

  const addPractice = (
    input: Omit<PracticeRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>
  ): PracticeRecordMutationResult => {
    const id = `prac_seq_${++seq}`;
    return controller.apply<PracticeRecordMutationResult>((current) => {
      const res = addPracticeRecordToWorkspace(current, input, { id, now });
      if (!res.ok) {
        return { nextState: current, result: { ok: false, error: res.error } };
      }
      return { nextState: res.workspace, result: { ok: true, record: res.record } };
    });
  };

  const updatePractice = (
    recordId: string,
    patch: Partial<PracticeRecord>
  ): PracticeRecordMutationResult => {
    return controller.apply<PracticeRecordMutationResult>((current) => {
      const res = updatePracticeRecordInWorkspace(current, recordId, patch, now);
      if (!res.ok) {
        return { nextState: current, result: { ok: false, error: res.error } };
      }
      return { nextState: res.workspace, result: { ok: true, record: res.record } };
    });
  };

  // 1 & 2. Two valid sequential updates use latest snapshot; reducing total to 20 causes 25 attempted to fail
  const update1 = updatePractice('prac_1', {
    totalQuestions: 20,
    attemptedQuestions: 15,
    correctAnswers: 10,
    incorrectAnswers: 5,
  });
  assert.equal(update1.ok, true);
  assert.equal(controller.getSnapshot().practiceRecords.find((r) => r.id === 'prac_1')?.totalQuestions, 20);

  const snapAfterUpdate1 = controller.getSnapshot();
  const notificationsDuringInvalid: number[] = [];
  const unsubNotify = controller.subscribe(() => {
    notificationsDuringInvalid.push(1);
  });

  const invalidAfterShrink = updatePractice('prac_1', { attemptedQuestions: 25 });
  assert.equal(invalidAfterShrink.ok, false);
  // 8 & 10. Rejected update preserves exact snapshot reference and does not notify subscribers
  assert.strictEqual(controller.getSnapshot(), snapAfterUpdate1);
  assert.equal(notificationsDuringInvalid.length, 0);

  // Two valid sequential updates accumulate strictly in order
  const validSeqA = updatePractice('prac_1', { title: 'Sequential Title A' });
  const validSeqB = updatePractice('prac_1', { difficulty: 'easy' });
  assert.equal(validSeqA.ok, true);
  assert.equal(validSeqB.ok, true);
  if (validSeqB.ok) {
    assert.equal(validSeqB.record.title, 'Sequential Title A');
    assert.equal(validSeqB.record.difficulty, 'easy');
    const committedRec = controller.getSnapshot().practiceRecords.find((r) => r.id === 'prac_1');
    assert.deepEqual(validSeqB.record, committedRec);
  }
  assert.equal(notificationsDuringInvalid.length, 2);
  unsubNotify();

  // 3 & 7. Add followed immediately by update succeeds, and returned record matches exact committed record
  const added = addPractice({
    plannerId: 'planner_jee_2027',
    subjectId: 'sub_jee_math',
    chapterId: 'ch_math_calc',
    title: 'Immediate Follow-up Add',
    practiceType: 'dpp',
    totalQuestions: 25,
    attemptedQuestions: 20,
    correctAnswers: 16,
    incorrectAnswers: 4,
    skippedQuestions: 5,
    difficulty: 'medium',
    completionDate: now,
    status: 'completed',
  });
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.deepEqual(
    added.record,
    controller.getSnapshot().practiceRecords.find((r) => r.id === added.record.id)
  );

  const updatedAdded = updatePractice(added.record.id, {
    title: 'Immediate Follow-up Updated',
    correctAnswers: 18,
    incorrectAnswers: 2,
  });
  assert.equal(updatedAdded.ok, true);
  if (updatedAdded.ok) {
    const stored = controller.getSnapshot().practiceRecords.find((r) => r.id === added.record.id);
    assert.deepEqual(updatedAdded.record, stored);
    assert.equal(stored?.title, 'Immediate Follow-up Updated');
    assert.equal(stored?.correctAnswers, 18);
  }

  // 4. Delete followed by update rejects without resurrecting the record
  controller.update((current) => ({
    ...current,
    practiceRecords: current.practiceRecords.filter((r) => r.id !== added.record.id),
  }));
  const snapAfterDelete = controller.getSnapshot();
  const updateDeleted = updatePractice(added.record.id, { title: 'Should Not Resurrect' });
  assert.equal(updateDeleted.ok, false);
  assert.strictEqual(controller.getSnapshot(), snapAfterDelete);
  assert.equal(
    controller.getSnapshot().practiceRecords.some((r) => r.id === added.record.id),
    false
  );

  // 5. Reset followed by update evaluates against reset state (pending with zero counts)
  controller.update((current) => ({
    ...current,
    practiceRecords: current.practiceRecords.map((p) => ({
      ...p,
      attemptedQuestions: 0,
      correctAnswers: 0,
      incorrectAnswers: 0,
      skippedQuestions: sanitizeFiniteIntRange(p.totalQuestions, 1, 1000, 10),
      status: 'pending' as const,
      completionDate: undefined,
      updatedAt: now,
    })),
  }));
  const snapAfterReset = controller.getSnapshot();
  const invalidAfterReset = updatePractice('prac_1', { attemptedQuestions: 5 });
  assert.equal(invalidAfterReset.ok, false);
  assert.strictEqual(controller.getSnapshot(), snapAfterReset);

  // Valid completion transition after reset succeeds
  const validCompleteAfterReset = updatePractice('prac_1', {
    status: 'completed',
    attemptedQuestions: 10,
    correctAnswers: 8,
    incorrectAnswers: 2,
    completionDate: now,
  });
  assert.equal(validCompleteAfterReset.ok, true);

  // 6. Backup import replacement followed by update evaluates against imported state
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const importedSource = createInitialSeedState('other_user');
  importedSource.practiceRecords = [
    {
      ...importedSource.practiceRecords[0],
      id: 'prac_imported_only',
      totalQuestions: 50,
      attemptedQuestions: 30,
      correctAnswers: 25,
      incorrectAnswers: 5,
      skippedQuestions: 20,
      status: 'completed',
    },
  ];
  const importRes = importBackupForSession({
    jsonText: JSON.stringify(importedSource),
    activeUid: uid,
    prevState: controller.getSnapshot(),
    runtime,
    storage,
  });
  assert.equal(importRes.ok, true);
  if (!importRes.ok) return;
  controller.replace(importRes.workspace);

  assert.equal(updatePractice('prac_1', { title: 'Gone After Import' }).ok, false);
  const importedUpdate = updatePractice('prac_imported_only', { attemptedQuestions: 45 });
  assert.equal(importedUpdate.ok, true);
  if (importedUpdate.ok) {
    assert.equal(importedUpdate.record.skippedQuestions, 5);
  }

  // 6b. Cloud hydration replacement followed by update evaluates against hydrated state
  const sim = new RulesEnforcingSim();
  sim.currentAuth = { uid, emailVerified: true };
  const transport = sim.createTransport();
  const cloudWorkspace = createInitialSeedState(uid);
  cloudWorkspace.practiceRecords = [
    {
      ...cloudWorkspace.practiceRecords[0],
      id: 'prac_cloud_hydrated',
      totalQuestions: 15,
      attemptedQuestions: 10,
      correctAnswers: 9,
      incorrectAnswers: 1,
      skippedQuestions: 5,
      status: 'completed',
    },
  ];
  await syncWorkspaceToCloudCore(
    uid,
    cloudWorkspace,
    transport,
    createWorkspaceSyncRuntime().tracker,
    SIM_SENTINELS
  );
  const freshHydrate = await hydrateWorkspaceSession({
    uid,
    isOnline: true,
    currentState: controller.getSnapshot(),
    transport,
    runtime: createWorkspaceSyncRuntime(),
    sentinels: SIM_SENTINELS,
    storage: new InMemoryStorage(),
  });
  assert.equal(freshHydrate.status, 'synced');
  assert.ok(freshHydrate.workspace);
  controller.replace(freshHydrate.workspace!);

  assert.equal(updatePractice('prac_imported_only', { title: 'Gone After Hydrate' }).ok, false);
  assert.equal(updatePractice('prac_cloud_hydrated', { attemptedQuestions: 16 }).ok, false);
  assert.equal(updatePractice('prac_cloud_hydrated', { attemptedQuestions: 12 }).ok, true);

  // 14. Stale sync snapshot is invalidated immediately after a valid transition, not after rejected transition
  const syncSnapshot = controller.getSnapshot();
  const isSnapshotCurrent = () => controller.getSnapshot() === syncSnapshot;
  assert.equal(isSnapshotCurrent(), true);

  assert.equal(updatePractice('prac_cloud_hydrated', { attemptedQuestions: 99 }).ok, false);
  assert.equal(isSnapshotCurrent(), true);

  const postSyncMutation = updatePractice('prac_cloud_hydrated', { title: 'Edited During Sync' });
  assert.equal(postSyncMutation.ok, true);
  assert.equal(isSnapshotCurrent(), false);
  assert.equal(
    resolvePostSyncUiStatus({
      isCurrent: () => true,
      isSnapshotCurrent,
      hasPendingWork: () => false,
    }),
    'syncing'
  );
});

test('0.2B.5A: reconcileCalendarFilterState handles planner changes, deleted planners, subject scope, selectedTask, All Planners, and preserves viewMode/focusDate', () => {
  const base = createInitialSeedState('u_cal_reconcile');
  const p1 = { ...base.planners[0], id: 'p1', name: 'Planner 1' };
  const p2 = { ...base.planners[0], id: 'p2', name: 'Planner 2', isPrimary: false };
  const planners = [p1, p2];

  const subP1 = { ...base.subjects[0], id: 'sub_p1', plannerId: 'p1', name: 'Physics P1' };
  const subP2 = { ...base.subjects[0], id: 'sub_p2', plannerId: 'p2', name: 'Biology P2' };
  const subjects = [subP1, subP2];

  const taskP1 = makeCustomTask('u_cal_reconcile', 'task_p1', 'P1 Task', 'p1', '2026-12-03');
  taskP1.subjectId = 'sub_p1';
  const taskP2 = makeCustomTask('u_cal_reconcile', 'task_p2', 'P2 Task', 'p2', '2026-12-03');
  taskP2.subjectId = 'sub_p2';

  // 1. Valid already-reconciled state returns exact same object reference (no unnecessary state update)
  const validP1: CalendarFilterState = {
    activePlannerId: 'p1',
    plannerFilter: 'p1',
    subjectFilter: 'sub_p1',
    selectedTask: taskP1,
    viewMode: 'monthly',
    focusDate: '2026-12-15',
  };
  assert.strictEqual(
    reconcileCalendarFilterState(validP1, {
      nextActivePlannerId: 'p1',
      planners,
      subjects,
    }),
    validP1
  );

  // 2. Preserves intentional 'all' planner filter when no transition or deletion requires reconciliation
  const allPlannersState: CalendarFilterState = {
    activePlannerId: 'p1',
    plannerFilter: 'all',
    subjectFilter: 'sub_p2',
    selectedTask: taskP2,
    viewMode: 'daily',
    focusDate: '2026-12-10',
  };
  assert.strictEqual(
    reconcileCalendarFilterState(allPlannersState, {
      nextActivePlannerId: 'p1',
      planners,
      subjects,
    }),
    allPlannersState
  );

  // 3. Active planner changes from P1 to P2 -> resets plannerFilter to P2, subjectFilter to 'all', clears invalid P1 selectedTask, preserves viewMode & focusDate
  const afterSwitchToP2 = reconcileCalendarFilterState(validP1, {
    nextActivePlannerId: 'p2',
    planners,
    subjects,
  });
  assert.equal(afterSwitchToP2.activePlannerId, 'p2');
  assert.equal(afterSwitchToP2.plannerFilter, 'p2');
  assert.equal(afterSwitchToP2.subjectFilter, 'all');
  assert.equal(afterSwitchToP2.selectedTask, null);
  assert.equal(afterSwitchToP2.viewMode, 'monthly');
  assert.equal(afterSwitchToP2.focusDate, '2026-12-15');

  // 4. Active planner switch from 'all' still moves plannerFilter to the newly selected active planner
  const fromAllSwitch = reconcileCalendarFilterState(allPlannersState, {
    nextActivePlannerId: 'p2',
    planners,
    subjects,
  });
  assert.equal(fromAllSwitch.plannerFilter, 'p2');
  assert.equal(fromAllSwitch.subjectFilter, 'all');
  // taskP2 belongs to p2 & subjectFilter is 'all', so valid in-scope task stays valid
  assert.strictEqual(fromAllSwitch.selectedTask, taskP2);
  assert.equal(fromAllSwitch.viewMode, 'daily');
  assert.equal(fromAllSwitch.focusDate, '2026-12-10');

  // 5. Deleted/missing planner referenced by plannerFilter falls back to current activePlanner.id
  const viewingDeletedP2: CalendarFilterState = {
    activePlannerId: 'p1',
    plannerFilter: 'p2',
    subjectFilter: 'sub_p2',
    selectedTask: taskP2,
    viewMode: 'weekly',
    focusDate: '2026-12-20',
  };
  const recoveredDeleted = reconcileCalendarFilterState(viewingDeletedP2, {
    nextActivePlannerId: 'p1',
    planners: [p1],
    subjects: [subP1],
  });
  assert.equal(recoveredDeleted.plannerFilter, 'p1');
  assert.equal(recoveredDeleted.subjectFilter, 'all');
  assert.equal(recoveredDeleted.selectedTask, null);
  assert.equal(recoveredDeleted.viewMode, 'weekly');
  assert.equal(recoveredDeleted.focusDate, '2026-12-20');

  // 6. Subject belonging to another planner resets subjectFilter to 'all' and clears out-of-scope selectedTask
  const foreignSubjectState: CalendarFilterState = {
    activePlannerId: 'p1',
    plannerFilter: 'p1',
    subjectFilter: 'sub_p2',
    selectedTask: taskP2,
    viewMode: 'monthly',
    focusDate: '2026-12-25',
  };
  const sanitizedForeignSub = reconcileCalendarFilterState(foreignSubjectState, {
    nextActivePlannerId: 'p1',
    planners,
    subjects,
  });
  assert.equal(sanitizedForeignSub.plannerFilter, 'p1');
  assert.equal(sanitizedForeignSub.subjectFilter, 'all');
  assert.equal(sanitizedForeignSub.selectedTask, null);
  assert.equal(sanitizedForeignSub.viewMode, 'monthly');
  assert.equal(sanitizedForeignSub.focusDate, '2026-12-25');

  // 7. selectedTask outside subjectFilter scope clears even within the same planner
  const sub2P1 = { ...base.subjects[0], id: 'sub2_p1', plannerId: 'p1', name: 'Chem P1' };
  const wrongSubjectTask: CalendarFilterState = {
    activePlannerId: 'p1',
    plannerFilter: 'p1',
    subjectFilter: 'sub2_p1',
    selectedTask: taskP1,
    viewMode: 'daily',
    focusDate: '2026-12-03',
  };
  const clearedTaskOnly = reconcileCalendarFilterState(wrongSubjectTask, {
    nextActivePlannerId: 'p1',
    planners,
    subjects: [subP1, sub2P1, subP2],
  });
  assert.equal(clearedTaskOnly.plannerFilter, 'p1');
  assert.equal(clearedTaskOnly.subjectFilter, 'sub2_p1');
  assert.equal(clearedTaskOnly.selectedTask, null);
  assert.equal(clearedTaskOnly.viewMode, 'daily');
  assert.equal(clearedTaskOnly.focusDate, '2026-12-03');

  // 8. P3-01: Empty planners / subjects lists clear stale selections cleanly
  const emptyListsRecovered = reconcileCalendarFilterState(validP1, {
    nextActivePlannerId: 'p1',
    planners: [],
    subjects: [],
  });
  assert.equal(emptyListsRecovered.plannerFilter, 'p1');
  assert.equal(emptyListsRecovered.subjectFilter, 'all');
  assert.equal(emptyListsRecovered.selectedTask, null);
  assert.equal(emptyListsRecovered.viewMode, 'monthly');
  assert.equal(emptyListsRecovered.focusDate, '2026-12-15');

  // 9. P3-01: selectedTask from deleted planner is cleared even when plannerFilter === 'all'
  const deletedPlannerTaskState: CalendarFilterState = {
    activePlannerId: 'p1',
    plannerFilter: 'all',
    subjectFilter: 'all',
    selectedTask: taskP2,
    viewMode: 'weekly',
    focusDate: '2026-12-18',
  };
  const clearedDeletedTask = reconcileCalendarFilterState(deletedPlannerTaskState, {
    nextActivePlannerId: 'p1',
    planners: [p1],
    subjects: [subP1],
  });
  assert.equal(clearedDeletedTask.plannerFilter, 'all');
  assert.equal(clearedDeletedTask.selectedTask, null);
  assert.equal(clearedDeletedTask.viewMode, 'weekly');
  assert.equal(clearedDeletedTask.focusDate, '2026-12-18');

  // 10. P3-01: Sequential P1 -> P2 -> P1 transitions do not resurrect stale P1 subject or task state
  const stepToP2 = reconcileCalendarFilterState(validP1, {
    nextActivePlannerId: 'p2',
    planners,
    subjects,
  });
  const stepBackToP1 = reconcileCalendarFilterState(stepToP2, {
    nextActivePlannerId: 'p1',
    planners,
    subjects,
  });
  assert.equal(stepBackToP1.activePlannerId, 'p1');
  assert.equal(stepBackToP1.plannerFilter, 'p1');
  assert.equal(stepBackToP1.subjectFilter, 'all');
  assert.equal(stepBackToP1.selectedTask, null);
  assert.equal(stepBackToP1.viewMode, 'monthly');
  assert.equal(stepBackToP1.focusDate, '2026-12-15');

  // 11. P3-02: Orphaned subject (plannerId not in planners) resets under plannerFilter === 'all'
  // while valid subject whose planner exists stays selected.
  const orphanedSubject = { ...subP2, id: 'sub_orphan', plannerId: 'deleted_planner' };
  const orphanedUnderAll: CalendarFilterState = {
    activePlannerId: 'p1',
    plannerFilter: 'all',
    subjectFilter: 'sub_orphan',
    selectedTask: null,
    viewMode: 'daily',
    focusDate: '2026-12-12',
  };
  const afterOrphanClean = reconcileCalendarFilterState(orphanedUnderAll, {
    nextActivePlannerId: 'p1',
    planners: [p1, p2],
    subjects: [subP1, subP2, orphanedSubject],
  });
  assert.equal(afterOrphanClean.plannerFilter, 'all');
  assert.equal(afterOrphanClean.subjectFilter, 'all');
  assert.equal(afterOrphanClean.viewMode, 'daily');
  assert.equal(afterOrphanClean.focusDate, '2026-12-12');

  const validUnderAll: CalendarFilterState = {
    activePlannerId: 'p1',
    plannerFilter: 'all',
    subjectFilter: 'sub_p2',
    selectedTask: taskP2,
    viewMode: 'daily',
    focusDate: '2026-12-12',
  };
  assert.strictEqual(
    reconcileCalendarFilterState(validUnderAll, {
      nextActivePlannerId: 'p1',
      planners: [p1, p2],
      subjects: [subP1, subP2, orphanedSubject],
    }),
    validUnderAll
  );
});

function buildTwoPlannerWorkspace(): {
  ws: StudyWorkspaceState;
  p1Id: string;
  p2Id: string;
  examP1Id: string;
  examP2Id: string;
  subP1Id: string;
  subP1bId: string;
  subP2Id: string;
  chP1Id: string;
  chP1bId: string;
  chP2Id: string;
  lecP1Id: string;
  lecP2Id: string;
  taskP1Id: string;
  taskP2Id: string;
  testP1Id: string;
} {
  const ws = createInitialSeedState('u_c03');
  const p1 = { ...ws.planners[0], id: 'p1', name: 'Planner One', isPrimary: true };
  const p2 = { ...ws.planners[0], id: 'p2', name: 'Planner Two', isPrimary: false };
  ws.planners = [p1, p2];
  ws.profile = { ...ws.profile, activePlannerId: p1.id };

  const examP1 = { ...ws.examProfiles[0], id: 'exam_p1', plannerId: p1.id, name: 'JEE P1' };
  const examP2 = { ...ws.examProfiles[0], id: 'exam_p2', plannerId: p2.id, name: 'NEET P2' };
  ws.examProfiles = [examP1, examP2];

  const subP1 = { ...ws.subjects[0], id: 'sub_p1', plannerId: p1.id, name: 'Math P1', examProfileIds: [examP1.id] };
  const subP1b = { ...ws.subjects[0], id: 'sub_p1b', plannerId: p1.id, name: 'Physics P1', examProfileIds: [examP1.id] };
  const subP2 = { ...ws.subjects[0], id: 'sub_p2', plannerId: p2.id, name: 'Biology P2', examProfileIds: [examP2.id] };
  ws.subjects = [subP1, subP1b, subP2];

  const chP1 = { ...ws.chapters[0], id: 'ch_p1', plannerId: p1.id, subjectId: subP1.id, title: 'Calculus P1', prerequisiteIds: [] };
  const chP1b = { ...ws.chapters[0], id: 'ch_p1b', plannerId: p1.id, subjectId: subP1b.id, title: 'Optics P1', prerequisiteIds: [] };
  const chP2 = { ...ws.chapters[0], id: 'ch_p2', plannerId: p2.id, subjectId: subP2.id, title: 'Genetics P2', prerequisiteIds: [] };
  ws.chapters = [chP1, chP1b, chP2];

  const lecP1 = { ...ws.lectures[0], id: 'lec_p1', plannerId: p1.id, subjectId: subP1.id, chapterId: chP1.id, title: 'Limits L1' };
  const lecP2 = { ...ws.lectures[0], id: 'lec_p2', plannerId: p2.id, subjectId: subP2.id, chapterId: chP2.id, title: 'DNA L1' };
  ws.lectures = [lecP1, lecP2];

  const taskP1 = makeCustomTask('u_c03', 'task_p1', 'P1 Overdue Task', p1.id, '2026-12-01');
  taskP1.subjectId = subP1.id;
  taskP1.chapterId = chP1.id;
  taskP1.lectureId = lecP1.id;
  const taskP2 = makeCustomTask('u_c03', 'task_p2', 'P2 Overdue Task', p2.id, '2026-12-01');
  taskP2.subjectId = subP2.id;
  taskP2.chapterId = chP2.id;
  taskP2.lectureId = lecP2.id;
  ws.tasks = [taskP1, taskP2];
  ws.taskHistory = [];
  ws.revisionRecords = [];

  const testP1 = {
    ...ws.tests[0],
    id: 'test_p1',
    plannerId: p1.id,
    examProfileId: examP1.id,
    subjectIds: [subP1.id],
    chapterIds: [chP1.id],
    auditHistory: [{ id: 'aud_init', editedAt: '2026-12-01T00:00:00.000Z', summary: 'Initial' }],
  };
  ws.tests = [testP1];

  return {
    ws,
    p1Id: p1.id,
    p2Id: p2.id,
    examP1Id: examP1.id,
    examP2Id: examP2.id,
    subP1Id: subP1.id,
    subP1bId: subP1b.id,
    subP2Id: subP2.id,
    chP1Id: chP1.id,
    chP1bId: chP1b.id,
    chP2Id: chP2.id,
    lecP1Id: lecP1.id,
    lecP2Id: lecP2.id,
    taskP1Id: taskP1.id,
    taskP2Id: taskP2.id,
    testP1Id: testP1.id,
  };
}

test('0.2B.5B: mutation helpers enforce planner ownership, atomicity, and immutable fields without partial mutations', () => {
  const ctx = buildTwoPlannerWorkspace();
  const { ws, p1Id, p2Id, examP1Id, examP2Id, subP1Id, subP1bId, subP2Id, chP1Id, chP1bId, chP2Id, lecP1Id, lecP2Id, testP1Id } = ctx;
  const now = '2026-12-04';
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_t_${++seq}`;

  // ExamProfile
  assert.strictEqual(
    addExamProfileToWorkspace(
      ws,
      { plannerId: 'missing', name: 'Bad', category: 'Entrance', examType: 'JEE', targetDate: '2027-01-01', targetYear: 2027, priority: 'primary', status: 'active' },
      { id: 'e_bad', now }
    ),
    ws
  );
  const addedExamWs = addExamProfileToWorkspace(
    ws,
    { plannerId: p1Id, name: 'Valid Exam', category: 'Entrance', examType: 'JEE', targetDate: '2027-01-01', targetYear: 2027, priority: 'primary', status: 'active' },
    { id: 'e_ok', now }
  );
  assert.equal(addedExamWs.examProfiles.length, ws.examProfiles.length + 1);
  assert.strictEqual(updateExamProfileInWorkspace(ws, examP1Id, { plannerId: p2Id }, now), ws);
  const updatedExam = updateExamProfileInWorkspace(ws, examP1Id, { id: 'hacked', userId: 'hacked', createdAt: '1999-01-01', name: 'Renamed Exam' }, now);
  const examAfter = updatedExam.examProfiles.find((e) => e.id === examP1Id)!;
  assert.equal(examAfter.userId, 'u_c03');
  assert.equal(examAfter.plannerId, p1Id);
  assert.equal(examAfter.name, 'Renamed Exam');

  // Subject
  const badSub = addSubjectToWorkspace(
    ws,
    { plannerId: p1Id, name: 'Foreign Exam Sub', category: 'Core', examProfileIds: [examP2Id], priority: 'high', targetCompletionDate: '', estimatedHours: 10, color: '#000', notes: '' },
    { id: 's_bad', now }
  );
  assert.equal(badSub.ok, false);
  assert.strictEqual(badSub.nextState, ws);
  const okSub = addSubjectToWorkspace(
    ws,
    { plannerId: p1Id, name: 'Good Sub', category: 'Core', examProfileIds: [examP1Id, examP1Id], priority: 'high', targetCompletionDate: '', estimatedHours: 10, color: '#000', notes: '' },
    { id: 's_ok', now }
  );
  assert.equal(okSub.ok, true);
  assert.deepEqual(okSub.nextState.subjects.find((s) => s.id === 's_ok')?.examProfileIds, [examP1Id]);
  assert.strictEqual(updateSubjectInWorkspace(ws, subP1Id, { plannerId: p2Id }, now), ws);
  assert.strictEqual(updateSubjectInWorkspace(ws, subP1Id, { examProfileIds: [examP2Id] }, now), ws);

  // Chapter
  const badChSub = addChapterToWorkspace(
    ws,
    { plannerId: p1Id, subjectId: subP2Id, title: 'Foreign Sub', status: 'not_started', difficulty: 'medium', priority: 'high', estimatedHours: 5, prerequisiteIds: [], subtopics: [], progress: { lectures: 0, notes: 0, practice: 0, pyq: 0, revision: 0 }, applicableComponents: { lectures: true, notes: true, practice: true, pyq: true, revision: true } },
    { id: 'c_bad1', now }
  );
  assert.equal(badChSub.ok, false);
  assert.strictEqual(badChSub.nextState, ws);
  const badChPrereq = addChapterToWorkspace(
    ws,
    { plannerId: p1Id, subjectId: subP1Id, title: 'Foreign Prereq', status: 'not_started', difficulty: 'medium', priority: 'high', estimatedHours: 5, prerequisiteIds: [chP2Id], subtopics: [], progress: { lectures: 0, notes: 0, practice: 0, pyq: 0, revision: 0 }, applicableComponents: { lectures: true, notes: true, practice: true, pyq: true, revision: true } },
    { id: 'c_bad2', now }
  );
  assert.equal(badChPrereq.ok, false);
  assert.strictEqual(badChPrereq.nextState, ws);
  const okCh = addChapterToWorkspace(
    ws,
    { plannerId: p1Id, subjectId: subP1Id, title: 'Valid Ch', status: 'not_started', difficulty: 'medium', priority: 'high', estimatedHours: 5, prerequisiteIds: [chP1Id, chP1bId, chP1Id], subtopics: [], progress: { lectures: 0, notes: 0, practice: 0, pyq: 0, revision: 0 }, applicableComponents: { lectures: true, notes: true, practice: true, pyq: true, revision: true } },
    { id: 'c_ok', now }
  );
  assert.equal(okCh.ok, true);
  assert.deepEqual(okCh.nextState.chapters.find((c) => c.id === 'c_ok')?.prerequisiteIds, [chP1Id, chP1bId]);
  assert.strictEqual(updateChapterInWorkspace(ws, chP1Id, { plannerId: p2Id }, now), ws);
  assert.strictEqual(updateChapterInWorkspace(ws, chP1Id, { subjectId: subP2Id }, now), ws);
  assert.strictEqual(updateChapterInWorkspace(ws, chP1Id, { prerequisiteIds: [chP1Id] }, now), ws);
  assert.strictEqual(updateChapterInWorkspace(ws, chP1Id, { prerequisiteIds: [chP2Id] }, now), ws);

  // importSyllabusTemplate rejects missing planner
  const badImport = importSyllabusTemplateToWorkspace(ws, 'jee_main', 'missing_planner', now, nextId);
  assert.strictEqual(badImport.nextState, ws);
  assert.deepEqual(badImport.result, { subjectsAdded: 0, chaptersAdded: 0 });

  // Lecture & atomic bulkImportLectures
  const baseLec = {
    title: 'New Lec',
    teacherName: 'T',
    url: '',
    durationMinutes: 60,
    playbackSpeed: 1,
    notesMinutes: 10,
    watchedMinutes: 0,
    resumePositionMinutes: 0,
    scheduledDate: now,
    priority: 'medium' as const,
    status: 'not_started' as const,
  };
  const badLec = addLectureToWorkspace(ws, { ...baseLec, plannerId: p1Id, subjectId: subP1Id, chapterId: chP1bId }, { id: 'l_bad', now });
  assert.equal(badLec.ok, false);
  assert.strictEqual(badLec.nextState, ws);
  const okLec = addLectureToWorkspace(ws, { ...baseLec, plannerId: p1Id, subjectId: subP1Id, chapterId: chP1Id }, { id: 'l_ok', now });
  assert.equal(okLec.ok, true);
  const atomicBulk = bulkImportLecturesToWorkspace(
    ws,
    [
      { ...baseLec, plannerId: p1Id, subjectId: subP1Id, chapterId: chP1Id, title: 'Valid 1' },
      { ...baseLec, plannerId: p1Id, subjectId: subP2Id, chapterId: chP2Id, title: 'Foreign 2' },
    ],
    now,
    nextId
  );
  assert.equal(atomicBulk.result, 0);
  assert.strictEqual(atomicBulk.nextState, ws);
  assert.strictEqual(updateLectureInWorkspace(ws, lecP1Id, { plannerId: p2Id }, now), ws);
  assert.strictEqual(updateLectureInWorkspace(ws, lecP1Id, { chapterId: chP1bId }, now), ws);

  // StudyTask (no orphan taskHistory on rejection)
  const badTask = addTaskToWorkspace(
    ws,
    { plannerId: p1Id, subjectId: subP1Id, chapterId: chP1Id, lectureId: lecP2Id, title: 'Bad Task', taskType: 'lecture', date: now, originalDate: now, estimatedMinutes: 45, actualMinutes: 0, priority: 'high', status: 'pending', sequence: 0 },
    { id: 't_bad', histId: 'h_bad', now }
  );
  assert.equal(badTask.ok, false);
  assert.strictEqual(badTask.nextState, ws);
  assert.equal(badTask.nextState.taskHistory.length, 0);
  const okTask = addTaskToWorkspace(
    ws,
    { plannerId: p1Id, subjectId: subP1Id, chapterId: chP1Id, lectureId: lecP1Id, title: 'Good Task', taskType: 'lecture', date: now, originalDate: now, estimatedMinutes: 45, actualMinutes: 0, priority: 'high', status: 'pending', sequence: 0 },
    { id: 't_ok', histId: 'h_ok', now, timestamp: '2026-12-04T00:00:00.000Z' }
  );
  assert.equal(okTask.ok, true);
  assert.equal(okTask.nextState.taskHistory.length, 1);
  assert.strictEqual(updateTaskInWorkspace(ws, 'task_p1', { plannerId: p2Id }, now), ws);
  assert.strictEqual(updateTaskInWorkspace(ws, 'task_p1', { subjectId: subP1bId }, now), ws);
  assert.strictEqual(updateTaskInWorkspace(ws, 'task_p1', { lectureId: lecP2Id }, now), ws);

  // TestRecord (including auditHistory overwrite protection)
  const badTest = addTestRecordToWorkspace(
    ws,
    { plannerId: p1Id, examProfileId: examP2Id, title: 'Foreign Exam', subjectIds: [subP1Id], chapterIds: [], testDate: now, durationMinutes: 180, maxMarks: 100, obtainedMarks: 50, correctCount: 10, incorrectCount: 2, unattemptedCount: 0, analysisNotes: '', status: 'completed' },
    { id: 'tst_bad', auditId: 'aud_bad', now }
  );
  assert.equal(badTest.ok, false);
  assert.strictEqual(badTest.nextState, ws);
  const okTest = addTestRecordToWorkspace(
    ws,
    { plannerId: p1Id, examProfileId: examP1Id, title: 'Valid Test', subjectIds: [subP1Id, subP1Id], chapterIds: [chP1Id, chP1Id], testDate: now, durationMinutes: 180, maxMarks: 100, obtainedMarks: 75, correctCount: 15, incorrectCount: 3, unattemptedCount: 2, analysisNotes: '', status: 'completed' },
    { id: 'tst_ok', auditId: 'aud_ok', now, timestamp: '2026-12-04T00:00:00.000Z' }
  );
  assert.equal(okTest.ok, true);
  const createdTest = okTest.nextState.tests.find((t) => t.id === 'tst_ok')!;
  assert.deepEqual(createdTest.subjectIds, [subP1Id]);
  assert.deepEqual(createdTest.chapterIds, [chP1Id]);
  assert.strictEqual(updateTestRecordInWorkspace(ws, testP1Id, { plannerId: p2Id }, { auditId: 'a1', now }), ws);
  assert.strictEqual(updateTestRecordInWorkspace(ws, testP1Id, { subjectIds: [subP2Id] }, { auditId: 'a2', now }), ws);
  assert.strictEqual(updateTestRecordInWorkspace(ws, testP1Id, { chapterIds: [chP2Id] }, { auditId: 'a3', now }), ws);
  const testWithAttemptedAuditWipe = updateTestRecordInWorkspace(
    ws,
    testP1Id,
    { id: 'hacked', userId: 'hacked', auditHistory: [], obtainedMarks: 95 },
    { auditId: 'aud_new', now, timestamp: '2026-12-04T01:00:00.000Z' }
  );
  const testAfter = testWithAttemptedAuditWipe.tests.find((t) => t.id === testP1Id)!;
  assert.equal(testAfter.id, testP1Id);
  assert.equal(testAfter.userId, 'u_c03');
  assert.equal(testAfter.auditHistory.length, 2);
  assert.equal(testAfter.auditHistory[0].id, 'aud_new');
  assert.equal(testAfter.auditHistory[1].id, 'aud_init');

  // RevisionRecord
  const badRev = addRevisionRecordToWorkspace(
    ws,
    { plannerId: p1Id, subjectId: subP1Id, chapterId: chP2Id, topicTitle: 'Cross-planner Rev', cycleNumber: 1, intervalDays: 1, dueDate: now, status: 'pending' },
    { id: 'rev_bad', now }
  );
  assert.equal(badRev.ok, false);
  assert.strictEqual(badRev.nextState, ws);
  const okRev = addRevisionRecordToWorkspace(
    ws,
    { plannerId: p1Id, subjectId: subP1Id, chapterId: chP1Id, topicTitle: 'Valid Rev', cycleNumber: 1, intervalDays: 1, dueDate: now, status: 'pending' },
    { id: 'rev_ok', now }
  );
  assert.equal(okRev.ok, true);
});

test('0.2B.5B: applyBacklogRecoveryToWorkspace and generateChapterRevisionsInWorkspace enforce atomic planner ownership', () => {
  const { ws, p1Id, p2Id, subP2Id, chP1Id, chP2Id, taskP1Id, taskP2Id } = buildTwoPlannerWorkspace();
  const snapshot = structuredClone(ws);
  const now = '2026-12-04';
  let histSeq = 0;
  const makeHist = () => `hist_rec_${++histSeq}`;

  // 1. Foreign OwnedRecoveryPreview rejected
  const foreignOwned: OwnedRecoveryPreview = {
    plannerId: p1Id,
    preview: {
      mode: 'balanced',
      totalBacklogMinutes: 45,
      recoveredTasks: [{ taskId: taskP1Id, title: 'P1 Task', fromDate: '2026-12-01', toDate: '2026-12-05', estimatedMinutes: 45 }],
      unfitTasks: [],
      dailyAdditions: { '2026-12-05': 45 },
    },
  };
  assert.strictEqual(
    applyBacklogRecoveryToWorkspace(ws, foreignOwned, p2Id, now, makeHist),
    ws
  );

  // 2. Mixed valid + foreign task batch rejected atomically (zero partial mutation, zero history)
  const mixedBatch: OwnedRecoveryPreview = {
    plannerId: p1Id,
    preview: {
      mode: 'balanced',
      totalBacklogMinutes: 90,
      recoveredTasks: [
        { taskId: taskP1Id, title: 'P1 Task', fromDate: '2026-12-01', toDate: '2026-12-05', estimatedMinutes: 45 },
        { taskId: taskP2Id, title: 'P2 Task', fromDate: '2026-12-01', toDate: '2026-12-06', estimatedMinutes: 45 },
      ],
      unfitTasks: [],
      dailyAdditions: { '2026-12-05': 45, '2026-12-06': 45 },
    },
  };
  assert.strictEqual(
    applyBacklogRecoveryToWorkspace(ws, mixedBatch, p1Id, now, makeHist),
    ws
  );

  // 3. Missing task ID rejected
  const missingTaskBatch: OwnedRecoveryPreview = {
    plannerId: p1Id,
    preview: {
      mode: 'gentle',
      totalBacklogMinutes: 30,
      recoveredTasks: [{ taskId: 'missing_task', title: 'Missing', fromDate: '2026-12-01', toDate: '2026-12-05', estimatedMinutes: 30 }],
      unfitTasks: [],
      dailyAdditions: { '2026-12-05': 30 },
    },
  };
  assert.strictEqual(
    applyBacklogRecoveryToWorkspace(ws, missingTaskBatch, p1Id, now, makeHist),
    ws
  );

  // 4. Non-existent expectedPlannerId rejected
  assert.strictEqual(
    applyBacklogRecoveryToWorkspace(ws, foreignOwned, 'missing_planner', now, makeHist),
    ws
  );
  assert.deepEqual(ws, snapshot);

  // 5. Valid same-planner recovery succeeds and creates history entry for expected planner
  const recoveredWs = applyBacklogRecoveryToWorkspace(
    ws,
    foreignOwned,
    p1Id,
    now,
    makeHist,
    '2026-12-04T10:00:00.000Z'
  );
  assert.equal(recoveredWs.tasks.find((t) => t.id === taskP1Id)?.date, '2026-12-05');
  assert.equal(recoveredWs.tasks.find((t) => t.id === taskP2Id)?.date, '2026-12-01');
  assert.equal(recoveredWs.taskHistory.length, 1);
  assert.equal(recoveredWs.taskHistory[0].plannerId, p1Id);
  assert.equal(recoveredWs.taskHistory[0].action, 'recovered');

  // 6. generateChapterRevisionsInWorkspace rejects foreign chapter, missing chapter, and foreign subject on chapter
  assert.strictEqual(
    generateChapterRevisionsInWorkspace(ws, { chapterId: chP2Id, expectedPlannerId: p1Id, baseDate: now }).nextState,
    ws
  );
  assert.strictEqual(
    generateChapterRevisionsInWorkspace(ws, { chapterId: 'missing_ch', expectedPlannerId: p1Id, baseDate: now }).nextState,
    ws
  );
  const corruptSubjectChapterWs: StudyWorkspaceState = {
    ...ws,
    chapters: ws.chapters.map((c) => (c.id === chP1Id ? { ...c, subjectId: subP2Id } : c)),
  };
  assert.strictEqual(
    generateChapterRevisionsInWorkspace(corruptSubjectChapterWs, { chapterId: chP1Id, expectedPlannerId: p1Id, baseDate: now }).nextState,
    corruptSubjectChapterWs
  );

  // 7. Valid same-planner chapter revision generation creates planner-scoped records
  const genRes = generateChapterRevisionsInWorkspace(ws, { chapterId: chP1Id, expectedPlannerId: p1Id, baseDate: now });
  assert.ok(genRes.result > 0);
  assert.ok(genRes.nextState.revisionRecords.every((r) => r.plannerId === p1Id && r.chapterId === chP1Id));
});

// ============================================================================
// Task 0.2B.6 / F-01: Atomic Lecture / StudyTask Synchronization Regression Suite
// ============================================================================

const ALL_TASK_STATUSES: readonly TaskStatus[] = [
  'pending',
  'in_progress',
  'completed',
  'skipped',
  'deferred',
];
const ALL_LECTURE_STATUSES: readonly LectureStatus[] = [
  'not_started',
  'in_progress',
  'completed',
  'skipped',
];

function makeLinkedTask(
  userId: string,
  id: string,
  plannerId: string,
  subjectId: string,
  chapterId: string,
  lectureId: string | undefined,
  status: TaskStatus,
  overrides: Partial<StudyTask> = {}
): StudyTask {
  const base = makeCustomTask(userId, id, `Task ${id}`, plannerId, overrides.date ?? '2026-12-10');
  return {
    ...base,
    subjectId,
    chapterId,
    lectureId,
    status,
    estimatedMinutes: overrides.estimatedMinutes ?? 60,
    actualMinutes: overrides.actualMinutes ?? (status === 'completed' ? 60 : 0),
    skipReason: overrides.skipReason ?? (status === 'skipped' ? 'Prior skip reason' : undefined),
    sequence: overrides.sequence ?? 0,
    ...overrides,
  };
}

function enumerateTaskStatusSubsets(): TaskStatus[][] {
  const subsets: TaskStatus[][] = [];
  for (let mask = 0; mask < (1 << ALL_TASK_STATUSES.length); mask++) {
    const subset: TaskStatus[] = [];
    for (let bit = 0; bit < ALL_TASK_STATUSES.length; bit++) {
      if (mask & (1 << bit)) subset.push(ALL_TASK_STATUSES[bit]);
    }
    subsets.push(subset);
  }
  return subsets;
}

function expectedDerivedLectureStatus(statuses: readonly TaskStatus[]): LectureStatus | null {
  if (statuses.length === 0) return null;
  const has = (st: TaskStatus) => statuses.includes(st);
  if (statuses.every((st) => st === 'skipped')) return 'skipped';
  if (has('in_progress')) return 'in_progress';
  if (has('completed') && !has('pending') && !has('deferred')) return 'completed';
  if (has('completed')) return 'in_progress';
  return 'not_started';
}

test('0.2B.6: cmpCodeUnitAsc, clampText, and allocateUniqueHistoryId enforce bounds and uniqueness', () => {
  assert.equal(cmpCodeUnitAsc('a', 'b'), -1);
  assert.equal(cmpCodeUnitAsc('b', 'a'), 1);
  assert.equal(cmpCodeUnitAsc('Z', 'a'), -1);
  assert.equal(cmpCodeUnitAsc('same', 'same'), 0);

  assert.equal(clampText('short', 10), 'short');
  assert.equal(clampText('x'.repeat(350), 300).length, 300);

  const used = new Set<string>(['dup_id', 'dup_id_1']);
  const counter = { value: 0 };
  assert.equal(allocateUniqueHistoryId(() => 'dup_id', used, counter), 'dup_id_2');
  assert.equal(allocateUniqueHistoryId(() => 'dup_id', used, counter), 'dup_id_3');
  assert.equal(allocateUniqueHistoryId(() => '   ', used, counter), 'hist');
  assert.equal(allocateUniqueHistoryId(() => '   ', used, counter), 'hist_4');

  const longBase = 'h'.repeat(200);
  const id1 = allocateUniqueHistoryId(() => longBase, used, counter);
  const id2 = allocateUniqueHistoryId(() => longBase, used, counter);
  const id3 = allocateUniqueHistoryId(() => longBase, used, counter);
  assert.equal(id1.length, 128);
  assert.equal(id2.length, 128);
  assert.equal(id3.length, 128);
  assert.equal(new Set([id1, id2, id3]).size, 3);
});

test('0.2B.6: deriveLectureStatusFromLinkedTasks matches specification across all 32 status subsets', () => {
  const ctx = buildTwoPlannerWorkspace();
  const subsets = enumerateTaskStatusSubsets();
  assert.equal(subsets.length, 32);

  for (const subset of subsets) {
    const tasks = subset.map((st, idx) =>
      makeLinkedTask('u_c03', `t_${idx}`, ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, st)
    );
    const actual = deriveLectureStatusFromLinkedTasks(tasks);
    const expected = expectedDerivedLectureStatus(subset);
    assert.equal(actual, expected, `Subset [${subset.join(', ')}] expected ${expected}, got ${actual}`);
  }

  // Multiplicity sanity checks
  assert.equal(
    deriveLectureStatusFromLinkedTasks([
      makeLinkedTask('u_c03', 'a', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'completed'),
      makeLinkedTask('u_c03', 'b', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'skipped'),
      makeLinkedTask('u_c03', 'c', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'skipped'),
    ]),
    'completed'
  );
  assert.equal(
    deriveLectureStatusFromLinkedTasks([
      makeLinkedTask('u_c03', 'a', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'deferred'),
      makeLinkedTask('u_c03', 'b', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'skipped'),
    ]),
    'not_started'
  );
});

test('0.2B.6: unified Lecture->Task policy achieves fixed point across all 124 non-empty (target, subset) pairs', () => {
  const nonEmptySubsets = enumerateTaskStatusSubsets().filter((s) => s.length > 0);
  assert.equal(nonEmptySubsets.length, 31);

  let checkedPairs = 0;
  for (const targetStatus of ALL_LECTURE_STATUSES) {
    for (const subset of nonEmptySubsets) {
      const ctx = buildTwoPlannerWorkspace();
      // Start from a status distinct from targetStatus so statusChanged is always true
      const startStatus: LectureStatus = targetStatus === 'not_started' ? 'completed' : 'not_started';
      ctx.ws.lectures = ctx.ws.lectures.map((l) =>
        l.id === ctx.lecP1Id
          ? { ...l, status: startStatus, durationMinutes: 60, watchedMinutes: 30, resumePositionMinutes: 30 }
          : l
      );
      const linked = subset.map((st, idx) =>
        makeLinkedTask('u_c03', `lt_${idx}`, ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, st, {
          date: `2026-12-${String(10 + idx).padStart(2, '0')}`,
          sequence: idx,
        })
      );
      const unrelatedP2Task = ctx.ws.tasks.find((t) => t.id === ctx.taskP2Id)!;
      ctx.ws.tasks = [...linked, unrelatedP2Task];
      ctx.ws.taskHistory = [];

      const next = updateLectureInWorkspace(
        ctx.ws,
        ctx.lecP1Id,
        { status: targetStatus },
        '2026-12-20',
        { createHistId: () => 'fp_hist', timestamp: '2026-12-20T08:00:00.000Z' }
      );
      const nextLec = next.lectures.find((l) => l.id === ctx.lecP1Id)!;
      const nextLinked = next.tasks.filter(
        (t) => t.plannerId === ctx.p1Id && t.lectureId === ctx.lecP1Id
      );
      assert.equal(nextLec.status, targetStatus);
      assert.equal(
        deriveLectureStatusFromLinkedTasks(nextLinked),
        nextLec.status,
        `Fixed-point violation for target=${targetStatus}, subset=[${subset.join(', ')}], got nextLinked=[${nextLinked.map((t) => t.status).join(', ')}]`
      );
      // Verify unique history IDs <= 128 and reason <= 300
      const histIds = next.taskHistory.map((h) => h.id);
      assert.equal(new Set(histIds).size, histIds.length);
      for (const h of next.taskHistory) {
        assert.ok(h.id.length <= 128);
        assert.ok((h.reason ?? '').length <= 300);
        assert.equal(h.plannerId, ctx.p1Id);
      }
      // Verify re-running reconciliation is a pure no-op
      assert.strictEqual(
        reconcileLecturesForIds(next, next.tasks, [ctx.lecP1Id], '2026-12-21', 'task_sync'),
        next.lectures
      );
      // Verify P2 task remained untouched
      assert.deepEqual(
        next.tasks.find((t) => t.id === ctx.taskP2Id),
        unrelatedP2Task
      );
      checkedPairs++;
    }
  }
  assert.equal(checkedPairs, 124);

  // Empty linked set preserves target lecture status and emits zero history
  const emptyCtx = buildTwoPlannerWorkspace();
  emptyCtx.ws.tasks = emptyCtx.ws.tasks.filter((t) => t.lectureId !== emptyCtx.lecP1Id);
  const emptyNext = updateLectureInWorkspace(
    emptyCtx.ws,
    emptyCtx.lecP1Id,
    { status: 'skipped' },
    '2026-12-20'
  );
  assert.equal(emptyNext.lectures.find((l) => l.id === emptyCtx.lecP1Id)?.status, 'skipped');
  assert.equal(emptyNext.taskHistory.length, 0);
});

test('0.2B.6: FIX2/FINALIZATION counterexamples and durationMinutes=1 reopen clamp', () => {
  const setup = (lecStatus: LectureStatus, taskStatuses: TaskStatus[], durationMinutes = 60) => {
    const ctx = buildTwoPlannerWorkspace();
    ctx.ws.lectures = ctx.ws.lectures.map((l) =>
      l.id === ctx.lecP1Id
        ? {
            ...l,
            status: lecStatus,
            durationMinutes,
            watchedMinutes: lecStatus === 'completed' ? durationMinutes : 20,
            resumePositionMinutes: lecStatus === 'completed' ? durationMinutes : 20,
          }
        : l
    );
    ctx.ws.tasks = taskStatuses.map((st, idx) =>
      makeLinkedTask('u_c03', `cx_${idx}`, ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, st, {
        date: `2026-12-${String(10 + idx).padStart(2, '0')}`,
        sequence: idx,
      })
    );
    ctx.ws.taskHistory = [];
    return ctx;
  };

  // skipped -> not_started on [completed, skipped] resets both to pending
  {
    const ctx = setup('skipped', ['completed', 'skipped']);
    const next = updateLectureInWorkspace(ctx.ws, ctx.lecP1Id, { status: 'not_started' }, '2026-12-20');
    assert.deepEqual(
      next.tasks.map((t) => t.status),
      ['pending', 'pending']
    );
    assert.equal(deriveLectureStatusFromLinkedTasks(next.tasks), 'not_started');
  }

  // completed -> not_started on [skipped] resets skipped to pending
  {
    const ctx = setup('completed', ['skipped']);
    const next = updateLectureInWorkspace(ctx.ws, ctx.lecP1Id, { status: 'not_started' }, '2026-12-20');
    assert.deepEqual(
      next.tasks.map((t) => t.status),
      ['pending']
    );
    assert.equal(next.tasks[0].skipReason, undefined);
    assert.equal(deriveLectureStatusFromLinkedTasks(next.tasks), 'not_started');
  }

  // not_started -> in_progress on [completed] and [completed, skipped] keeps derived status in_progress
  for (const statuses of [['completed'], ['completed', 'skipped']] as TaskStatus[][]) {
    const ctx = setup('not_started', statuses);
    const next = updateLectureInWorkspace(ctx.ws, ctx.lecP1Id, { status: 'in_progress' }, '2026-12-20');
    assert.equal(next.tasks[0].status, 'in_progress');
    assert.equal(deriveLectureStatusFromLinkedTasks(next.tasks), 'in_progress');
  }

  // skipped -> in_progress on [completed] reopens completed task without mutating unrelated skipped logic
  {
    const ctx = setup('skipped', ['completed']);
    const next = updateLectureInWorkspace(ctx.ws, ctx.lecP1Id, { status: 'in_progress' }, '2026-12-20');
    assert.equal(next.tasks[0].status, 'in_progress');
    assert.equal(next.taskHistory[0].action, 'started');
    assert.ok(next.taskHistory[0].reason?.startsWith('Synced from lecture started: '));
  }

  // not_started -> completed on [skipped] completes skipped; on [completed, skipped] preserves skipped
  {
    const allSkippedCtx = setup('not_started', ['skipped']);
    const allSkippedNext = updateLectureInWorkspace(
      allSkippedCtx.ws,
      allSkippedCtx.lecP1Id,
      { status: 'completed' },
      '2026-12-20'
    );
    assert.deepEqual(allSkippedNext.tasks.map((t) => t.status), ['completed']);

    const mixedCtx = setup('not_started', ['completed', 'skipped']);
    const mixedNext = updateLectureInWorkspace(
      mixedCtx.ws,
      mixedCtx.lecP1Id,
      { status: 'completed' },
      '2026-12-20'
    );
    assert.deepEqual(mixedNext.tasks.map((t) => t.status), ['completed', 'skipped']);
    assert.equal(mixedNext.taskHistory.length, 0);
  }

  // completed -> in_progress when durationMinutes === 1 clamps watched & resume to 0
  {
    const ctx = setup('completed', ['completed'], 1);
    const next = updateLectureInWorkspace(ctx.ws, ctx.lecP1Id, { status: 'in_progress' }, '2026-12-20');
    const lec = next.lectures.find((l) => l.id === ctx.lecP1Id)!;
    assert.equal(lec.durationMinutes, 1);
    assert.equal(lec.watchedMinutes, 0);
    assert.equal(lec.resumePositionMinutes, 0);
    assert.ok(next.taskHistory[0].reason?.startsWith('Synced from lecture reopened: '));
  }
});

test('0.2B.6: selectTaskToReopen and selectTaskToStart are deterministic across input permutations', () => {
  const ctx = buildTwoPlannerWorkspace();
  const make = (id: string, status: TaskStatus, date: string, sequence: number, estimatedMinutes: number) =>
    makeLinkedTask('u_c03', id, ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, status, {
      date,
      sequence,
      estimatedMinutes,
    });

  // Reopen prefers desc date, desc sequence, desc estimatedMinutes, desc code-unit id
  const completedSet = [
    make('a_id', 'completed', '2026-12-10', 1, 30),
    make('b_id', 'completed', '2026-12-12', 1, 30),
    make('c_id', 'completed', '2026-12-12', 2, 30),
    make('d_id', 'completed', '2026-12-12', 2, 60),
    make('e_id', 'completed', '2026-12-12', 2, 60),
  ];
  assert.equal(selectTaskToReopen(completedSet).id, 'e_id');
  assert.equal(selectTaskToReopen([...completedSet].reverse()).id, 'e_id');
  assert.equal(selectTaskToReopen([completedSet[4], completedSet[1], completedSet[0], completedSet[3], completedSet[2]]).id, 'e_id');

  // Start pool precedence: pending > deferred > skipped; tie-break: date asc, seq asc, est desc, id asc
  const withPending = [
    make('sk_1', 'skipped', '2026-12-01', 0, 120),
    make('df_1', 'deferred', '2026-12-02', 0, 120),
    make('p_late', 'pending', '2026-12-15', 0, 90),
    make('p_seq', 'pending', '2026-12-10', 2, 90),
    make('p_small', 'pending', '2026-12-10', 1, 30),
    make('p_b', 'pending', '2026-12-10', 1, 60),
    make('p_a', 'pending', '2026-12-10', 1, 60),
  ];
  assert.equal(selectTaskToStart(withPending).id, 'p_a');
  assert.equal(selectTaskToStart([...withPending].reverse()).id, 'p_a');

  const noPending = withPending.filter((t) => t.status !== 'pending');
  assert.equal(selectTaskToStart(noPending).id, 'df_1');
  assert.equal(selectTaskToStart([...noPending].reverse()).id, 'df_1');

  const onlySkipped = [
    make('sk_b', 'skipped', '2026-12-05', 0, 60),
    make('sk_a', 'skipped', '2026-12-05', 0, 60),
  ];
  assert.equal(selectTaskToStart(onlySkipped).id, 'sk_a');
  assert.equal(selectTaskToStart([...onlySkipped].reverse()).id, 'sk_a');
});

test('0.2B.6: normalizeLectureProgress handles duration shrink, explicit patches, and task_sync Pause preservation', () => {
  const base: Pick<Lecture, 'durationMinutes' | 'watchedMinutes' | 'resumePositionMinutes' | 'status'> = {
    durationMinutes: 120,
    watchedMinutes: 90,
    resumePositionMinutes: 80,
    status: 'in_progress',
  };

  // Duration shrink without status change clamps progress
  assert.deepEqual(
    normalizeLectureProgress(base, {
      nextDurationMinutes: 60,
      nextStatus: 'in_progress',
      origin: 'lecture_update',
    }),
    { durationMinutes: 60, watchedMinutes: 60, resumePositionMinutes: 60 }
  );

  // Explicit patch values honored and clamped to nextDuration
  assert.deepEqual(
    normalizeLectureProgress(base, {
      nextDurationMinutes: 100,
      nextStatus: 'completed',
      hasExplicitWatched: true,
      watchedMinutes: 150,
      hasExplicitResume: true,
      resumePositionMinutes: 45,
      origin: 'lecture_update',
    }),
    { durationMinutes: 100, watchedMinutes: 100, resumePositionMinutes: 45 }
  );

  // task_sync in_progress -> not_started preserves watched/resume (Pause protection)
  assert.deepEqual(
    normalizeLectureProgress(base, {
      nextStatus: 'not_started',
      origin: 'task_sync',
    }),
    { durationMinutes: 120, watchedMinutes: 90, resumePositionMinutes: 80 }
  );

  // task_sync completed -> not_started zeros both
  assert.deepEqual(
    normalizeLectureProgress(
      { durationMinutes: 120, watchedMinutes: 120, resumePositionMinutes: 120, status: 'completed' },
      { nextStatus: 'not_started', origin: 'task_sync' }
    ),
    { durationMinutes: 120, watchedMinutes: 0, resumePositionMinutes: 0 }
  );

  // lecture_update in_progress -> not_started zeros both
  assert.deepEqual(
    normalizeLectureProgress(base, {
      nextStatus: 'not_started',
      origin: 'lecture_update',
    }),
    { durationMinutes: 120, watchedMinutes: 0, resumePositionMinutes: 0 }
  );

  // Duration shrink via updateLectureInWorkspace leaves status, tasks, and history unchanged
  const ctx = buildTwoPlannerWorkspace();
  ctx.ws.lectures = ctx.ws.lectures.map((l) =>
    l.id === ctx.lecP1Id
      ? { ...l, status: 'in_progress', durationMinutes: 120, watchedMinutes: 95, resumePositionMinutes: 90 }
      : l
  );
  const shrunk = updateLectureInWorkspace(ctx.ws, ctx.lecP1Id, { durationMinutes: 60 }, '2026-12-20');
  const lec = shrunk.lectures.find((l) => l.id === ctx.lecP1Id)!;
  assert.equal(lec.status, 'in_progress');
  assert.equal(lec.durationMinutes, 60);
  assert.equal(lec.watchedMinutes, 60);
  assert.equal(lec.resumePositionMinutes, 60);
  assert.strictEqual(shrunk.tasks, ctx.ws.tasks);
  assert.strictEqual(shrunk.taskHistory, ctx.ws.taskHistory);
});

test('0.2B.6: transitionTaskStatusInWorkspace handles Pause preservation, duplicate skip no-op, bounds, and caps', () => {
  const ctx = buildTwoPlannerWorkspace();
  ctx.ws.lectures = ctx.ws.lectures.map((l) =>
    l.id === ctx.lecP1Id
      ? { ...l, status: 'in_progress', durationMinutes: 90, watchedMinutes: 42, resumePositionMinutes: 40 }
      : l
  );
  ctx.ws.tasks = ctx.ws.tasks.map((t) =>
    t.id === ctx.taskP1Id ? { ...t, status: 'in_progress', actualMinutes: 42 } : t
  );

  // Pause (in_progress -> pending): resets task actualMinutes=0, logs 'undone', preserves Lecture watched/resume
  const paused = transitionTaskStatusInWorkspace(ctx.ws, ctx.taskP1Id, 'pending', {
    now: '2026-12-20',
    histId: 'h_pause',
    timestamp: '2026-12-20T09:00:00.000Z',
  });
  const pausedTask = paused.tasks.find((t) => t.id === ctx.taskP1Id)!;
  const pausedLec = paused.lectures.find((l) => l.id === ctx.lecP1Id)!;
  assert.equal(pausedTask.status, 'pending');
  assert.equal(pausedTask.actualMinutes, 0);
  assert.equal(paused.taskHistory[0].action, 'undone');
  assert.equal(pausedLec.status, 'not_started');
  assert.equal(pausedLec.watchedMinutes, 42);
  assert.equal(pausedLec.resumePositionMinutes, 40);

  // Explicit lecture reset zeros both watched and resume
  const explicitReset = updateLectureInWorkspace(
    {
      ...paused,
      lectures: paused.lectures.map((l) =>
        l.id === ctx.lecP1Id ? { ...l, status: 'in_progress' } : l
      ),
    },
    ctx.lecP1Id,
    { status: 'not_started' },
    '2026-12-20'
  );
  const resetLec = explicitReset.lectures.find((l) => l.id === ctx.lecP1Id)!;
  assert.equal(resetLec.watchedMinutes, 0);
  assert.equal(resetLec.resumePositionMinutes, 0);

  // Skip with long reason clamps to 300 chars; duplicate skip with '' reason is exact no-op
  const longReason = 'R'.repeat(450);
  const skipped = transitionTaskStatusInWorkspace(paused, ctx.taskP1Id, 'skipped', {
    now: '2026-12-20',
    reason: longReason,
    histId: 'h_skip_1',
    timestamp: '2026-12-20T09:05:00.000Z',
  });
  assert.equal(skipped.tasks.find((t) => t.id === ctx.taskP1Id)?.skipReason?.length, 300);
  assert.equal(skipped.taskHistory[0].reason?.length, 300);
  assert.equal(skipped.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'skipped');

  const dupNoOp = transitionTaskStatusInWorkspace(skipped, ctx.taskP1Id, 'skipped', {
    now: '2026-12-21',
    reason: '',
    histId: 'h_skip_dup',
  });
  assert.strictEqual(dupNoOp, skipped);

  // Duplicate skip with a different reason DOES update and record history
  const dupUpdated = transitionTaskStatusInWorkspace(skipped, ctx.taskP1Id, 'skipped', {
    now: '2026-12-21',
    reason: 'New reason',
    histId: 'h_skip_2',
  });
  assert.equal(dupUpdated.tasks.find((t) => t.id === ctx.taskP1Id)?.skipReason, 'New reason');
  assert.equal(dupUpdated.taskHistory.length, skipped.taskHistory.length + 1);

  // Colliding history ID gets deduplicated and stays <= 128 chars
  const collided = transitionTaskStatusInWorkspace(dupUpdated, ctx.taskP1Id, 'completed', {
    now: '2026-12-21',
    histId: 'h_skip_2',
  });
  assert.notEqual(collided.taskHistory[0].id, 'h_skip_2');
  assert.ok(collided.taskHistory[0].id.length <= 128);
  assert.equal(collided.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'completed');

  // History cap enforced at MAX_LOCAL_TASK_HISTORY (200) newest-first
  const fullHistory: TaskHistoryEntry[] = Array.from({ length: MAX_LOCAL_TASK_HISTORY }, (_, idx) => ({
    id: `old_${idx}`,
    userId: 'u_c03',
    plannerId: ctx.p1Id,
    taskId: ctx.taskP1Id,
    taskTitle: 'Old',
    action: 'started',
    fromStatus: 'pending',
    toStatus: 'in_progress',
    timestamp: '2026-12-01T00:00:00.000Z',
  }));
  const capped = transitionTaskStatusInWorkspace(
    { ...collided, taskHistory: fullHistory },
    ctx.taskP1Id,
    'pending',
    { now: '2026-12-22', histId: 'newest_entry' }
  );
  assert.equal(capped.taskHistory.length, MAX_LOCAL_TASK_HISTORY);
  assert.equal(capped.taskHistory[0].id, 'newest_entry');
  assert.equal(capped.taskHistory[capped.taskHistory.length - 1].id, `old_${MAX_LOCAL_TASK_HISTORY - 2}`);
});

test('0.2B.6: same-planner subject/chapter mismatch participates, foreign planner links ignored, invalid lecture patch atomic', () => {
  const ctx = buildTwoPlannerWorkspace();
  // Same-planner task linked to lecP1 but with subP1b / chP1b (mismatched subject/chapter)
  const mismatchedTask = makeLinkedTask(
    'u_c03',
    'task_mismatch',
    ctx.p1Id,
    ctx.subP1bId,
    ctx.chP1bId,
    ctx.lecP1Id,
    'pending'
  );
  // Corrupt foreign task in P2 pointing to lecP1 (MUST be ignored by P1 lec)
  const foreignTaskPointingToP1Lec = makeLinkedTask(
    'u_c03',
    'task_p2_bad_ref',
    ctx.p2Id,
    ctx.subP2Id,
    ctx.chP2Id,
    ctx.lecP1Id,
    'completed'
  );
  // Corrupt P1 task pointing to P2 lec (MUST NOT reconcile P2 lec)
  const p1TaskPointingToP2Lec = makeLinkedTask(
    'u_c03',
    'task_p1_bad_ref',
    ctx.p1Id,
    ctx.subP1Id,
    ctx.chP1Id,
    ctx.lecP2Id,
    'pending'
  );
  ctx.ws.tasks = [mismatchedTask, foreignTaskPointingToP1Lec, p1TaskPointingToP2Lec];

  // Completing mismatched same-planner task MUST reconcile lecP1 to completed and ignore foreign P2 task
  const afterMismatchComplete = transitionTaskStatusInWorkspace(ctx.ws, mismatchedTask.id, 'completed', {
    now: '2026-12-20',
    histId: 'h_mismatch',
  });
  assert.equal(afterMismatchComplete.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'completed');
  assert.equal(
    afterMismatchComplete.tasks.find((t) => t.id === foreignTaskPointingToP1Lec.id)?.status,
    'completed'
  );

  // Completing P1 task pointing to foreign lecP2 MUST leave lecP2 untouched
  const afterCrossPlanner = transitionTaskStatusInWorkspace(
    afterMismatchComplete,
    p1TaskPointingToP2Lec.id,
    'completed',
    { now: '2026-12-20', histId: 'h_cross' }
  );
  assert.equal(
    afterCrossPlanner.lectures.find((l) => l.id === ctx.lecP2Id)?.status,
    ctx.ws.lectures.find((l) => l.id === ctx.lecP2Id)?.status
  );

  // Invalid updateLectureInWorkspace patch (status + foreign subjectId) returns exact prev ref
  const rejected = updateLectureInWorkspace(
    afterCrossPlanner,
    ctx.lecP1Id,
    { status: 'skipped', subjectId: ctx.subP2Id },
    '2026-12-21'
  );
  assert.strictEqual(rejected, afterCrossPlanner);
});

test('0.2B.6: updateLectureInWorkspace emits deterministic ordered history with unique clamped IDs and MAX_LOCAL_TASK_HISTORY cap', () => {
  const ctx = buildTwoPlannerWorkspace();
  const longTitle = 'T'.repeat(400);
  ctx.ws.lectures = ctx.ws.lectures.map((l) =>
    l.id === ctx.lecP1Id ? { ...l, title: longTitle, status: 'not_started' } : l
  );
  ctx.ws.tasks = [
    makeLinkedTask('u_c03', 't_z', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', {
      date: '2026-12-12',
      sequence: 0,
    }),
    makeLinkedTask('u_c03', 't_b', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', {
      date: '2026-12-10',
      sequence: 1,
    }),
    makeLinkedTask('u_c03', 't_a', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', {
      date: '2026-12-10',
      sequence: 1,
    }),
  ];
  ctx.ws.taskHistory = Array.from({ length: MAX_LOCAL_TASK_HISTORY - 1 }, (_, idx) => ({
    id: `pre_${idx}`,
    userId: 'u_c03',
    plannerId: ctx.p1Id,
    taskId: 'pre',
    taskTitle: 'Pre',
    action: 'started' as const,
    toStatus: 'in_progress' as const,
    timestamp: '2026-12-01T00:00:00.000Z',
  }));

  const next = updateLectureInWorkspace(
    ctx.ws,
    ctx.lecP1Id,
    { status: 'completed' },
    '2026-12-20',
    { createHistId: () => 'dup_id', timestamp: '2026-12-20T10:00:00.000Z' }
  );
  assert.equal(next.taskHistory.length, MAX_LOCAL_TASK_HISTORY);
  const top3 = next.taskHistory.slice(0, 3);
  assert.deepEqual(
    top3.map((h) => h.taskId),
    ['t_a', 't_b', 't_z']
  );
  assert.equal(new Set(top3.map((h) => h.id)).size, 3);
  for (const h of top3) {
    assert.ok(h.id.length <= 128);
    assert.equal(h.reason?.length, 300);
  }
});

test('0.2B.6: add/update/delete task, backlog recovery, and schedule apply reconcile linked lectures atomically', () => {
  const ctx = buildTwoPlannerWorkspace();
  ctx.ws.lectures = ctx.ws.lectures.map((l) =>
    l.id === ctx.lecP1Id ? { ...l, status: 'completed', durationMinutes: 60, watchedMinutes: 60, resumePositionMinutes: 60 } : l
  );
  ctx.ws.tasks = [
    makeLinkedTask('u_c03', 't_done', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'completed'),
  ];
  ctx.ws.taskHistory = [];

  // 1. addTaskToWorkspace: adding pending task to completed lecture reconciles lecture -> in_progress
  const addedRes = addTaskToWorkspace(
    ctx.ws,
    {
      plannerId: ctx.p1Id,
      subjectId: ctx.subP1Id,
      chapterId: ctx.chP1Id,
      lectureId: ctx.lecP1Id,
      title: 'Follow-up watch',
      taskType: 'lecture',
      date: '2026-12-12',
      originalDate: '2026-12-12',
      estimatedMinutes: 30,
      actualMinutes: 0,
      status: 'pending',
      priority: 'medium',
      sequence: 1,
    },
    { id: 't_added', histId: 'h_add', now: '2026-12-20' }
  );
  assert.equal(addedRes.ok, true);
  assert.equal(addedRes.nextState.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'in_progress');

  // 2. updateTaskInWorkspace: non-status/non-lectureId edit does NOT reconcile; L1 -> undefined reconciles L1 -> completed
  const titleEdited = updateTaskInWorkspace(
    addedRes.nextState,
    't_added',
    { title: 'Renamed follow-up' },
    '2026-12-20'
  );
  assert.strictEqual(titleEdited.lectures, addedRes.nextState.lectures);

  const unlinked = updateTaskInWorkspace(
    titleEdited,
    't_added',
    { lectureId: undefined },
    '2026-12-20'
  );
  assert.equal(unlinked.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'completed');

  // undefined -> L2 reconciles L2 -> not_started (if L2 was completed)
  const withL2Completed: StudyWorkspaceState = {
    ...unlinked,
    lectures: unlinked.lectures.map((l) =>
      l.id === ctx.lecP1Id ? { ...l, status: 'completed' } : l
    ),
  };
  const relinked = updateTaskInWorkspace(
    withL2Completed,
    't_added',
    { lectureId: ctx.lecP1Id },
    '2026-12-20'
  );
  assert.equal(relinked.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'in_progress');

  // Direct status edit reconciles L1 -> completed
  const statusEdited = updateTaskInWorkspace(
    relinked,
    't_added',
    { status: 'completed' },
    '2026-12-20'
  );
  assert.equal(statusEdited.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'completed');

  // 3. applyDeleteTaskToWorkspace: 2 -> 1 remaining reconciles; 1 -> 0 remaining preserves lecture status
  const withOnePending = updateTaskInWorkspace(statusEdited, 't_added', { status: 'pending' }, '2026-12-20');
  assert.equal(withOnePending.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'in_progress');
  const deletedOne = applyDeleteTaskToWorkspace(withOnePending, 't_added', '2026-12-21');
  assert.equal(deletedOne.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'completed');
  const deletedLast = applyDeleteTaskToWorkspace(deletedOne, 't_done', '2026-12-22');
  assert.equal(deletedLast.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'completed');

  // 4. applyBacklogRecoveryToWorkspace: in_progress -> pending reconciles lecture, mixed foreign batch rejected
  const recBase: StudyWorkspaceState = {
    ...withOnePending,
    tasks: [
      ...withOnePending.tasks,
      makeLinkedTask('u_c03', 't_p2_foreign', ctx.p2Id, ctx.subP2Id, ctx.chP2Id, ctx.lecP2Id, 'pending'),
    ],
    lectures: withOnePending.lectures.map((l) =>
      l.id === ctx.lecP1Id ? { ...l, status: 'in_progress' } : l
    ),
  };
  const withInProg = transitionTaskStatusInWorkspace(recBase, 't_added', 'in_progress', {
    now: '2026-12-20',
    histId: 'h_ip',
  });
  // Mixed foreign batch must atomically reject
  const rejectedBatch = applyBacklogRecoveryToWorkspace(
    withInProg,
    {
      plannerId: ctx.p1Id,
      preview: {
        mode: 'balanced',
        totalBacklogMinutes: 90,
        recoveredTasks: [
          { taskId: 't_added', title: 'Follow-up watch', fromDate: '2026-12-12', toDate: '2026-12-15', estimatedMinutes: 30 },
          { taskId: 't_p2_foreign', title: 'Foreign', fromDate: '2026-12-10', toDate: '2026-12-15', estimatedMinutes: 60 },
        ],
        unfitTasks: [],
        dailyAdditions: { '2026-12-15': 90 },
      },
    },
    ctx.p1Id,
    '2026-12-21',
    () => 'h_rej'
  );
  assert.strictEqual(rejectedBatch, withInProg);

  const recWs = applyBacklogRecoveryToWorkspace(
    {
      ...withInProg,
      tasks: withInProg.tasks.map((t) =>
        t.id === 't_done' ? { ...t, status: 'pending' } : t
      ),
    },
    {
      plannerId: ctx.p1Id,
      preview: {
        mode: 'balanced',
        totalBacklogMinutes: 30,
        recoveredTasks: [
          { taskId: 't_added', title: 'Follow-up watch', fromDate: '2026-12-12', toDate: '2026-12-15', estimatedMinutes: 30 },
        ],
        unfitTasks: [],
        dailyAdditions: { '2026-12-15': 30 },
      },
    },
    ctx.p1Id,
    '2026-12-21',
    () => 'h_rec'
  );
  assert.equal(recWs.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'not_started');
  assert.ok((recWs.taskHistory[0].reason ?? '').length <= 300);

  // 5. applyGeneratedScheduleToWorkspace: add/drop/empty tasks reconcile with zero history
  const histCountBefore = recWs.taskHistory.length;
  const genWithSkipped = applyGeneratedScheduleToWorkspace(
    recWs,
    ctx.p1Id,
    [makeLinkedTask('u_c03', 'gen_lec_1', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'skipped')],
    '2026-12-22'
  );
  assert.equal(genWithSkipped.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'skipped');
  assert.equal(genWithSkipped.taskHistory.length, histCountBefore);

  // Empty all planner tasks preserves lecture status
  const genEmpty = applyGeneratedScheduleToWorkspace(genWithSkipped, ctx.p1Id, [], '2026-12-23');
  assert.equal(genEmpty.lectures.find((l) => l.id === ctx.lecP1Id)?.status, 'skipped');
  assert.equal(genEmpty.taskHistory.length, histCountBefore);
});

// ============================================================================
// Task 0.2B.6-FIX1: History ID Uniqueness & Firestore-Safe Allocation
// ============================================================================

const FIRESTORE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

function assertValidFirestoreHistoryId(id: string): void {
  assert.ok(FIRESTORE_ID_PATTERN.test(id), `Expected valid Firestore ID, got ${JSON.stringify(id)} (len=${id.length})`);
  assert.equal(sanitizeId(id), id, `Expected idempotent sanitizeId for ${JSON.stringify(id)}`);
}

test('0.2B.6-FIX1: allocateUniqueHistoryId enforces Firestore validity, <=128 chars, and uniqueness after sanitization', () => {
  // Raw entries in usedIds that sanitize to colliding keys
  const used = new Set<string>(['dup_id', 'dup_id_1', 'a/b', 'x'.repeat(200)]);
  const counter = { value: 0 };

  // Existing ID collision + repeated output
  const c1 = allocateUniqueHistoryId(() => 'dup_id', used, counter);
  const c2 = allocateUniqueHistoryId(() => 'dup_id', used, counter);
  assertValidFirestoreHistoryId(c1);
  assertValidFirestoreHistoryId(c2);
  assert.notEqual(c1, 'dup_id');
  assert.notEqual(c1, 'dup_id_1');
  assert.notEqual(c1, c2);

  // Blank & whitespace output
  const b1 = allocateUniqueHistoryId(() => '', used, counter);
  const b2 = allocateUniqueHistoryId(() => '   \t  ', used, counter);
  assert.equal(b1, 'hist');
  assertValidFirestoreHistoryId(b1);
  assertValidFirestoreHistoryId(b2);
  assert.notEqual(b1, b2);

  // Invalid characters + two distinct raw IDs that sanitize to the same value ('a/b' already in usedIds)
  const s1 = allocateUniqueHistoryId(() => 'a/b', used, counter);
  const s2 = allocateUniqueHistoryId(() => 'a_b', used, counter);
  const s3 = allocateUniqueHistoryId(() => 'a:b', used, counter);
  const s4 = allocateUniqueHistoryId(() => '///', used, counter);
  for (const id of [s1, s2, s3, s4]) {
    assertValidFirestoreHistoryId(id);
  }
  const sanSanity = [s1, s2, s3, s4].map((id) => sanitizeId(id));
  assert.equal(new Set(sanSanity).size, 4);
  assert.ok(!sanSanity.includes('a_b'), 'Must not collide with sanitized pre-existing raw ID a/b -> a_b');

  // 200-char oversized output colliding with existing 200-char raw ID (same 128-char prefix)
  const o1 = allocateUniqueHistoryId(() => 'x'.repeat(200), used, counter);
  const o2 = allocateUniqueHistoryId(() => 'x'.repeat(128), used, counter);
  assertValidFirestoreHistoryId(o1);
  assertValidFirestoreHistoryId(o2);
  assert.equal(o1.length, 128);
  assert.equal(o2.length, 128);
  assert.notEqual(o1, o2);
  assert.notEqual(o1, 'x'.repeat(128));

  // Suffix collision when base_N already exists
  const sufUsed = new Set<string>(['foo', 'foo_1', 'foo_2']);
  const sufCounter = { value: 0 };
  const sufRes = allocateUniqueHistoryId(() => 'foo', sufUsed, sufCounter);
  assert.equal(sufRes, 'foo_3');
  assertValidFirestoreHistoryId(sufRes);

  // All returned IDs across the first batch remain unique after sanitizeId
  const allAllocated = [c1, c2, b1, b2, s1, s2, s3, s4, o1, o2];
  assert.equal(new Set(allAllocated.map((id) => sanitizeId(id))).size, allAllocated.length);
});

test('0.2B.6-FIX1: addTaskToWorkspace prevents collisions, blank IDs, oversized IDs, and invalid chars', () => {
  const ctx = buildTwoPlannerWorkspace();
  const baseHist: TaskHistoryEntry[] = [
    {
      id: 'dup_id',
      userId: 'u_c03',
      plannerId: ctx.p1Id,
      taskId: ctx.taskP1Id,
      taskTitle: 'Existing',
      action: 'created',
      toStatus: 'pending',
      timestamp: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'a/b',
      userId: 'u_c03',
      plannerId: ctx.p1Id,
      taskId: ctx.taskP1Id,
      taskTitle: 'Existing raw',
      action: 'created',
      toStatus: 'pending',
      timestamp: '2026-12-01T00:00:01.000Z',
    },
  ];
  let ws: StudyWorkspaceState = { ...ctx.ws, taskHistory: baseHist };
  const inputs = [
    { id: 'nt_1', histId: 'dup_id' },
    { id: 'nt_2', histId: '' },
    { id: 'nt_3', histId: '   ' },
    { id: 'nt_4', histId: 'z'.repeat(200) },
    { id: 'nt_5', histId: 'a_b' },
    { id: 'nt_6', histId: 'bad/id?with spaces!' },
  ];

  for (const item of inputs) {
    const res = addTaskToWorkspace(
      ws,
      {
        plannerId: ctx.p1Id,
        subjectId: ctx.subP1Id,
        chapterId: ctx.chP1Id,
        lectureId: ctx.lecP1Id,
        title: `Task ${item.id}`,
        taskType: 'lecture',
        date: '2026-12-12',
        originalDate: '2026-12-12',
        estimatedMinutes: 30,
        actualMinutes: 0,
        status: 'pending',
        priority: 'medium',
        sequence: 1,
      },
      { id: item.id, histId: item.histId, now: '2026-12-20' }
    );
    assert.equal(res.ok, true);
    const createdHist = res.nextState.taskHistory[0];
    assertValidFirestoreHistoryId(createdHist.id);
    assert.equal(createdHist.action, 'created');
    ws = res.nextState;
  }

  const sanitizedAll = ws.taskHistory.map((h) => sanitizeId(h.id));
  assert.equal(new Set(sanitizedAll).size, ws.taskHistory.length);
  assert.ok(ws.taskHistory.length <= MAX_LOCAL_TASK_HISTORY);
});

test('0.2B.6-FIX1: applyBacklogRecoveryToWorkspace allocates unique sanitized IDs across batch, preserves cap and ordering', () => {
  const ctx = buildTwoPlannerWorkspace();
  const tasks = [
    makeLinkedTask('u_c03', 'r1', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', { date: '2026-12-01' }),
    makeLinkedTask('u_c03', 'r2', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', { date: '2026-12-02' }),
    makeLinkedTask('u_c03', 'r3', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', { date: '2026-12-03' }),
    makeLinkedTask('u_c03', 'r4', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', { date: '2026-12-04' }),
    makeLinkedTask('u_c03', 'r5', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', { date: '2026-12-05' }),
    makeLinkedTask('u_c03', 'r6', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', { date: '2026-12-06' }),
  ];
  const makePreview = (ids: string[]) => ({
    plannerId: ctx.p1Id,
    preview: {
      mode: 'balanced' as const,
      totalBacklogMinutes: ids.length * 30,
      recoveredTasks: ids.map((taskId, i) => ({
        taskId,
        title: `Task ${taskId}`,
        fromDate: `2026-12-0${i + 1}`,
        toDate: `2026-12-${15 + i}`,
        estimatedMinutes: 30,
      })),
      unfitTasks: [],
      dailyAdditions: {},
    },
  });

  // 1. Existing collision + repeated generator output + blank + oversized + intra-batch sanitization collision
  const existingHist: TaskHistoryEntry[] = [
    {
      id: 'dup_id',
      userId: 'u_c03',
      plannerId: ctx.p1Id,
      taskId: 'old_t',
      taskTitle: 'Old',
      action: 'created',
      toStatus: 'pending',
      timestamp: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'a:b',
      userId: 'u_c03',
      plannerId: ctx.p1Id,
      taskId: 'old_t2',
      taskTitle: 'Old raw',
      action: 'created',
      toStatus: 'pending',
      timestamp: '2026-12-01T00:00:01.000Z',
    },
  ];
  const ws: StudyWorkspaceState = { ...ctx.ws, tasks, taskHistory: existingHist };
  const rawOutputs = ['dup_id', 'dup_id', '   ', 'y'.repeat(200), 'a/b', 'a_b'];
  let idx = 0;
  const recovered = applyBacklogRecoveryToWorkspace(
    ws,
    makePreview(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']),
    ctx.p1Id,
    '2026-12-20',
    () => rawOutputs[idx++] ?? 'fallback',
    '2026-12-20T09:00:00.000Z'
  );
  assert.equal(recovered.taskHistory.length, 8);
  const newEntries = recovered.taskHistory.slice(0, 6);
  assert.deepEqual(
    newEntries.map((h) => h.taskId),
    ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']
  );
  for (const h of newEntries) {
    assertValidFirestoreHistoryId(h.id);
    assert.ok((h.reason ?? '').length <= 300);
  }
  assert.equal(
    new Set(recovered.taskHistory.map((h) => sanitizeId(h.id))).size,
    recovered.taskHistory.length
  );

  // 2. Cap at MAX_LOCAL_TASK_HISTORY (200) and newest-first ordering with repeated IDs
  const fullHist: TaskHistoryEntry[] = Array.from({ length: MAX_LOCAL_TASK_HISTORY }, (_, i) => ({
    id: `old_${i}`,
    userId: 'u_c03',
    plannerId: ctx.p1Id,
    taskId: 'old',
    taskTitle: 'Old',
    action: 'started',
    toStatus: 'in_progress',
    timestamp: '2026-12-01T00:00:00.000Z',
  }));
  const capped = applyBacklogRecoveryToWorkspace(
    { ...ws, taskHistory: fullHist },
    makePreview(['r1', 'r2', 'r3']),
    ctx.p1Id,
    '2026-12-21',
    () => 'repeat_cap_id',
    '2026-12-21T09:00:00.000Z'
  );
  assert.equal(capped.taskHistory.length, MAX_LOCAL_TASK_HISTORY);
  assert.deepEqual(
    capped.taskHistory.slice(0, 3).map((h) => h.taskId),
    ['r1', 'r2', 'r3']
  );
  assert.equal(capped.taskHistory[3].id, 'old_0');
  assert.equal(capped.taskHistory[capped.taskHistory.length - 1].id, `old_${MAX_LOCAL_TASK_HISTORY - 4}`);
  for (const h of capped.taskHistory.slice(0, 3)) {
    assertValidFirestoreHistoryId(h.id);
  }
  assert.equal(
    new Set(capped.taskHistory.map((h) => sanitizeId(h.id))).size,
    capped.taskHistory.length
  );
});

// ============================================================================
// Task 0.2B.7A: Lecture Deletion Integrity (D-01)
// ============================================================================

test('0.2B.7A: applyDeleteLectureToWorkspace handles missing ID and lecture with zero linked tasks', () => {
  const ctx = buildTwoPlannerWorkspace();
  const baseWs: StudyWorkspaceState = {
    ...ctx.ws,
    tasks: ctx.ws.tasks.filter((t) => t.lectureId !== ctx.lecP1Id),
    dailyPlans: [
      {
        id: 'dp_p1',
        userId: 'u_c03',
        plannerId: ctx.p1Id,
        date: '2026-12-01',
        capacityMinutes: 300,
        taskIds: [ctx.taskP2Id],
        isLocked: false,
        createdAt: '2026-12-01',
        updatedAt: '2026-12-01',
      },
    ],
    taskHistory: [
      {
        id: 'h_keep',
        userId: 'u_c03',
        plannerId: ctx.p1Id,
        taskId: ctx.taskP2Id,
        taskTitle: 'Keep',
        action: 'created',
        toStatus: 'pending',
        timestamp: '2026-12-01T00:00:00.000Z',
      },
    ],
  };
  const snapshot = JSON.stringify(baseWs);

  // Case 6: nonexistent lecture returns exact prev reference
  assert.strictEqual(applyDeleteLectureToWorkspace(baseWs, 'missing_lec', '2026-12-25'), baseWs);

  // Case 1: existing lecture with zero linked tasks removes only that lecture and keeps exact refs
  const next = applyDeleteLectureToWorkspace(baseWs, ctx.lecP1Id, '2026-12-25');
  assert.equal(next.lectures.some((l) => l.id === ctx.lecP1Id), false);
  assert.strictEqual(
    next.lectures.find((l) => l.id === ctx.lecP2Id),
    baseWs.lectures.find((l) => l.id === ctx.lecP2Id)
  );
  assert.strictEqual(next.tasks, baseWs.tasks);
  assert.strictEqual(next.dailyPlans, baseWs.dailyPlans);
  assert.strictEqual(next.taskHistory, baseWs.taskHistory);
  assert.equal(JSON.stringify(baseWs), snapshot);
});

test('0.2B.7A: applyDeleteLectureToWorkspace unlinks single task and enables subsequent subjectId/chapterId edit', () => {
  const ctx = buildTwoPlannerWorkspace();
  const singleTask = makeLinkedTask(
    'u_c03',
    't_single',
    ctx.p1Id,
    ctx.subP1Id,
    ctx.chP1Id,
    ctx.lecP1Id,
    'in_progress',
    {
      date: '2026-12-10',
      originalDate: '2026-12-09',
      estimatedMinutes: 75,
      actualMinutes: 30,
      sequence: 2,
      skipReason: undefined,
      updatedAt: '2026-12-10',
    }
  );
  const ws: StudyWorkspaceState = {
    ...ctx.ws,
    tasks: [singleTask],
    dailyPlans: [
      {
        id: 'dp_single',
        userId: 'u_c03',
        plannerId: ctx.p1Id,
        date: '2026-12-10',
        capacityMinutes: 300,
        taskIds: ['t_single'],
        isLocked: false,
        createdAt: '2026-12-10',
        updatedAt: '2026-12-10',
      },
    ],
    taskHistory: [],
  };
  const snapshot = JSON.stringify(ws);

  const after = applyDeleteLectureToWorkspace(ws, ctx.lecP1Id, '2026-12-26');
  assert.equal(after.lectures.some((l) => l.id === ctx.lecP1Id), false);
  const unlinked = after.tasks[0];
  assert.equal(unlinked.lectureId, undefined);
  assert.equal(unlinked.updatedAt, '2026-12-26');
  assert.equal(unlinked.id, 't_single');
  assert.equal(unlinked.plannerId, ctx.p1Id);
  assert.equal(unlinked.subjectId, ctx.subP1Id);
  assert.equal(unlinked.chapterId, ctx.chP1Id);
  assert.equal(unlinked.status, 'in_progress');
  assert.equal(unlinked.estimatedMinutes, 75);
  assert.equal(unlinked.actualMinutes, 30);
  assert.equal(unlinked.date, '2026-12-10');
  assert.equal(unlinked.originalDate, '2026-12-09');
  assert.equal(unlinked.sequence, 2);
  assert.strictEqual(after.dailyPlans, ws.dailyPlans);
  assert.strictEqual(after.taskHistory, ws.taskHistory);
  assert.equal(JSON.stringify(ws), snapshot);

  // Case 13: updateTaskInWorkspace can now change subjectId and chapterId cleanly
  const moved = updateTaskInWorkspace(
    after,
    't_single',
    { subjectId: ctx.subP1bId, chapterId: ctx.chP1bId },
    '2026-12-27'
  );
  assert.notStrictEqual(moved, after);
  assert.equal(moved.tasks[0].subjectId, ctx.subP1bId);
  assert.equal(moved.tasks[0].chapterId, ctx.chP1bId);
  assert.equal(moved.tasks[0].lectureId, undefined);
});

test('0.2B.7A: applyDeleteLectureToWorkspace unlinks multiple mixed-status and cross-planner tasks without modifying unrelated records', () => {
  const ctx = buildTwoPlannerWorkspace();
  const linkedPending = makeLinkedTask('u_c03', 't_p', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'pending', {
    date: '2026-12-10',
    originalDate: '2026-12-08',
    estimatedMinutes: 45,
    actualMinutes: 0,
    sequence: 0,
    updatedAt: '2026-12-08',
  });
  const linkedInProg = makeLinkedTask('u_c03', 't_i', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'in_progress', {
    date: '2026-12-11',
    originalDate: '2026-12-09',
    estimatedMinutes: 60,
    actualMinutes: 25,
    sequence: 1,
    updatedAt: '2026-12-09',
  });
  const linkedDone = makeLinkedTask('u_c03', 't_c', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'completed', {
    date: '2026-12-12',
    originalDate: '2026-12-10',
    estimatedMinutes: 90,
    actualMinutes: 85,
    sequence: 2,
    updatedAt: '2026-12-10',
  });
  const linkedSkipped = makeLinkedTask('u_c03', 't_s', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'skipped', {
    date: '2026-12-13',
    originalDate: '2026-12-11',
    estimatedMinutes: 30,
    actualMinutes: 5,
    sequence: 3,
    skipReason: 'Already knew topic',
    updatedAt: '2026-12-11',
  });
  const linkedDeferred = makeLinkedTask('u_c03', 't_d', ctx.p1Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'deferred', {
    date: '2026-12-14',
    originalDate: '2026-12-12',
    estimatedMinutes: 50,
    actualMinutes: 10,
    sequence: 4,
    updatedAt: '2026-12-12',
  });
  const foreignLegacyTask = makeLinkedTask('u_c03', 't_foreign_lec', ctx.p2Id, ctx.subP2Id, ctx.chP2Id, ctx.lecP1Id, 'completed', {
    date: '2026-12-15',
    originalDate: '2026-12-13',
    estimatedMinutes: 40,
    actualMinutes: 40,
    sequence: 5,
    updatedAt: '2026-12-13',
  });
  const unrelatedTask = makeLinkedTask('u_c03', 't_other', ctx.p2Id, ctx.subP2Id, ctx.chP2Id, ctx.lecP2Id, 'pending', {
    date: '2026-12-16',
    originalDate: '2026-12-16',
    estimatedMinutes: 60,
    actualMinutes: 0,
    sequence: 0,
    updatedAt: '2026-12-16',
  });

  const histEntry: TaskHistoryEntry = {
    id: 'h_orig',
    userId: 'u_c03',
    plannerId: ctx.p1Id,
    taskId: 't_c',
    taskTitle: 'Task t_c',
    action: 'completed',
    fromStatus: 'in_progress',
    toStatus: 'completed',
    timestamp: '2026-12-12T10:00:00.000Z',
  };
  const dp: DailyPlan = {
    id: 'dp_mix',
    userId: 'u_c03',
    plannerId: ctx.p1Id,
    date: '2026-12-10',
    capacityMinutes: 300,
    taskIds: ['t_p', 't_i', 't_c', 't_s', 't_d', 't_other'],
    isLocked: false,
    createdAt: '2026-12-10',
    updatedAt: '2026-12-10',
  };

  const ws: StudyWorkspaceState = {
    ...ctx.ws,
    tasks: [linkedPending, linkedInProg, linkedDone, linkedSkipped, linkedDeferred, foreignLegacyTask, unrelatedTask],
    dailyPlans: [dp],
    taskHistory: [histEntry],
  };
  const originalTargets = [linkedPending, linkedInProg, linkedDone, linkedSkipped, linkedDeferred, foreignLegacyTask];
  const snapshot = JSON.stringify(ws);

  const after = applyDeleteLectureToWorkspace(ws, ctx.lecP1Id, '2026-12-28');
  assert.equal(after.lectures.some((l) => l.id === ctx.lecP1Id), false);
  // Unrelated lecture remains untouched (exact ref)
  assert.strictEqual(
    after.lectures.find((l) => l.id === ctx.lecP2Id),
    ws.lectures.find((l) => l.id === ctx.lecP2Id)
  );
  // Unrelated task remains untouched (exact ref)
  assert.strictEqual(
    after.tasks.find((t) => t.id === 't_other'),
    unrelatedTask
  );
  // DailyPlan and taskHistory preserved unchanged (exact refs)
  assert.strictEqual(after.dailyPlans, ws.dailyPlans);
  assert.deepEqual(after.dailyPlans[0].taskIds, ['t_p', 't_i', 't_c', 't_s', 't_d', 't_other']);
  assert.strictEqual(after.taskHistory, ws.taskHistory);
  assert.deepEqual(after.taskHistory, [histEntry]);

  // Every affected task (including legacy cross-planner task) is unlinked with exact field preservation
  for (const orig of originalTargets) {
    const updated = after.tasks.find((t) => t.id === orig.id);
    assert.ok(updated, `Expected task ${orig.id} to be preserved`);
    assert.equal(updated.lectureId, undefined);
    assert.equal(updated.updatedAt, '2026-12-28');
    assert.equal(updated.plannerId, orig.plannerId);
    assert.equal(updated.subjectId, orig.subjectId);
    assert.equal(updated.chapterId, orig.chapterId);
    assert.equal(updated.status, orig.status);
    assert.equal(updated.estimatedMinutes, orig.estimatedMinutes);
    assert.equal(updated.actualMinutes, orig.actualMinutes);
    assert.equal(updated.date, orig.date);
    assert.equal(updated.originalDate, orig.originalDate);
    assert.equal(updated.sequence, orig.sequence);
    assert.equal(updated.skipReason, orig.skipReason);
  }

  // Input workspace untouched
  assert.equal(JSON.stringify(ws), snapshot);
});

// ============================================================================
// Task 0.2B.7B Regression Tests (D-02A, D-02B, Amendment 01)
// ============================================================================

test('0.2B.7B (D-02A): applyDeleteSubjectToWorkspace returns exact prev reference when subjectId is missing', () => {
  const ctx = buildTwoPlannerWorkspace();
  const snapshot = JSON.stringify(ctx.ws);

  const after = applyDeleteSubjectToWorkspace(ctx.ws, 'sub_does_not_exist', '2026-12-29');
  assert.strictEqual(after, ctx.ws);
  assert.equal(JSON.stringify(ctx.ws), snapshot);

  const afterNoNow = applyDeleteSubjectToWorkspace(ctx.ws, 'sub_does_not_exist');
  assert.strictEqual(afterNoNow, ctx.ws);
});

test('0.2B.7B (D-02A): cascades target-planner records, cleans cross-planner prerequisites and TestRecords, reconciles surviving lectures without resurrection, and keeps DailyPlan tombstones and taskHistory', () => {
  const ctx = buildTwoPlannerWorkspace();
  const { ws, p1Id, p2Id, examP1Id, subP1Id, subP1bId, subP2Id, chP1Id, chP1bId, chP2Id, lecP1Id, lecP2Id } = ctx;

  const chP1Extra: Chapter = {
    ...ws.chapters[0],
    id: 'ch_p1_extra',
    plannerId: p1Id,
    subjectId: subP1Id,
    title: 'Matrices P1',
    prerequisiteIds: [],
    updatedAt: '2026-12-01',
  };
  // Put surviving chapters BEFORE removed chapters to test order independence
  const chSurvivingP1: Chapter = {
    ...ws.chapters.find((c) => c.id === chP1bId)!,
    prerequisiteIds: [chP1Id, 'ch_p1_extra'],
    updatedAt: '2026-12-02',
  };
  const chSurvivingP2: Chapter = {
    ...ws.chapters.find((c) => c.id === chP2Id)!,
    prerequisiteIds: [chP1Id, 'ch_p1_extra'],
    updatedAt: '2026-12-03',
  };
  const chUnchanged: Chapter = {
    ...ws.chapters.find((c) => c.id === chP1bId)!,
    id: 'ch_p1_unchanged',
    prerequisiteIds: [],
    updatedAt: '2026-12-04',
  };
  const chRemovedP1 = ws.chapters.find((c) => c.id === chP1Id)!;

  // Surviving same-planner lecture (belongs to subP1bId / chP1bId)
  const lecSurvivingP1: Lecture = {
    ...ws.lectures.find((l) => l.id === lecP1Id)!,
    id: 'lec_p1_surv',
    plannerId: p1Id,
    subjectId: subP1bId,
    chapterId: chP1bId,
    status: 'in_progress',
    durationMinutes: 60,
    watchedMinutes: 20,
    resumePositionMinutes: 20,
    updatedAt: '2026-12-05',
  };
  const lecRemovedP1 = ws.lectures.find((l) => l.id === lecP1Id)!;
  const lecUnrelatedP2 = ws.lectures.find((l) => l.id === lecP2Id)!;

  // Deleted same-planner lecture whose chapterId points to a removed chapter despite mismatched subjectId
  const lecMismatchedSameP1: Lecture = {
    ...lecRemovedP1,
    id: 'lec_p1_mismatch_ch',
    subjectId: subP1bId,
    chapterId: chP1Id,
  };

  // Tasks:
  // 1. Deleted task in subP1Id linked to lecRemovedP1
  const tDelSub = makeLinkedTask('u_c03', 't_del_sub', p1Id, subP1Id, chP1Id, lecRemovedP1.id, 'pending', {
    updatedAt: '2026-12-05',
  });
  // 2. Deleted task in subP1Id linked to surviving lecture lecSurvivingP1 (pending) -> remaining task is completed => lecSurvivingP1 reconciles to completed!
  const tDelLinkedSurv = makeLinkedTask('u_c03', 't_del_surv_lec', p1Id, subP1Id, chP1Id, lecSurvivingP1.id, 'pending', {
    updatedAt: '2026-12-05',
  });
  // 3. Surviving task linked to lecSurvivingP1 (completed)
  const tSurvCompleted = makeLinkedTask('u_c03', 't_surv_done', p1Id, subP1bId, chP1bId, lecSurvivingP1.id, 'completed', {
    estimatedMinutes: 60,
    actualMinutes: 60,
    updatedAt: '2026-12-05',
  });
  // 4. Unaffected task in P2
  const tUnaffectedP2 = makeLinkedTask('u_c03', 't_p2_ok', p2Id, subP2Id, chP2Id, lecUnrelatedP2.id, 'pending', {
    updatedAt: '2026-12-05',
  });

  const basePr: PracticeRecord = {
    id: 'pr_p1_del',
    userId: 'u_c03',
    plannerId: p1Id,
    subjectId: subP1Id,
    chapterId: chP1Id,
    title: 'DPP 1',
    practiceType: 'dpp',
    totalQuestions: 10,
    attemptedQuestions: 10,
    correctAnswers: 8,
    incorrectAnswers: 2,
    skippedQuestions: 0,
    difficulty: 'medium',
    status: 'completed',
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };
  const prP1MismatchCh: PracticeRecord = {
    ...basePr,
    id: 'pr_p1_mismatch_ch',
    subjectId: subP1bId,
    chapterId: chP1Id,
  };
  const prP1Keep: PracticeRecord = {
    ...basePr,
    id: 'pr_p1_keep',
    subjectId: subP1bId,
    chapterId: chP1bId,
  };

  const baseRev: RevisionRecord = {
    id: 'rev_p1_del',
    userId: 'u_c03',
    plannerId: p1Id,
    subjectId: subP1Id,
    chapterId: chP1Id,
    topicTitle: 'Limits',
    cycleNumber: 1,
    intervalDays: 3,
    dueDate: '2026-12-12',
    status: 'pending',
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };
  const revP1MismatchCh: RevisionRecord = {
    ...baseRev,
    id: 'rev_p1_mismatch_ch',
    subjectId: subP1bId,
    chapterId: chP1Id,
  };
  const revP1Keep: RevisionRecord = {
    ...baseRev,
    id: 'rev_p1_keep',
    subjectId: subP1bId,
    chapterId: chP1bId,
  };

  const testAffectedP1: TestRecord = {
    ...ws.tests[0],
    id: 'test_p1_multi',
    plannerId: p1Id,
    examProfileId: examP1Id,
    subjectIds: [subP1Id, subP1bId],
    chapterIds: [chP1Id, chP1bId, 'ch_p1_extra'],
    obtainedMarks: 72,
    maxMarks: 100,
    auditHistory: [{ id: 'aud_1', editedAt: '2026-12-02T00:00:00.000Z', summary: 'Scored 72' }],
    updatedAt: '2026-12-02',
  };
  const testAffectedP2: TestRecord = {
    ...testAffectedP1,
    id: 'test_p2_corrupt',
    plannerId: p2Id,
    examProfileId: ctx.examP2Id,
    subjectIds: [subP1Id, subP2Id],
    chapterIds: [chP1Id, chP2Id],
    obtainedMarks: 88,
    auditHistory: [{ id: 'aud_2', editedAt: '2026-12-03T00:00:00.000Z', summary: 'Scored 88' }],
    updatedAt: '2026-12-03',
  };
  const testUnchanged: TestRecord = {
    ...testAffectedP1,
    id: 'test_unchanged',
    plannerId: p1Id,
    subjectIds: [subP1bId],
    chapterIds: [chP1bId],
    updatedAt: '2026-12-04',
  };

  const dp: DailyPlan = {
    id: 'dp_sub_del',
    userId: 'u_c03',
    plannerId: p1Id,
    date: '2026-12-10',
    capacityMinutes: 300,
    taskIds: ['t_del_sub', 't_del_surv_lec', 't_surv_done', 't_p2_ok'],
    isLocked: false,
    createdAt: '2026-12-10',
    updatedAt: '2026-12-10',
  };
  const histEntry: TaskHistoryEntry = {
    id: 'h_keep_sub',
    userId: 'u_c03',
    plannerId: p1Id,
    taskId: 't_del_sub',
    taskTitle: 'Task t_del_sub',
    action: 'created',
    toStatus: 'pending',
    timestamp: '2026-12-10T00:00:00.000Z',
  };

  const state: StudyWorkspaceState = {
    ...ws,
    chapters: [chSurvivingP1, chSurvivingP2, chUnchanged, chRemovedP1, chP1Extra],
    lectures: [lecSurvivingP1, lecRemovedP1, lecMismatchedSameP1, lecUnrelatedP2],
    tasks: [tDelSub, tDelLinkedSurv, tSurvCompleted, tUnaffectedP2],
    practiceRecords: [basePr, prP1MismatchCh, prP1Keep],
    revisionRecords: [baseRev, revP1MismatchCh, revP1Keep],
    tests: [testAffectedP1, testAffectedP2, testUnchanged],
    dailyPlans: [dp],
    taskHistory: [histEntry],
  };
  const snapshot = JSON.stringify(state);

  const after = applyDeleteSubjectToWorkspace(state, subP1Id, '2026-12-29');

  // Target subject & same-planner chapters removed
  assert.equal(after.subjects.some((s) => s.id === subP1Id), false);
  assert.equal(after.chapters.some((c) => c.id === chP1Id || c.id === 'ch_p1_extra'), false);

  // Prerequisites cleaned across planners; unchanged chapter keeps exact ref
  const nextChP1b = after.chapters.find((c) => c.id === chP1bId)!;
  assert.deepEqual(nextChP1b.prerequisiteIds, []);
  assert.equal(nextChP1b.updatedAt, '2026-12-29');
  const nextChP2 = after.chapters.find((c) => c.id === chP2Id)!;
  assert.deepEqual(nextChP2.prerequisiteIds, []);
  assert.equal(nextChP2.updatedAt, '2026-12-29');
  assert.strictEqual(after.chapters.find((c) => c.id === 'ch_p1_unchanged'), chUnchanged);

  // Lectures cascaded and NOT resurrected; surviving lecture reconciled to completed per 0.2B.6
  assert.equal(after.lectures.some((l) => l.id === lecRemovedP1.id), false);
  assert.equal(after.lectures.some((l) => l.id === lecMismatchedSameP1.id), false);
  const nextSurvLec = after.lectures.find((l) => l.id === lecSurvivingP1.id)!;
  assert.equal(nextSurvLec.status, 'completed');
  assert.equal(nextSurvLec.watchedMinutes, 60);
  assert.equal(nextSurvLec.resumePositionMinutes, 60);
  assert.equal(nextSurvLec.updatedAt, '2026-12-29');
  assert.strictEqual(after.lectures.find((l) => l.id === lecUnrelatedP2.id), lecUnrelatedP2);

  // Practice & Revision same-planner cascades (including mismatched chapterId)
  assert.deepEqual(after.practiceRecords.map((p) => p.id), ['pr_p1_keep']);
  assert.deepEqual(after.revisionRecords.map((r) => r.id), ['rev_p1_keep']);

  // Unaffected tasks preserve exact ref
  assert.strictEqual(after.tasks.find((t) => t.id === 't_surv_done'), tSurvCompleted);
  assert.strictEqual(after.tasks.find((t) => t.id === 't_p2_ok'), tUnaffectedP2);

  // TestRecords preserved across planners with deleted IDs stripped, scores & auditHistory intact
  const nextTestP1 = after.tests.find((t) => t.id === 'test_p1_multi')!;
  assert.deepEqual(nextTestP1.subjectIds, [subP1bId]);
  assert.deepEqual(nextTestP1.chapterIds, [chP1bId]);
  assert.equal(nextTestP1.obtainedMarks, 72);
  assert.deepEqual(nextTestP1.auditHistory, testAffectedP1.auditHistory);
  assert.equal(nextTestP1.updatedAt, '2026-12-29');

  const nextTestP2 = after.tests.find((t) => t.id === 'test_p2_corrupt')!;
  assert.deepEqual(nextTestP2.subjectIds, [subP2Id]);
  assert.deepEqual(nextTestP2.chapterIds, [chP2Id]);
  assert.equal(nextTestP2.obtainedMarks, 88);
  assert.deepEqual(nextTestP2.auditHistory, testAffectedP2.auditHistory);
  assert.equal(nextTestP2.updatedAt, '2026-12-29');

  assert.strictEqual(after.tests.find((t) => t.id === 'test_unchanged'), testUnchanged);

  // Subsequent mutations on previously blocked chapter/test succeed
  const editedCh = updateChapterInWorkspace(after, chP1bId, { prerequisiteIds: [] }, '2026-12-30');
  assert.notStrictEqual(editedCh, after);
  assert.equal(editedCh.chapters.find((c) => c.id === chP1bId)!.updatedAt, '2026-12-30');

  const editedTest = updateTestRecordInWorkspace(
    after,
    'test_p1_multi',
    { subjectIds: [subP1bId], chapterIds: [chP1bId], examProfileId: examP1Id },
    { auditId: 'aud_sub_edit', now: '2026-12-30' }
  );
  assert.notStrictEqual(editedTest, after);
  assert.equal(editedTest.tests.find((t) => t.id === 'test_p1_multi')!.updatedAt, '2026-12-30');

  // DailyPlan pruned & tombstones recorded only for cascade-deleted tasks; taskHistory untouched
  assert.deepEqual(after.dailyPlans[0].taskIds, ['t_surv_done', 't_p2_ok']);
  assert.deepEqual([...(after.dailyPlans[0].removedTaskIds ?? [])].sort(), ['t_del_sub', 't_del_surv_lec']);
  assert.strictEqual(after.taskHistory, state.taskHistory);
  assert.equal(JSON.stringify(state), snapshot);
});

test('0.2B.7B (D-02A + Amendment 01): preserves mismatched same-planner and foreign-planner StudyTasks with combined subjectId/chapterId/lectureId cleanup, preserves foreign-planner required-FK records, and supports 2-arg call', () => {
  const ctx = buildTwoPlannerWorkspace();
  const { ws, p1Id, p2Id, subP1Id, subP1bId, subP2Id, chP1Id, chP1bId, chP2Id, lecP1Id, lecP2Id } = ctx;

  // Foreign-planner Chapter, Lecture, PracticeRecord, RevisionRecord with corrupted FKs -> MUST be preserved
  const chForeignCorrupt: Chapter = {
    ...ws.chapters.find((c) => c.id === chP2Id)!,
    id: 'ch_p2_corrupt',
    plannerId: p2Id,
    subjectId: subP1Id,
    prerequisiteIds: [chP1Id],
    updatedAt: '2026-12-01',
  };
  const lecForeignCorrupt: Lecture = {
    ...ws.lectures.find((l) => l.id === lecP2Id)!,
    id: 'lec_p2_corrupt',
    plannerId: p2Id,
    subjectId: subP1Id,
    chapterId: chP1Id,
    status: 'in_progress',
    updatedAt: '2026-12-01',
  };
  const prForeignCorrupt: PracticeRecord = {
    id: 'pr_p2_corrupt',
    userId: 'u_c03',
    plannerId: p2Id,
    subjectId: subP1Id,
    chapterId: chP1Id,
    title: 'Foreign Practice',
    practiceType: 'pyq',
    totalQuestions: 20,
    attemptedQuestions: 10,
    correctAnswers: 8,
    incorrectAnswers: 2,
    skippedQuestions: 0,
    difficulty: 'hard',
    status: 'pending',
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };
  const revForeignCorrupt: RevisionRecord = {
    id: 'rev_p2_corrupt',
    userId: 'u_c03',
    plannerId: p2Id,
    subjectId: subP1Id,
    chapterId: chP1Id,
    topicTitle: 'Foreign Rev',
    cycleNumber: 1,
    intervalDays: 7,
    dueDate: '2026-12-15',
    status: 'pending',
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };

  // Same-planner task pointing to subP1Id (deleted) & lecForeignCorrupt (foreign-planner!) must NOT reconcile lecForeignCorrupt
  const tDelP1LinkingForeignLec = makeLinkedTask('u_c03', 't_p1_del_fk_lec', p1Id, subP1Id, chP1Id, lecForeignCorrupt.id, 'pending', {
    updatedAt: '2026-12-05',
  });
  // Surviving same-planner mismatched task (subjectId !== subP1Id, chapterId = chP1Id, lectureId = lecP1Id)
  const tSameMismatch = makeLinkedTask('u_c03', 't_same_mismatch', p1Id, subP1bId, chP1Id, lecP1Id, 'in_progress', {
    estimatedMinutes: 75,
    actualMinutes: 30,
    date: '2026-12-11',
    originalDate: '2026-12-09',
    sequence: 3,
    skipReason: undefined,
    updatedAt: '2026-12-06',
  });
  // Surviving same-planner task with subjectId = undefined, chapterId = chP1Id
  const tNoSub = {
    ...makeLinkedTask('u_c03', 't_no_sub', p1Id, subP1bId, chP1Id, undefined, 'deferred', {
      estimatedMinutes: 40,
      actualMinutes: 10,
      updatedAt: '2026-12-06',
    }),
    subjectId: undefined,
  };
  // Surviving foreign-planner task with corrupted subjectId ONLY (Amendment 01)
  const tForeignSubOnly = makeLinkedTask('u_c03', 't_foreign_sub_only', p2Id, subP1Id, chP2Id, lecP2Id, 'completed', {
    estimatedMinutes: 50,
    actualMinutes: 50,
    date: '2026-12-12',
    originalDate: '2026-12-10',
    sequence: 2,
    updatedAt: '2026-12-07',
  });
  // Surviving foreign-planner task with ALL THREE corrupted refs (Amendment 01 combined update)
  const tForeignAllThree = makeLinkedTask('u_c03', 't_foreign_all_three', p2Id, subP1Id, chP1Id, lecP1Id, 'skipped', {
    estimatedMinutes: 45,
    actualMinutes: 5,
    date: '2026-12-13',
    originalDate: '2026-12-11',
    sequence: 4,
    skipReason: 'Keep my skip note',
    updatedAt: '2026-12-08',
  });
  // Surviving unaffected task
  const tUnaffected = makeLinkedTask('u_c03', 't_unaffected', p1Id, subP1bId, chP1bId, undefined, 'pending', {
    updatedAt: '2026-12-09',
  });

  const dp: DailyPlan = {
    id: 'dp_amend01',
    userId: 'u_c03',
    plannerId: p2Id,
    date: '2026-12-12',
    capacityMinutes: 300,
    taskIds: ['t_p1_del_fk_lec', 't_same_mismatch', 't_no_sub', 't_foreign_sub_only', 't_foreign_all_three', 't_unaffected'],
    isLocked: false,
    createdAt: '2026-12-12',
    updatedAt: '2026-12-12',
  };
  const histEntry: TaskHistoryEntry = {
    id: 'h_amend01',
    userId: 'u_c03',
    plannerId: p2Id,
    taskId: 't_foreign_all_three',
    taskTitle: 'Task t_foreign_all_three',
    action: 'skipped',
    fromStatus: 'pending',
    toStatus: 'skipped',
    reason: 'Keep my skip note',
    timestamp: '2026-12-13T00:00:00.000Z',
  };

  const state: StudyWorkspaceState = {
    ...ws,
    chapters: [...ws.chapters, chForeignCorrupt],
    lectures: [...ws.lectures, lecForeignCorrupt],
    tasks: [tDelP1LinkingForeignLec, tSameMismatch, tNoSub, tForeignSubOnly, tForeignAllThree, tUnaffected],
    practiceRecords: [prForeignCorrupt],
    revisionRecords: [revForeignCorrupt],
    dailyPlans: [dp],
    taskHistory: [histEntry],
  };

  const after = applyDeleteSubjectToWorkspace(state, subP1Id, '2026-12-29');

  // Foreign-planner required-FK records are preserved
  const nextChForeign = after.chapters.find((c) => c.id === 'ch_p2_corrupt')!;
  assert.ok(nextChForeign);
  assert.deepEqual(nextChForeign.prerequisiteIds, []);
  assert.equal(nextChForeign.updatedAt, '2026-12-29');
  assert.strictEqual(after.lectures.find((l) => l.id === 'lec_p2_corrupt'), lecForeignCorrupt);
  assert.strictEqual(after.practiceRecords.find((p) => p.id === 'pr_p2_corrupt'), prForeignCorrupt);
  assert.strictEqual(after.revisionRecords.find((r) => r.id === 'rev_p2_corrupt'), revForeignCorrupt);

  // Only target-planner task deleted
  assert.equal(after.tasks.some((t) => t.id === 't_p1_del_fk_lec'), false);

  // Mismatched same-planner task preserved; subjectId kept, chapterId/lectureId cleared
  const nextSameMismatch = after.tasks.find((t) => t.id === 't_same_mismatch')!;
  assert.equal(nextSameMismatch.subjectId, subP1bId);
  assert.equal(nextSameMismatch.chapterId, undefined);
  assert.equal(nextSameMismatch.lectureId, undefined);
  assert.equal(nextSameMismatch.updatedAt, '2026-12-29');
  assert.equal(nextSameMismatch.status, 'in_progress');
  assert.equal(nextSameMismatch.estimatedMinutes, 75);
  assert.equal(nextSameMismatch.actualMinutes, 30);
  assert.equal(nextSameMismatch.date, '2026-12-11');
  assert.equal(nextSameMismatch.originalDate, '2026-12-09');
  assert.equal(nextSameMismatch.sequence, 3);

  // subjectId: undefined task preserved with chapterId cleared
  const nextNoSub = after.tasks.find((t) => t.id === 't_no_sub')!;
  assert.equal(nextNoSub.subjectId, undefined);
  assert.equal(nextNoSub.chapterId, undefined);
  assert.equal(nextNoSub.status, 'deferred');
  assert.equal(nextNoSub.updatedAt, '2026-12-29');

  // Amendment 01: foreign-planner subject-only task clears ONLY subjectId
  const nextForeignSubOnly = after.tasks.find((t) => t.id === 't_foreign_sub_only')!;
  assert.equal(nextForeignSubOnly.subjectId, undefined);
  assert.equal(nextForeignSubOnly.chapterId, chP2Id);
  assert.equal(nextForeignSubOnly.lectureId, lecP2Id);
  assert.equal(nextForeignSubOnly.status, 'completed');
  assert.equal(nextForeignSubOnly.estimatedMinutes, 50);
  assert.equal(nextForeignSubOnly.actualMinutes, 50);
  assert.equal(nextForeignSubOnly.updatedAt, '2026-12-29');

  // Amendment 01: foreign-planner all-three task clears all three in one update
  const nextForeignAllThree = after.tasks.find((t) => t.id === 't_foreign_all_three')!;
  assert.equal(nextForeignAllThree.subjectId, undefined);
  assert.equal(nextForeignAllThree.chapterId, undefined);
  assert.equal(nextForeignAllThree.lectureId, undefined);
  assert.equal(nextForeignAllThree.status, 'skipped');
  assert.equal(nextForeignAllThree.skipReason, 'Keep my skip note');
  assert.equal(nextForeignAllThree.estimatedMinutes, 45);
  assert.equal(nextForeignAllThree.actualMinutes, 5);
  assert.equal(nextForeignAllThree.sequence, 4);
  assert.equal(nextForeignAllThree.updatedAt, '2026-12-29');

  // Unaffected task keeps exact ref
  assert.strictEqual(after.tasks.find((t) => t.id === 't_unaffected'), tUnaffected);

  // DailyPlan tombstones ONLY for cascade-deleted task; preserved tasks stay in taskIds; taskHistory untouched
  assert.deepEqual(after.dailyPlans[0].taskIds, [
    't_same_mismatch',
    't_no_sub',
    't_foreign_sub_only',
    't_foreign_all_three',
    't_unaffected',
  ]);
  assert.deepEqual(after.dailyPlans[0].removedTaskIds, ['t_p1_del_fk_lec']);
  assert.strictEqual(after.taskHistory, state.taskHistory);

  // 2-arg backward compatibility: clears FKs without throwing or blanking existing updatedAt
  const afterTwoArg = applyDeleteSubjectToWorkspace(state, subP1Id);
  const twoArgForeign = afterTwoArg.tasks.find((t) => t.id === 't_foreign_all_three')!;
  assert.equal(twoArgForeign.subjectId, undefined);
  assert.equal(twoArgForeign.chapterId, undefined);
  assert.equal(twoArgForeign.lectureId, undefined);
  assert.equal(twoArgForeign.updatedAt, '2026-12-08');
});

test('0.2B.7B (Amendment 01): cleared subjectId/chapterId/lectureId on surviving StudyTask syncs cleanly and hydrates back as undefined', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'u_c03';
  sim.currentAuth = { uid, emailVerified: true };

  const ctx = buildTwoPlannerWorkspace();
  const tForeignCorrupt = makeLinkedTask(uid, 't_sync_foreign', ctx.p2Id, ctx.subP1Id, ctx.chP1Id, ctx.lecP1Id, 'in_progress', {
    updatedAt: '2026-12-08',
  });
  const initial: StudyWorkspaceState = {
    ...ctx.ws,
    tasks: [tForeignCorrupt],
  };

  await syncWorkspaceWithRuntime(uid, initial, transport, runtime, SIM_SENTINELS, storage);

  const deleted = applyDeleteSubjectToWorkspace(initial, ctx.subP1Id, '2026-12-29');
  const clearedTask = deleted.tasks.find((t) => t.id === 't_sync_foreign')!;
  assert.equal(clearedTask.subjectId, undefined);
  assert.equal(clearedTask.chapterId, undefined);
  assert.equal(clearedTask.lectureId, undefined);

  reconcilePendingDeletionsFromState(uid, initial, deleted, runtime.tracker, storage);
  await syncWorkspaceWithRuntime(uid, deleted, transport, runtime, SIM_SENTINELS, storage);

  const rawStoredTask = sim.docs.get(`users/${uid}/tasks/t_sync_foreign`);
  assert.ok(rawStoredTask);
  assert.equal(rawStoredTask.subjectId, '');
  assert.equal(rawStoredTask.chapterId, '');
  assert.equal(rawStoredTask.lectureId, '');

  const freshRuntime = createWorkspaceSyncRuntime();
  const loaded = await loadCloudWorkspaceCore(uid, transport, freshRuntime.tracker);
  assert.ok(loaded && loaded.tasks);
  const hydratedTask = loaded.tasks.find((t) => t.id === 't_sync_foreign')!;
  assert.equal(hydratedTask.subjectId, undefined);
  assert.equal(hydratedTask.chapterId, undefined);
  assert.equal(hydratedTask.lectureId, undefined);
  assert.equal(hydratedTask.status, 'in_progress');
});

test('0.2B.7B (D-02B): applyDeleteChapterToWorkspace returns exact prev reference when chapterId is missing', () => {
  const ctx = buildTwoPlannerWorkspace();
  const snapshot = JSON.stringify(ctx.ws);

  const after = applyDeleteChapterToWorkspace(ctx.ws, 'ch_does_not_exist', '2026-12-29');
  assert.strictEqual(after, ctx.ws);
  assert.equal(JSON.stringify(ctx.ws), snapshot);
});

test('0.2B.7B (D-02B): cascades target-planner records, cleans cross-planner prerequisites and TestRecords, preserves foreign-planner records, clears dangling task refs, and reconciles surviving lectures without resurrection', () => {
  const ctx = buildTwoPlannerWorkspace();
  const { ws, p1Id, p2Id, examP1Id, examP2Id, subP1Id, subP1bId, subP2Id, chP1Id, chP1bId, chP2Id, lecP1Id, lecP2Id } = ctx;

  const chSurvP1: Chapter = {
    ...ws.chapters.find((c) => c.id === chP1bId)!,
    prerequisiteIds: [chP1Id],
    updatedAt: '2026-12-02',
  };
  const chSurvP2: Chapter = {
    ...ws.chapters.find((c) => c.id === chP2Id)!,
    prerequisiteIds: [chP1Id],
    updatedAt: '2026-12-03',
  };
  const chUnchanged: Chapter = {
    ...ws.chapters.find((c) => c.id === chP1bId)!,
    id: 'ch_p1_keep_ref',
    prerequisiteIds: [],
    updatedAt: '2026-12-04',
  };
  const chRemoved = ws.chapters.find((c) => c.id === chP1Id)!;

  const lecRemoved = ws.lectures.find((l) => l.id === lecP1Id)!;
  const lecSurvivingP1: Lecture = {
    ...lecRemoved,
    id: 'lec_p1_surv_ch',
    subjectId: subP1bId,
    chapterId: chP1bId,
    status: 'in_progress',
    durationMinutes: 60,
    watchedMinutes: 15,
    resumePositionMinutes: 15,
    updatedAt: '2026-12-05',
  };
  const lecForeignCorrupt: Lecture = {
    ...ws.lectures.find((l) => l.id === lecP2Id)!,
    id: 'lec_p2_ch_corrupt',
    plannerId: p2Id,
    subjectId: subP2Id,
    chapterId: chP1Id,
    status: 'not_started',
    updatedAt: '2026-12-05',
  };
  const lecUnrelatedP2 = ws.lectures.find((l) => l.id === lecP2Id)!;

  // Target-planner task linked to surviving lecture (reconciles lecSurvivingP1 to completed when deleted)
  const tDelP1 = makeLinkedTask('u_c03', 't_del_ch_p1', p1Id, subP1Id, chP1Id, lecSurvivingP1.id, 'pending', {
    updatedAt: '2026-12-05',
  });
  const tSurvCompleted = makeLinkedTask('u_c03', 't_surv_ch_done', p1Id, subP1bId, chP1bId, lecSurvivingP1.id, 'completed', {
    estimatedMinutes: 60,
    actualMinutes: 60,
    updatedAt: '2026-12-05',
  });
  // Foreign-planner task referencing deleted chapterId and deleted lectureId -> MUST be preserved & cleared
  const tForeignCorrupt = makeLinkedTask('u_c03', 't_foreign_ch_corrupt', p2Id, subP2Id, chP1Id, lecRemoved.id, 'in_progress', {
    estimatedMinutes: 45,
    actualMinutes: 20,
    date: '2026-12-14',
    originalDate: '2026-12-12',
    sequence: 1,
    updatedAt: '2026-12-06',
  });
  const tUnaffected = makeLinkedTask('u_c03', 't_ch_unaffected', p2Id, subP2Id, chP2Id, lecUnrelatedP2.id, 'pending', {
    updatedAt: '2026-12-06',
  });

  const prDelP1: PracticeRecord = {
    id: 'pr_ch_del',
    userId: 'u_c03',
    plannerId: p1Id,
    subjectId: subP1Id,
    chapterId: chP1Id,
    title: 'Chapter DPP',
    practiceType: 'dpp',
    totalQuestions: 10,
    attemptedQuestions: 5,
    correctAnswers: 4,
    incorrectAnswers: 1,
    skippedQuestions: 0,
    difficulty: 'easy',
    status: 'pending',
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };
  const prForeignCorrupt: PracticeRecord = {
    ...prDelP1,
    id: 'pr_ch_foreign',
    plannerId: p2Id,
    subjectId: subP2Id,
  };
  const revDelP1: RevisionRecord = {
    id: 'rev_ch_del',
    userId: 'u_c03',
    plannerId: p1Id,
    subjectId: subP1Id,
    chapterId: chP1Id,
    topicTitle: 'Ch Rev',
    cycleNumber: 1,
    intervalDays: 3,
    dueDate: '2026-12-12',
    status: 'pending',
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };
  const revForeignCorrupt: RevisionRecord = {
    ...revDelP1,
    id: 'rev_ch_foreign',
    plannerId: p2Id,
    subjectId: subP2Id,
  };

  const testP1: TestRecord = {
    ...ws.tests[0],
    id: 'test_ch_p1',
    plannerId: p1Id,
    examProfileId: examP1Id,
    subjectIds: [subP1Id],
    chapterIds: [chP1Id, chP1bId],
    obtainedMarks: 65,
    auditHistory: [{ id: 'aud_ch_1', editedAt: '2026-12-02T00:00:00.000Z', summary: 'Scored 65' }],
    updatedAt: '2026-12-02',
  };
  const testP2: TestRecord = {
    ...testP1,
    id: 'test_ch_p2',
    plannerId: p2Id,
    examProfileId: examP2Id,
    subjectIds: [subP2Id],
    chapterIds: [chP1Id, chP2Id],
    obtainedMarks: 91,
    auditHistory: [{ id: 'aud_ch_2', editedAt: '2026-12-03T00:00:00.000Z', summary: 'Scored 91' }],
    updatedAt: '2026-12-03',
  };
  const testUnchanged: TestRecord = {
    ...testP1,
    id: 'test_ch_keep',
    chapterIds: [chP1bId],
    updatedAt: '2026-12-04',
  };

  const dp: DailyPlan = {
    id: 'dp_ch_del',
    userId: 'u_c03',
    plannerId: p1Id,
    date: '2026-12-10',
    capacityMinutes: 300,
    taskIds: ['t_del_ch_p1', 't_surv_ch_done', 't_foreign_ch_corrupt', 't_ch_unaffected'],
    isLocked: false,
    createdAt: '2026-12-10',
    updatedAt: '2026-12-10',
  };
  const histEntry: TaskHistoryEntry = {
    id: 'h_ch_keep',
    userId: 'u_c03',
    plannerId: p1Id,
    taskId: 't_del_ch_p1',
    taskTitle: 'Task t_del_ch_p1',
    action: 'created',
    toStatus: 'pending',
    timestamp: '2026-12-10T00:00:00.000Z',
  };

  const state: StudyWorkspaceState = {
    ...ws,
    chapters: [chSurvP1, chSurvP2, chUnchanged, chRemoved],
    lectures: [lecRemoved, lecSurvivingP1, lecForeignCorrupt, lecUnrelatedP2],
    tasks: [tDelP1, tSurvCompleted, tForeignCorrupt, tUnaffected],
    practiceRecords: [prDelP1, prForeignCorrupt],
    revisionRecords: [revDelP1, revForeignCorrupt],
    tests: [testP1, testP2, testUnchanged],
    dailyPlans: [dp],
    taskHistory: [histEntry],
  };
  const snapshot = JSON.stringify(state);

  const after = applyDeleteChapterToWorkspace(state, chP1Id, '2026-12-29');

  // Target chapter removed; prerequisites cleaned across planners; unchanged keeps exact ref
  assert.equal(after.chapters.some((c) => c.id === chP1Id), false);
  assert.deepEqual(after.chapters.find((c) => c.id === chP1bId)!.prerequisiteIds, []);
  assert.equal(after.chapters.find((c) => c.id === chP1bId)!.updatedAt, '2026-12-29');
  assert.deepEqual(after.chapters.find((c) => c.id === chP2Id)!.prerequisiteIds, []);
  assert.equal(after.chapters.find((c) => c.id === chP2Id)!.updatedAt, '2026-12-29');
  assert.strictEqual(after.chapters.find((c) => c.id === 'ch_p1_keep_ref'), chUnchanged);

  // Target-planner lecture deleted (not resurrected); foreign-planner preserved; surviving reconciled
  assert.equal(after.lectures.some((l) => l.id === lecRemoved.id), false);
  assert.strictEqual(after.lectures.find((l) => l.id === 'lec_p2_ch_corrupt'), lecForeignCorrupt);
  assert.strictEqual(after.lectures.find((l) => l.id === lecUnrelatedP2.id), lecUnrelatedP2);
  const nextSurvLec = after.lectures.find((l) => l.id === 'lec_p1_surv_ch')!;
  assert.equal(nextSurvLec.status, 'completed');
  assert.equal(nextSurvLec.watchedMinutes, 60);
  assert.equal(nextSurvLec.updatedAt, '2026-12-29');

  // Target-planner practice/revision deleted; foreign-planner preserved
  assert.deepEqual(after.practiceRecords.map((p) => p.id), ['pr_ch_foreign']);
  assert.strictEqual(after.practiceRecords[0], prForeignCorrupt);
  assert.deepEqual(after.revisionRecords.map((r) => r.id), ['rev_ch_foreign']);
  assert.strictEqual(after.revisionRecords[0], revForeignCorrupt);

  // Foreign-planner task preserved with chapterId & lectureId cleared; unaffected keeps exact ref
  assert.equal(after.tasks.some((t) => t.id === 't_del_ch_p1'), false);
  const nextForeignTask = after.tasks.find((t) => t.id === 't_foreign_ch_corrupt')!;
  assert.equal(nextForeignTask.subjectId, subP2Id);
  assert.equal(nextForeignTask.chapterId, undefined);
  assert.equal(nextForeignTask.lectureId, undefined);
  assert.equal(nextForeignTask.status, 'in_progress');
  assert.equal(nextForeignTask.estimatedMinutes, 45);
  assert.equal(nextForeignTask.actualMinutes, 20);
  assert.equal(nextForeignTask.date, '2026-12-14');
  assert.equal(nextForeignTask.originalDate, '2026-12-12');
  assert.equal(nextForeignTask.sequence, 1);
  assert.equal(nextForeignTask.updatedAt, '2026-12-29');
  assert.strictEqual(after.tasks.find((t) => t.id === 't_surv_ch_done'), tSurvCompleted);
  assert.strictEqual(after.tasks.find((t) => t.id === 't_ch_unaffected'), tUnaffected);

  // TestRecords preserved across planners with deleted chapterId stripped
  const nextTestP1 = after.tests.find((t) => t.id === 'test_ch_p1')!;
  assert.deepEqual(nextTestP1.chapterIds, [chP1bId]);
  assert.equal(nextTestP1.obtainedMarks, 65);
  assert.deepEqual(nextTestP1.auditHistory, testP1.auditHistory);
  assert.equal(nextTestP1.updatedAt, '2026-12-29');

  const nextTestP2 = after.tests.find((t) => t.id === 'test_ch_p2')!;
  assert.deepEqual(nextTestP2.chapterIds, [chP2Id]);
  assert.equal(nextTestP2.obtainedMarks, 91);
  assert.deepEqual(nextTestP2.auditHistory, testP2.auditHistory);
  assert.equal(nextTestP2.updatedAt, '2026-12-29');

  assert.strictEqual(after.tests.find((t) => t.id === 'test_ch_keep'), testUnchanged);

  // Subsequent updateTestRecordInWorkspace succeeds
  const editedTest = updateTestRecordInWorkspace(
    after,
    'test_ch_p1',
    { chapterIds: [chP1bId], subjectIds: [subP1Id], examProfileId: examP1Id },
    { auditId: 'aud_ch_edit', now: '2026-12-30' }
  );
  assert.notStrictEqual(editedTest, after);
  assert.equal(editedTest.tests.find((t) => t.id === 'test_ch_p1')!.updatedAt, '2026-12-30');

  // DailyPlan tombstones only for cascade-deleted task; taskHistory untouched
  assert.deepEqual(after.dailyPlans[0].taskIds, ['t_surv_ch_done', 't_foreign_ch_corrupt', 't_ch_unaffected']);
  assert.deepEqual(after.dailyPlans[0].removedTaskIds, ['t_del_ch_p1']);
  assert.strictEqual(after.taskHistory, state.taskHistory);
  assert.equal(JSON.stringify(state), snapshot);
});

// ============================================================================
// Task 0.2B.7C Regression Tests (D-03: ExamProfile Deletion Integrity)
// ============================================================================

test('0.2B.7C (D-03): applyDeleteExamProfileToWorkspace returns exact prev reference when examId is missing and preserves array refs when no records link to profile', () => {
  const ctx = buildTwoPlannerWorkspace();
  const snapshotMissing = JSON.stringify(ctx.ws);

  const missingAfter = applyDeleteExamProfileToWorkspace(ctx.ws, 'exam_does_not_exist', '2026-12-30');
  assert.strictEqual(missingAfter, ctx.ws);
  assert.equal(JSON.stringify(ctx.ws), snapshotMissing);

  const orphanExam: ExamProfile = {
    ...ctx.ws.examProfiles[0],
    id: 'exam_unlinked',
    plannerId: ctx.p1Id,
    name: 'Unlinked Exam',
    updatedAt: '2026-12-01',
  };
  const wsUnlinked: StudyWorkspaceState = {
    ...ctx.ws,
    examProfiles: [...ctx.ws.examProfiles, orphanExam],
  };
  const snapshotUnlinked = JSON.stringify(wsUnlinked);

  const afterUnlinked = applyDeleteExamProfileToWorkspace(wsUnlinked, 'exam_unlinked', '2026-12-30');
  assert.equal(afterUnlinked.examProfiles.some((e) => e.id === 'exam_unlinked'), false);
  assert.equal(afterUnlinked.examProfiles.length, ctx.ws.examProfiles.length);
  assert.strictEqual(afterUnlinked.subjects, wsUnlinked.subjects);
  assert.strictEqual(afterUnlinked.tests, wsUnlinked.tests);
  assert.strictEqual(afterUnlinked.planners, wsUnlinked.planners);
  assert.strictEqual(afterUnlinked.chapters, wsUnlinked.chapters);
  assert.strictEqual(afterUnlinked.lectures, wsUnlinked.lectures);
  assert.strictEqual(afterUnlinked.tasks, wsUnlinked.tasks);
  assert.strictEqual(afterUnlinked.dailyPlans, wsUnlinked.dailyPlans);
  assert.strictEqual(afterUnlinked.practiceRecords, wsUnlinked.practiceRecords);
  assert.strictEqual(afterUnlinked.revisionRecords, wsUnlinked.revisionRecords);
  assert.strictEqual(afterUnlinked.taskHistory, wsUnlinked.taskHistory);
  assert.equal(JSON.stringify(wsUnlinked), snapshotUnlinked);
});

test('0.2B.7C (D-03): clears examProfileId on one linked TestRecord and enables subsequent updateTestRecordInWorkspace edit', () => {
  const ctx = buildTwoPlannerWorkspace();
  const snapshot = JSON.stringify(ctx.ws);

  const after = applyDeleteExamProfileToWorkspace(ctx.ws, ctx.examP1Id, '2026-12-30');
  assert.equal(after.examProfiles.some((e) => e.id === ctx.examP1Id), false);

  const nextTest = after.tests.find((t) => t.id === ctx.testP1Id)!;
  assert.equal(nextTest.examProfileId, undefined);
  assert.equal(nextTest.updatedAt, '2026-12-30');
  assert.deepEqual(nextTest.subjectIds, [ctx.subP1Id]);
  assert.deepEqual(nextTest.chapterIds, [ctx.chP1Id]);
  assert.deepEqual(nextTest.auditHistory, ctx.ws.tests[0].auditHistory);

  // Subsequent edit touching subjectIds / chapterIds / examProfileId succeeds now that dangling examProfileId is cleared
  const edited = updateTestRecordInWorkspace(
    after,
    ctx.testP1Id,
    { subjectIds: [ctx.subP1bId], chapterIds: [ctx.chP1bId], examProfileId: undefined },
    { auditId: 'aud_after_exam_del', now: '2026-12-31' }
  );
  assert.notStrictEqual(edited, after);
  const editedTest = edited.tests.find((t) => t.id === ctx.testP1Id)!;
  assert.deepEqual(editedTest.subjectIds, [ctx.subP1bId]);
  assert.deepEqual(editedTest.chapterIds, [ctx.chP1bId]);
  assert.equal(editedTest.examProfileId, undefined);
  assert.equal(editedTest.updatedAt, '2026-12-31');
  assert.equal(JSON.stringify(ctx.ws), snapshot);
});

test('0.2B.7C (D-03): handles multiple mixed-status and cross-planner TestRecords, duplicate ExamProfile and Subject.examProfileIds entries, malformed/empty examProfileId, and preserves unrelated refs and input immutability', () => {
  const ctx = buildTwoPlannerWorkspace();
  const { ws, p1Id, p2Id, examP1Id, examP2Id, subP1Id, subP1bId, subP2Id, chP1Id, chP2Id } = ctx;

  // Duplicate ExamProfile entry with same ID
  const dupExamP1: ExamProfile = {
    ...ws.examProfiles.find((e) => e.id === examP1Id)!,
    name: 'JEE P1 Duplicate',
  };
  const keepExamP2 = ws.examProfiles.find((e) => e.id === examP2Id)!;

  // Subjects: duplicate examProfileIds in target planner, foreign-planner corrupted ref, unrelated subject
  const subP1Dup: Subject = {
    ...ws.subjects.find((s) => s.id === subP1Id)!,
    examProfileIds: [examP1Id, examP2Id, examP1Id],
    updatedAt: '2026-12-01',
  };
  const subP1Unaffected: Subject = {
    ...ws.subjects.find((s) => s.id === subP1bId)!,
    examProfileIds: [examP2Id],
    updatedAt: '2026-12-02',
  };
  const subP2Corrupt: Subject = {
    ...ws.subjects.find((s) => s.id === subP2Id)!,
    examProfileIds: [examP1Id, examP1Id, examP2Id],
    updatedAt: '2026-12-03',
  };

  const tScheduledP1: TestRecord = {
    ...ws.tests[0],
    id: 'test_sched_p1',
    plannerId: p1Id,
    examProfileId: examP1Id,
    title: 'Scheduled Mock',
    subjectIds: [subP1Id],
    chapterIds: [chP1Id],
    testDate: '2026-12-20',
    durationMinutes: 180,
    maxMarks: 300,
    obtainedMarks: undefined,
    correctCount: 0,
    incorrectCount: 0,
    unattemptedCount: 75,
    analysisNotes: 'Planned mock',
    retestDate: '2026-12-28',
    status: 'scheduled',
    auditHistory: [{ id: 'aud_s1', editedAt: '2026-12-01T00:00:00.000Z', summary: 'Scheduled' }],
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };
  const tCompletedP1: TestRecord = {
    ...tScheduledP1,
    id: 'test_done_p1',
    title: 'Completed Mock',
    obtainedMarks: 245,
    correctCount: 63,
    incorrectCount: 7,
    unattemptedCount: 5,
    analysisNotes: 'Strong accuracy',
    status: 'completed',
    auditHistory: [
      { id: 'aud_c1', editedAt: '2026-12-02T00:00:00.000Z', summary: 'Initial 240', newMarks: 240 },
      { id: 'aud_c2', editedAt: '2026-12-03T00:00:00.000Z', summary: 'Recheck 245', previousMarks: 240, newMarks: 245 },
    ],
    createdAt: '2026-12-02',
    updatedAt: '2026-12-03',
  };
  const tCrossPlannerP2: TestRecord = {
    ...tCompletedP1,
    id: 'test_cross_p2',
    plannerId: p2Id,
    examProfileId: examP1Id,
    subjectIds: [subP2Id],
    chapterIds: [chP2Id],
    obtainedMarks: 192,
    auditHistory: [{ id: 'aud_p2', editedAt: '2026-12-04T00:00:00.000Z', summary: 'P2 score 192', newMarks: 192 }],
    createdAt: '2026-12-04',
    updatedAt: '2026-12-04',
  };
  const tUnrelatedP2: TestRecord = {
    ...tCompletedP1,
    id: 'test_keep_p2',
    plannerId: p2Id,
    examProfileId: examP2Id,
    updatedAt: '2026-12-05',
  };
  const tUndefinedExam: TestRecord = {
    ...tScheduledP1,
    id: 'test_undef_exam',
    examProfileId: undefined,
    updatedAt: '2026-12-06',
  };
  const tEmptyExam: TestRecord = {
    ...tScheduledP1,
    id: 'test_empty_exam',
    examProfileId: '',
    updatedAt: '2026-12-06',
  };

  const state: StudyWorkspaceState = {
    ...ws,
    examProfiles: [ws.examProfiles.find((e) => e.id === examP1Id)!, keepExamP2, dupExamP1],
    subjects: [subP1Dup, subP1Unaffected, subP2Corrupt],
    tests: [tScheduledP1, tCompletedP1, tCrossPlannerP2, tUnrelatedP2, tUndefinedExam, tEmptyExam],
  };
  const snapshot = JSON.stringify(state);

  const after = applyDeleteExamProfileToWorkspace(state, examP1Id, '2026-12-30');

  // All duplicate entries matching examP1Id removed; keepExamP2 preserved by exact ref
  assert.deepEqual(after.examProfiles.map((e) => e.id), [examP2Id]);
  assert.strictEqual(after.examProfiles[0], keepExamP2);

  // Subject examProfileIds cleaned across planners including duplicates; unaffected subject keeps exact ref
  const nextSubP1 = after.subjects.find((s) => s.id === subP1Id)!;
  assert.deepEqual(nextSubP1.examProfileIds, [examP2Id]);
  assert.equal(nextSubP1.updatedAt, '2026-12-30');
  assert.strictEqual(after.subjects.find((s) => s.id === subP1bId), subP1Unaffected);
  const nextSubP2 = after.subjects.find((s) => s.id === subP2Id)!;
  assert.deepEqual(nextSubP2.examProfileIds, [examP2Id]);
  assert.equal(nextSubP2.updatedAt, '2026-12-30');

  // All linked TestRecords preserved verbatim except examProfileId: undefined & updatedAt
  for (const orig of [tScheduledP1, tCompletedP1, tCrossPlannerP2]) {
    const next = after.tests.find((t) => t.id === orig.id)!;
    assert.ok(next);
    assert.equal(next.examProfileId, undefined);
    assert.equal(next.updatedAt, '2026-12-30');
    assert.equal(next.plannerId, orig.plannerId);
    assert.equal(next.title, orig.title);
    assert.deepEqual(next.subjectIds, orig.subjectIds);
    assert.deepEqual(next.chapterIds, orig.chapterIds);
    assert.equal(next.testDate, orig.testDate);
    assert.equal(next.durationMinutes, orig.durationMinutes);
    assert.equal(next.maxMarks, orig.maxMarks);
    assert.equal(next.obtainedMarks, orig.obtainedMarks);
    assert.equal(next.correctCount, orig.correctCount);
    assert.equal(next.incorrectCount, orig.incorrectCount);
    assert.equal(next.unattemptedCount, orig.unattemptedCount);
    assert.equal(next.analysisNotes, orig.analysisNotes);
    assert.equal(next.retestDate, orig.retestDate);
    assert.equal(next.status, orig.status);
    assert.deepEqual(next.auditHistory, orig.auditHistory);
    assert.equal(next.createdAt, orig.createdAt);
  }

  // Unrelated, undefined, and empty examProfileId TestRecords retain exact refs
  assert.strictEqual(after.tests.find((t) => t.id === 'test_keep_p2'), tUnrelatedP2);
  assert.strictEqual(after.tests.find((t) => t.id === 'test_undef_exam'), tUndefinedExam);
  assert.strictEqual(after.tests.find((t) => t.id === 'test_empty_exam'), tEmptyExam);

  // All unrelated workspace collections retain exact refs
  assert.strictEqual(after.planners, state.planners);
  assert.strictEqual(after.chapters, state.chapters);
  assert.strictEqual(after.lectures, state.lectures);
  assert.strictEqual(after.tasks, state.tasks);
  assert.strictEqual(after.dailyPlans, state.dailyPlans);
  assert.strictEqual(after.practiceRecords, state.practiceRecords);
  assert.strictEqual(after.revisionRecords, state.revisionRecords);
  assert.strictEqual(after.taskHistory, state.taskHistory);

  // Input workspace untouched
  assert.equal(JSON.stringify(state), snapshot);
});

test('0.2B.7C (D-03): cleared TestRecord.examProfileId syncs to RulesEnforcingSim as empty string and hydrates back as undefined with scores and auditHistory preserved', async () => {
  const sim = new RulesEnforcingSim();
  const transport = sim.createTransport();
  const runtime = createWorkspaceSyncRuntime();
  const storage = new InMemoryStorage();
  const uid = 'u_c03';
  sim.currentAuth = { uid, emailVerified: true };

  const ctx = buildTwoPlannerWorkspace();
  const linkedTest: TestRecord = {
    ...ctx.ws.tests[0],
    id: 'test_sync_exam_del',
    plannerId: ctx.p1Id,
    examProfileId: ctx.examP1Id,
    subjectIds: [ctx.subP1Id],
    chapterIds: [ctx.chP1Id],
    obtainedMarks: 84,
    maxMarks: 100,
    status: 'completed',
    auditHistory: [{ id: 'aud_sync_1', editedAt: '2026-12-02T00:00:00.000Z', summary: 'Scored 84', newMarks: 84 }],
    updatedAt: '2026-12-02',
  };
  const initial: StudyWorkspaceState = {
    ...ctx.ws,
    tests: [linkedTest],
  };

  await syncWorkspaceWithRuntime(uid, initial, transport, runtime, SIM_SENTINELS, storage);

  const deleted = applyDeleteExamProfileToWorkspace(initial, ctx.examP1Id, '2026-12-30');
  assert.equal(deleted.examProfiles.some((e) => e.id === ctx.examP1Id), false);
  assert.equal(deleted.tests[0].examProfileId, undefined);

  reconcilePendingDeletionsFromState(uid, initial, deleted, runtime.tracker, storage);
  await syncWorkspaceWithRuntime(uid, deleted, transport, runtime, SIM_SENTINELS, storage);

  const rawStoredTest = sim.docs.get(`users/${uid}/tests/test_sync_exam_del`);
  assert.ok(rawStoredTest);
  assert.equal(rawStoredTest.examProfileId, '');

  const freshRuntime = createWorkspaceSyncRuntime();
  const loaded = await loadCloudWorkspaceCore(uid, transport, freshRuntime.tracker);
  assert.ok(loaded && loaded.tests && loaded.examProfiles);
  assert.equal(loaded.examProfiles.some((e) => e.id === ctx.examP1Id), false);
  const hydratedTest = loaded.tests.find((t) => t.id === 'test_sync_exam_del')!;
  assert.equal(hydratedTest.examProfileId, undefined);
  assert.equal(hydratedTest.obtainedMarks, 84);
  assert.equal(hydratedTest.status, 'completed');
  assert.equal(hydratedTest.auditHistory.length, 1);
  assert.equal(hydratedTest.auditHistory[0].id, 'aud_sync_1');
  assert.equal(hydratedTest.auditHistory[0].newMarks, 84);
});


