import { createInitialSeedState, PREDEFINED_SYLLABI } from '../data/seedData';
import type {
  Chapter,
  DailyPlan,
  ExamProfile,
  ExamUpdateItem,
  Lecture,
  LectureStatus,
  Planner,
  PracticeRecord,
  RecoveryPreview,
  RevisionRecord,
  SchedulingMode,
  StudyTask,
  StudyWorkspaceState,
  Subject,
  TaskHistoryEntry,
  TaskStatus,
  TestRecord,
  UserProfile,
} from '../types/study';
import {
  isFiniteNumber,
  sanitizeFiniteIntRange,
  sanitizeFiniteRange,
  validateChapterOwnership,
  validateExamProfileIdsOwnership,
  validatePlannerExists,
  validatePrerequisiteChapterIds,
  validateStudyTaskLinks,
  validateSubjectOwnership,
  validateTestRecordLinks,
} from '../engine/numericValidation';
import { buildRevisionSchedule, type SchedulerOutput } from '../engine/scheduler';
import {
  collectWorkspaceDocKeys,
  createSyncSessionTracker,
  dailyPlanReaddKey,
  dedupeStringList,
  deleteCloudAccountDataCore,
  deleteKey,
  DIFF_DELETION_EXEMPT_COLLECTIONS,
  loadCloudWorkspaceCore,
  MAX_LOCAL_TASK_HISTORY,
  normalizeWorkspaceOwnership,
  removeTaskIdsFromDailyPlans,
  sameStringList,
  sanitizeId,
  SUBCOLLECTIONS,
  syncWorkspaceToCloudCore,
  validateAndNormalizeImportedWorkspace,
  type SubcollectionName,
  type SyncSentinels,
  type SyncSessionTracker,
  type SyncTransport,
} from './firebaseSyncCore';

export const GUEST_UID = 'local_guest';
export const LEGACY_STORAGE_KEY = 'mystudy360_workspace_v1';
export const GUEST_STORAGE_KEY = 'mystudy360_workspace_guest_v1';
export const USER_STORAGE_PREFIX = 'mystudy360_workspace_user_v1_';
export const PENDING_DELETES_PREFIX = 'mystudy360_pending_deletes_v1_';
export const PENDING_PLANNER_HISTORY_DELETES_PREFIX = 'mystudy360_pending_planner_hist_deletes_v1_';
export const PENDING_DAILY_PLAN_READDS_PREFIX = 'mystudy360_pending_dp_readds_v1_';
export const PENDING_CLEAR_HISTORY_PREFIX = 'mystudy360_pending_clear_hist_v1_';
export const PENDING_SYNC_PREFIX = 'mystudy360_pending_sync_v1_';
export const PENDING_IMPORT_PREFIX = 'mystudy360_pending_import_v1_';

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch {
    // Ignore environments without localStorage
  }
  return null;
}

function isValidStoredWorkspace(parsed: unknown): parsed is StudyWorkspaceState {
  if (!parsed || typeof parsed !== 'object') return false;
  const candidate = parsed as Partial<StudyWorkspaceState>;
  return Boolean(
    candidate.profile &&
      typeof candidate.profile === 'object' &&
      Array.isArray(candidate.planners) &&
      candidate.planners.length > 0
  );
}

function readJsonWorkspace(
  storage: StorageLike | null,
  key: string
): StudyWorkspaceState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidStoredWorkspace(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeJsonWorkspace(
  storage: StorageLike | null,
  key: string,
  state: StudyWorkspaceState
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(state));
  } catch {
    // Ignore storage quota issues cleanly
  }
}

export function readStoredStringArray(
  key: string,
  storage: StorageLike | null = getDefaultStorage()
): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : [];
  } catch {
    return [];
  }
}

export function writeStoredStringArray(
  key: string,
  items: Iterable<string>,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    const arr = Array.from(items);
    if (arr.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(arr));
    }
  } catch {
    // Ignore storage quota issues cleanly
  }
}

/**
 * Loads the isolated guest workspace (`local_guest`).
 * If a legacy shared key exists:
 * - Guest-owned data is migrated to `GUEST_STORAGE_KEY`.
 * - Authenticated user data is moved ONLY to that UID's private cache and
 *   NEVER exposed in guest mode or to another user.
 */
export function loadGuestWorkspace(
  storage: StorageLike | null = getDefaultStorage()
): StudyWorkspaceState {
  const guest = readJsonWorkspace(storage, GUEST_STORAGE_KEY);
  if (guest && guest.profile.userId === GUEST_UID) {
    return guest;
  }

  const legacy = readJsonWorkspace(storage, LEGACY_STORAGE_KEY);
  if (legacy) {
    const legacyUid = legacy.profile.userId;
    if (legacyUid === GUEST_UID) {
      writeJsonWorkspace(storage, GUEST_STORAGE_KEY, legacy);
      try {
        storage?.removeItem(LEGACY_STORAGE_KEY);
      } catch {
        // ignore
      }
      return legacy;
    }
    if (legacyUid && typeof legacyUid === 'string') {
      const userKey = `${USER_STORAGE_PREFIX}${legacyUid}`;
      if (!readJsonWorkspace(storage, userKey)) {
        writeJsonWorkspace(storage, userKey, legacy);
      }
      try {
        storage?.removeItem(LEGACY_STORAGE_KEY);
      } catch {
        // ignore
      }
    }
  }

  return createInitialSeedState(GUEST_UID);
}

export function persistGuestWorkspace(
  state: StudyWorkspaceState,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (state.profile.userId !== GUEST_UID) return;
  writeJsonWorkspace(storage, GUEST_STORAGE_KEY, state);
}

export function loadUserWorkspaceCache(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): StudyWorkspaceState | null {
  if (!uid || uid === GUEST_UID) return null;
  const cached = readJsonWorkspace(storage, `${USER_STORAGE_PREFIX}${uid}`);
  if (!cached || cached.profile.userId !== uid) return null;
  return cached;
}

export function persistUserWorkspaceCache(
  uid: string,
  state: StudyWorkspaceState,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!uid || uid === GUEST_UID) return;
  if (state.profile.userId !== uid) return;
  writeJsonWorkspace(storage, `${USER_STORAGE_PREFIX}${uid}`, state);
}

export function clearUserWorkspaceCache(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage || !uid) return;
  try {
    storage.removeItem(`${USER_STORAGE_PREFIX}${uid}`);
  } catch {
    // ignore
  }
}

export function hasPendingCloudSync(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): boolean {
  if (!storage || !uid || uid === GUEST_UID) return false;
  try {
    return storage.getItem(`${PENDING_SYNC_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

export function markPendingCloudSync(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage || !uid || uid === GUEST_UID) return;
  try {
    storage.setItem(`${PENDING_SYNC_PREFIX}${uid}`, '1');
  } catch {
    // ignore
  }
}

export function clearPendingCloudSync(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage || !uid) return;
  try {
    storage.removeItem(`${PENDING_SYNC_PREFIX}${uid}`);
  } catch {
    // ignore
  }
}

export function hasPendingBackupImport(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): boolean {
  if (!storage || !uid || uid === GUEST_UID) return false;
  try {
    return storage.getItem(`${PENDING_IMPORT_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

export function markPendingBackupImport(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage || !uid || uid === GUEST_UID) return;
  try {
    storage.setItem(`${PENDING_IMPORT_PREFIX}${uid}`, '1');
  } catch {
    // ignore
  }
}

export function clearPendingBackupImport(
  uid: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage || !uid) return;
  try {
    storage.removeItem(`${PENDING_IMPORT_PREFIX}${uid}`);
  } catch {
    // ignore
  }
}

export function hydratePendingDeletesForUid(
  uid: string,
  tracker: SyncSessionTracker,
  storage: StorageLike | null = getDefaultStorage()
): Set<string> {
  let set = tracker.pendingDeletesByUid.get(uid);
  if (!set) {
    set = new Set(readStoredStringArray(`${PENDING_DELETES_PREFIX}${uid}`, storage));
    tracker.pendingDeletesByUid.set(uid, set);
  }
  if (!tracker.pendingPlannerHistoryDeletesByUid.has(uid)) {
    const plannerIds = readStoredStringArray(
      `${PENDING_PLANNER_HISTORY_DELETES_PREFIX}${uid}`,
      storage
    );
    tracker.pendingPlannerHistoryDeletesByUid.set(uid, new Set(plannerIds));
  }
  if (!tracker.pendingDailyPlanReaddsByUid.has(uid)) {
    const readds = readStoredStringArray(`${PENDING_DAILY_PLAN_READDS_PREFIX}${uid}`, storage);
    tracker.pendingDailyPlanReaddsByUid.set(uid, new Set(readds));
  }
  if (storage) {
    try {
      if (storage.getItem(`${PENDING_CLEAR_HISTORY_PREFIX}${uid}`) === '1') {
        tracker.pendingClearHistoryUids.add(uid);
      }
    } catch {
      // ignore
    }
  }
  return set;
}

export function persistPendingDeletesForUid(
  uid: string,
  tracker: SyncSessionTracker,
  storage: StorageLike | null = getDefaultStorage()
): void {
  const set = tracker.pendingDeletesByUid.get(uid);
  writeStoredStringArray(`${PENDING_DELETES_PREFIX}${uid}`, set ? set : [], storage);

  const plannerSet = tracker.pendingPlannerHistoryDeletesByUid.get(uid);
  writeStoredStringArray(
    `${PENDING_PLANNER_HISTORY_DELETES_PREFIX}${uid}`,
    plannerSet ? plannerSet : [],
    storage
  );

  const readdSet = tracker.pendingDailyPlanReaddsByUid.get(uid);
  writeStoredStringArray(
    `${PENDING_DAILY_PLAN_READDS_PREFIX}${uid}`,
    readdSet ? readdSet : [],
    storage
  );

  if (storage) {
    try {
      if (tracker.pendingClearHistoryUids.has(uid)) {
        storage.setItem(`${PENDING_CLEAR_HISTORY_PREFIX}${uid}`, '1');
      } else {
        storage.removeItem(`${PENDING_CLEAR_HISTORY_PREFIX}${uid}`);
      }
    } catch {
      // ignore
    }
  }
}

export function queuePendingDeletions(
  uid: string,
  deletions: Array<{ col: SubcollectionName; id: string }>,
  tracker: SyncSessionTracker,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!uid || uid === GUEST_UID || deletions.length === 0) return;
  const set = hydratePendingDeletesForUid(uid, tracker, storage);
  for (const d of deletions) {
    set.add(deleteKey(d.col, d.id));
  }
  persistPendingDeletesForUid(uid, tracker, storage);
}

/**
 * Queues explicit deletion tombstones for intentional taskHistory clearing
 * (e.g., resetProgressKeepStructure or resetAllToDemo), including any
 * remote taskHistory IDs beyond the 200-entry local retention cap.
 */
export function queueIntentionalTaskHistoryDeletions(
  uid: string,
  localHistoryIds: string[],
  tracker: SyncSessionTracker,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!uid || uid === GUEST_UID) return;
  const set = hydratePendingDeletesForUid(uid, tracker, storage);
  for (const id of localHistoryIds) {
    set.add(deleteKey('taskHistory', id));
  }
  const known = tracker.knownPathsByUid.get(uid);
  const prefix = `users/${uid}/taskHistory/`;
  if (known) {
    for (const path of known) {
      if (path.startsWith(prefix)) {
        const id = path.slice(prefix.length);
        if (id) set.add(deleteKey('taskHistory', id));
      }
    }
  }
  tracker.pendingClearHistoryUids.add(uid);
  persistPendingDeletesForUid(uid, tracker, storage);
}

/**
 * Queues intentional deletion of ALL taskHistory belonging to a deleted planner,
 * including older remote entries trimmed beyond the 200-item local retention cap.
 */
export function queueIntentionalPlannerHistoryDeletion(
  uid: string,
  plannerId: string,
  localHistoryIdsForPlanner: string[],
  tracker: SyncSessionTracker,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!uid || uid === GUEST_UID || !plannerId) return;
  const set = hydratePendingDeletesForUid(uid, tracker, storage);
  for (const id of localHistoryIdsForPlanner) {
    set.add(deleteKey('taskHistory', id));
  }
  let plannerSet = tracker.pendingPlannerHistoryDeletesByUid.get(uid);
  if (!plannerSet) {
    plannerSet = new Set();
    tracker.pendingPlannerHistoryDeletesByUid.set(uid, plannerSet);
  }
  plannerSet.add(plannerId);
  persistPendingDeletesForUid(uid, tracker, storage);
}

/**
 * Reconciles deletion tombstones between two workspace states.
 * Retention-managed collections (`taskHistory`) are excluded from implicit
 * state diffing so trimming older entries at MAX_LOCAL_TASK_HISTORY (200)
 * never deletes remote Firestore history records.
 */
export function reconcilePendingDeletionsFromState(
  uid: string,
  prevState: StudyWorkspaceState,
  nextState: StudyWorkspaceState,
  tracker: SyncSessionTracker,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!uid || uid === GUEST_UID) return;
  const prevKeys = collectWorkspaceDocKeys(prevState, {
    excludeCollections: DIFF_DELETION_EXEMPT_COLLECTIONS,
  });
  const nextKeys = collectWorkspaceDocKeys(nextState, {
    excludeCollections: DIFF_DELETION_EXEMPT_COLLECTIONS,
  });
  const pending = hydratePendingDeletesForUid(uid, tracker, storage);
  let changed = false;

  for (const key of prevKeys) {
    if (!nextKeys.has(key) && !pending.has(key)) {
      pending.add(key);
      changed = true;
    }
  }
  for (const key of nextKeys) {
    if (pending.has(key)) {
      pending.delete(key);
      changed = true;
    }
  }

  // Track explicit DailyPlan task re-additions (survives offline reload before sync)
  let readdSet = tracker.pendingDailyPlanReaddsByUid.get(uid);
  if (!readdSet) {
    readdSet = new Set();
    tracker.pendingDailyPlanReaddsByUid.set(uid, readdSet);
  }
  const prevPlansById = new Map((prevState.dailyPlans || []).map((d) => [d.id, d]));
  for (const nextDp of nextState.dailyPlans || []) {
    const prevDp = prevPlansById.get(nextDp.id);
    const nextRemovedSet = new Set(dedupeStringList(nextDp.removedTaskIds));
    const nextTaskSet = new Set(dedupeStringList(nextDp.taskIds, 100));

    if (prevDp) {
      const prevRemovedSet = new Set(dedupeStringList(prevDp.removedTaskIds));
      for (const tid of prevRemovedSet) {
        if (!nextRemovedSet.has(tid) && nextTaskSet.has(tid)) {
          const rKey = dailyPlanReaddKey(nextDp.id, tid);
          if (!readdSet.has(rKey)) {
            readdSet.add(rKey);
            changed = true;
          }
        }
      }
    }

    for (const tid of nextRemovedSet) {
      if (!nextTaskSet.has(tid)) {
        const rKey = dailyPlanReaddKey(nextDp.id, tid);
        if (readdSet.has(rKey)) {
          readdSet.delete(rKey);
          changed = true;
        }
      }
    }
  }

  if (changed) {
    persistPendingDeletesForUid(uid, tracker, storage);
  }
}

export function clearUidSyncMarkers(
  uid: string,
  tracker: SyncSessionTracker,
  storage: StorageLike | null = getDefaultStorage()
): void {
  tracker.knownPathsByUid.delete(uid);
  tracker.pendingDeletesByUid.delete(uid);
  tracker.pendingPlannerHistoryDeletesByUid.delete(uid);
  tracker.pendingClearHistoryUids.delete(uid);
  tracker.bootstrappedUids.delete(uid);
  tracker.knownDailyPlanRemovedByUid.delete(uid);
  tracker.pendingDailyPlanReaddsByUid.delete(uid);
  writeStoredStringArray(`${PENDING_DELETES_PREFIX}${uid}`, [], storage);
  writeStoredStringArray(`${PENDING_PLANNER_HISTORY_DELETES_PREFIX}${uid}`, [], storage);
  writeStoredStringArray(`${PENDING_DAILY_PLAN_READDS_PREFIX}${uid}`, [], storage);
  if (storage) {
    try {
      storage.removeItem(`${PENDING_CLEAR_HISTORY_PREFIX}${uid}`);
    } catch {
      // ignore
    }
  }
  clearPendingCloudSync(uid, storage);
  clearPendingBackupImport(uid, storage);
  clearUserWorkspaceCache(uid, storage);
}

export interface WorkspaceSyncRuntime {
  tracker: SyncSessionTracker;
  syncQueueByUid: Map<string, Promise<void>>;
  deletingUids: Set<string>;
}

export function createWorkspaceSyncRuntime(): WorkspaceSyncRuntime {
  return {
    tracker: createSyncSessionTracker(),
    syncQueueByUid: new Map(),
    deletingUids: new Set(),
  };
}

export function enqueueUidTask<T>(
  runtime: WorkspaceSyncRuntime,
  uid: string,
  task: () => Promise<T>
): Promise<T> {
  const previous = runtime.syncQueueByUid.get(uid) || Promise.resolve();
  const next = previous.then(task, task);
  const tail = next.then(
    () => undefined,
    () => undefined
  );
  runtime.syncQueueByUid.set(uid, tail);
  return next;
}

export interface SyncRuntimeResult {
  writtenCount: number;
  deletedCount: number;
  effectiveState?: StudyWorkspaceState;
  dailyPlansMerged?: boolean;
  skipped?: boolean;
}

export async function syncWorkspaceWithRuntime(
  uid: string,
  state: StudyWorkspaceState,
  transport: SyncTransport,
  runtime: WorkspaceSyncRuntime,
  sentinels: SyncSentinels,
  storage: StorageLike | null = getDefaultStorage(),
  canProceed?: () => boolean,
  isSnapshotCurrent?: () => boolean
): Promise<SyncRuntimeResult> {
  if (!uid || uid === GUEST_UID || runtime.deletingUids.has(uid)) {
    return { writtenCount: 0, deletedCount: 0, skipped: true };
  }
  if (canProceed && !canProceed()) {
    return { writtenCount: 0, deletedCount: 0, skipped: true };
  }

  return enqueueUidTask(runtime, uid, async () => {
    if (runtime.deletingUids.has(uid) || (canProceed && !canProceed())) {
      return { writtenCount: 0, deletedCount: 0, skipped: true };
    }
    hydratePendingDeletesForUid(uid, runtime.tracker, storage);
    try {
      const res = await syncWorkspaceToCloudCore(
        uid,
        state,
        transport,
        runtime.tracker,
        sentinels
      );
      persistPendingDeletesForUid(uid, runtime.tracker, storage);
      if (!isSnapshotCurrent || isSnapshotCurrent()) {
        clearPendingCloudSync(uid, storage);
        clearPendingBackupImport(uid, storage);
        persistUserWorkspaceCache(uid, res.effectiveState, storage);
      }
      return res;
    } catch (err) {
      persistPendingDeletesForUid(uid, runtime.tracker, storage);
      throw err;
    }
  });
}

export async function deleteAccountWithRuntime(
  uid: string,
  transport: SyncTransport,
  runtime: WorkspaceSyncRuntime,
  storage: StorageLike | null = getDefaultStorage()
): Promise<void> {
  if (!uid || uid === GUEST_UID) return;
  runtime.deletingUids.add(uid);
  try {
    await enqueueUidTask(runtime, uid, async () => {
      await deleteCloudAccountDataCore(uid, transport, runtime.tracker);
      clearUidSyncMarkers(uid, runtime.tracker, storage);
    });
  } finally {
    runtime.deletingUids.delete(uid);
  }
}

export function resetUidSyncSession(
  tracker: SyncSessionTracker,
  uid?: string
): void {
  if (uid) {
    tracker.knownPathsByUid.delete(uid);
    tracker.bootstrappedUids.delete(uid);
  } else {
    tracker.knownPathsByUid.clear();
    tracker.bootstrappedUids.clear();
  }
}

export function buildHydratedWorkspace(
  cloud: Partial<StudyWorkspaceState>,
  fallbackBase: StudyWorkspaceState
): StudyWorkspaceState {
  return {
    ...fallbackBase,
    profile: cloud.profile as UserProfile,
    planners: (cloud.planners as Planner[]) ?? fallbackBase.planners,
    examProfiles: (cloud.examProfiles as ExamProfile[]) ?? [],
    subjects: (cloud.subjects as Subject[]) ?? [],
    chapters: (cloud.chapters as Chapter[]) ?? [],
    lectures: (cloud.lectures as Lecture[]) ?? [],
    tasks: (cloud.tasks as StudyTask[]) ?? [],
    dailyPlans: (cloud.dailyPlans as DailyPlan[]) ?? [],
    practiceRecords: (cloud.practiceRecords as PracticeRecord[]) ?? [],
    tests: (cloud.tests as TestRecord[]) ?? [],
    revisionRecords: (cloud.revisionRecords as RevisionRecord[]) ?? [],
    taskHistory: (cloud.taskHistory as TaskHistoryEntry[]) ?? [],
    customExamNotices: (cloud.customExamNotices as ExamUpdateItem[]) ?? [],
  };
}

export interface HydrateSessionResult {
  status: 'synced' | 'offline_error' | 'aborted';
  workspace: StudyWorkspaceState | null;
  cloudReadyUid: string | null;
  needsInitialCloudLoad: boolean;
  errorMessage?: string;
}

const ABORTED_HYDRATE_RESULT: HydrateSessionResult = {
  status: 'aborted',
  workspace: null,
  cloudReadyUid: null,
  needsInitialCloudLoad: false,
};

export async function hydrateWorkspaceSession(params: {
  uid: string;
  displayName?: string | null;
  isOnline: boolean;
  currentState: StudyWorkspaceState;
  transport: SyncTransport;
  runtime: WorkspaceSyncRuntime;
  sentinels: SyncSentinels;
  storage?: StorageLike | null;
  canProceed?: () => boolean;
}): Promise<HydrateSessionResult> {
  const {
    uid,
    displayName,
    isOnline,
    currentState,
    transport,
    runtime,
    sentinels,
    storage = getDefaultStorage(),
    canProceed,
  } = params;

  const isStale = () => runtime.deletingUids.has(uid) || Boolean(canProceed && !canProceed());
  if (isStale()) {
    return ABORTED_HYDRATE_RESULT;
  }

  const cachedUserState = loadUserWorkspaceCache(uid, storage);
  const hasPendingLocal =
    cachedUserState !== null &&
    (hasPendingCloudSync(uid, storage) || hasPendingBackupImport(uid, storage));

  if (!isOnline) {
    if (cachedUserState) {
      return {
        status: 'offline_error',
        workspace: cachedUserState,
        cloudReadyUid: uid,
        needsInitialCloudLoad: false,
        errorMessage:
          'Offline: changes saved locally and will sync automatically when reconnected.',
      };
    }
    return {
      status: 'offline_error',
      workspace: null,
      cloudReadyUid: null,
      needsInitialCloudLoad: true,
      errorMessage:
        'Offline: changes saved locally and will sync automatically when reconnected.',
    };
  }

  hydratePendingDeletesForUid(uid, runtime.tracker, storage);
  const cloud = await loadCloudWorkspaceCore(uid, transport, runtime.tracker);
  if (isStale()) {
    return ABORTED_HYDRATE_RESULT;
  }

  if (cloud && cloud.profile && Array.isArray(cloud.planners) && cloud.planners.length > 0) {
    if (hasPendingLocal && cachedUserState) {
      const syncRes = await syncWorkspaceWithRuntime(
        uid,
        cachedUserState,
        transport,
        runtime,
        sentinels,
        storage,
        canProceed
      );
      if (syncRes.skipped || isStale()) {
        return ABORTED_HYDRATE_RESULT;
      }
      return {
        status: 'synced',
        workspace: syncRes.effectiveState ?? cachedUserState,
        cloudReadyUid: uid,
        needsInitialCloudLoad: false,
      };
    }

    const hydrated = buildHydratedWorkspace(cloud, createInitialSeedState(uid));
    persistUserWorkspaceCache(uid, hydrated, storage);
    const pendingDeletes = hydratePendingDeletesForUid(uid, runtime.tracker, storage);
    const hasIntentionalPurge =
      runtime.tracker.pendingClearHistoryUids.has(uid) ||
      Boolean(runtime.tracker.pendingPlannerHistoryDeletesByUid.get(uid)?.size);
    let finalWorkspace = hydrated;
    if (pendingDeletes.size > 0 || hasIntentionalPurge) {
      const syncRes = await syncWorkspaceWithRuntime(
        uid,
        hydrated,
        transport,
        runtime,
        sentinels,
        storage,
        canProceed
      );
      if (syncRes.skipped || isStale()) {
        return ABORTED_HYDRATE_RESULT;
      }
      finalWorkspace = syncRes.effectiveState ?? hydrated;
    }
    return {
      status: 'synced',
      workspace: finalWorkspace,
      cloudReadyUid: uid,
      needsInitialCloudLoad: false,
    };
  }

  // First-time cloud initialization:
  // 1) Prefer cached workspace already belonging to THIS UID (e.g., offline import)
  // 2) Otherwise only adopt guest data if currentState is strictly `local_guest`
  //    (never migrate another authenticated user's state!)
  // 3) Otherwise load isolated guest state or fresh seed
  let initialSource: StudyWorkspaceState;
  if (cachedUserState) {
    initialSource = cachedUserState;
  } else if (currentState.profile.userId === GUEST_UID) {
    initialSource = currentState;
  } else {
    initialSource = loadGuestWorkspace(storage);
  }

  const migrated = normalizeWorkspaceOwnership(initialSource, uid);
  if (displayName && !cachedUserState) {
    migrated.profile = {
      ...migrated.profile,
      displayName,
    };
  }

  persistUserWorkspaceCache(uid, migrated, storage);
  markPendingCloudSync(uid, storage);
  const initSyncRes = await syncWorkspaceWithRuntime(
    uid,
    migrated,
    transport,
    runtime,
    sentinels,
    storage,
    canProceed
  );
  if (initSyncRes.skipped || isStale()) {
    return ABORTED_HYDRATE_RESULT;
  }

  return {
    status: 'synced',
    workspace: initSyncRes.effectiveState ?? migrated,
    cloudReadyUid: uid,
    needsInitialCloudLoad: false,
  };
}

export function signOutWorkspaceSession(
  prevUid: string | undefined,
  runtime: WorkspaceSyncRuntime,
  storage: StorageLike | null = getDefaultStorage()
): StudyWorkspaceState {
  resetUidSyncSession(runtime.tracker, prevUid);
  return loadGuestWorkspace(storage);
}

/**
 * Handles external auth state changes (e.g., cross-tab sign-out, session revocation,
 * or direct cross-account switch) without deleting the previous user's UID-scoped
 * cache or pending markers.
 */
export function resolveAuthStateChangeSession(params: {
  prevUid: string | null;
  nextUid: string | null;
  currentStateUserId: string;
  isDeletingAccount: boolean;
  runtime: WorkspaceSyncRuntime;
  storage?: StorageLike | null;
}): { shouldResetToGuest: boolean; workspace: StudyWorkspaceState | null } {
  const {
    prevUid,
    nextUid,
    currentStateUserId,
    isDeletingAccount,
    runtime,
    storage = getDefaultStorage(),
  } = params;

  if (isDeletingAccount) {
    return { shouldResetToGuest: false, workspace: null };
  }

  if (prevUid && prevUid !== nextUid) {
    return {
      shouldResetToGuest: true,
      workspace: signOutWorkspaceSession(prevUid, runtime, storage),
    };
  }

  if (!nextUid && currentStateUserId !== GUEST_UID) {
    return {
      shouldResetToGuest: true,
      workspace: signOutWorkspaceSession(currentStateUserId, runtime, storage),
    };
  }

  return { shouldResetToGuest: false, workspace: null };
}

export function importBackupForSession(params: {
  jsonText: string;
  activeUid: string | null;
  prevState: StudyWorkspaceState;
  runtime: WorkspaceSyncRuntime;
  storage?: StorageLike | null;
}): { ok: true; workspace: StudyWorkspaceState } | { ok: false; error: string } {
  const { jsonText, activeUid, prevState, runtime, storage = getDefaultStorage() } = params;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON file.' };
  }

  const targetUid = activeUid && activeUid !== GUEST_UID ? activeUid : GUEST_UID;
  const validated = validateAndNormalizeImportedWorkspace(parsed, targetUid);
  if (!validated.ok) {
    return validated;
  }

  const imported = validated.workspace;

  if (activeUid && activeUid !== GUEST_UID) {
    reconcilePendingDeletionsFromState(
      activeUid,
      prevState,
      imported,
      runtime.tracker,
      storage
    );
    persistUserWorkspaceCache(activeUid, imported, storage);
    markPendingBackupImport(activeUid, storage);
    markPendingCloudSync(activeUid, storage);
  } else {
    persistGuestWorkspace(imported, storage);
  }

  return { ok: true, workspace: imported };
}

export function assertAllSubcollectionsKnown(_uid: string, state: StudyWorkspaceState): SubcollectionName[] {
  return SUBCOLLECTIONS.filter((col) => Array.isArray(state[col]));
}

// ============================================================================
// Pure Workspace Deletion & DailyPlan Reconciliation Helpers
// ============================================================================

// ============================================================================
// Pure Lecture / StudyTask Synchronization Helpers (Task 0.2B.6 / F-01)
// ============================================================================

const MAX_HISTORY_ID_LEN = 128;
const MAX_REASON_TEXT_LEN = 300;

export function cmpCodeUnitAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function clampText(value: string, maxLen: number): string {
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

export function allocateUniqueHistoryId(
  createHistId: () => string,
  usedIds: Set<string>,
  fallbackCounter: { value: number }
): string {
  const sanitizedUsed = new Set<string>();
  for (const existing of usedIds) {
    sanitizedUsed.add(sanitizeId(existing));
  }

  const trimmed = String(createHistId() ?? '').trim();
  const rawBase = sanitizeId(trimmed || 'hist');
  if (!sanitizedUsed.has(rawBase)) {
    usedIds.add(rawBase);
    return rawBase;
  }
  while (true) {
    const suffix = `_${++fallbackCounter.value}`;
    const maxBaseLen = Math.max(1, MAX_HISTORY_ID_LEN - suffix.length);
    const candidate = sanitizeId(`${rawBase.slice(0, maxBaseLen)}${suffix}`);
    if (!sanitizedUsed.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
}

export function deriveLectureStatusFromLinkedTasks(
  tasks: readonly StudyTask[]
): LectureStatus | null {
  const n = tasks.length;
  if (n === 0) return null;

  let p = 0;
  let i = 0;
  let c = 0;
  let s = 0;
  let d = 0;
  for (const t of tasks) {
    switch (t.status) {
      case 'pending':
        p++;
        break;
      case 'in_progress':
        i++;
        break;
      case 'completed':
        c++;
        break;
      case 'skipped':
        s++;
        break;
      case 'deferred':
        d++;
        break;
    }
  }

  if (s === n) return 'skipped';
  if (i > 0) return 'in_progress';
  if (c > 0 && p === 0 && d === 0) return 'completed';
  if (c > 0) return 'in_progress';
  return 'not_started';
}

export function selectTaskToReopen(completedTasks: readonly StudyTask[]): StudyTask {
  return [...completedTasks].sort((a, b) => {
    const dateCmp = cmpCodeUnitAsc(b.date, a.date);
    if (dateCmp !== 0) return dateCmp;
    const seqCmp = b.sequence - a.sequence;
    if (seqCmp !== 0) return seqCmp;
    const estCmp = b.estimatedMinutes - a.estimatedMinutes;
    if (estCmp !== 0) return estCmp;
    return cmpCodeUnitAsc(b.id, a.id);
  })[0];
}

export function selectTaskToStart(candidateTasks: readonly StudyTask[]): StudyTask {
  const pending = candidateTasks.filter((t) => t.status === 'pending');
  const pool =
    pending.length > 0
      ? pending
      : (() => {
          const deferred = candidateTasks.filter((t) => t.status === 'deferred');
          return deferred.length > 0 ? deferred : candidateTasks.filter((t) => t.status === 'skipped');
        })();
  const source = pool.length > 0 ? pool : candidateTasks;
  return [...source].sort((a, b) => {
    const dateCmp = cmpCodeUnitAsc(a.date, b.date);
    if (dateCmp !== 0) return dateCmp;
    const seqCmp = a.sequence - b.sequence;
    if (seqCmp !== 0) return seqCmp;
    const estCmp = b.estimatedMinutes - a.estimatedMinutes;
    if (estCmp !== 0) return estCmp;
    return cmpCodeUnitAsc(a.id, b.id);
  })[0];
}

export interface NormalizeLectureProgressParams {
  nextDurationMinutes?: unknown;
  nextStatus: LectureStatus;
  hasExplicitWatched?: boolean;
  watchedMinutes?: unknown;
  hasExplicitResume?: boolean;
  resumePositionMinutes?: unknown;
  origin: 'lecture_update' | 'task_sync';
}

export function normalizeLectureProgress(
  existing: Pick<Lecture, 'durationMinutes' | 'watchedMinutes' | 'resumePositionMinutes' | 'status'>,
  params: NormalizeLectureProgressParams
): { durationMinutes: number; watchedMinutes: number; resumePositionMinutes: number } {
  const nextDuration =
    params.nextDurationMinutes !== undefined
      ? sanitizeFiniteIntRange(params.nextDurationMinutes, 1, 1440, existing.durationMinutes)
      : sanitizeFiniteIntRange(existing.durationMinutes, 1, 1440, 60);

  const clampedExistingWatched = sanitizeFiniteIntRange(existing.watchedMinutes, 0, nextDuration, 0);
  const clampedExistingResume = sanitizeFiniteIntRange(existing.resumePositionMinutes, 0, nextDuration, 0);

  const statusChanged = params.nextStatus !== existing.status;

  let nextWatched = params.hasExplicitWatched
    ? sanitizeFiniteIntRange(params.watchedMinutes, 0, nextDuration, clampedExistingWatched)
    : clampedExistingWatched;
  let nextResume = params.hasExplicitResume
    ? sanitizeFiniteIntRange(params.resumePositionMinutes, 0, nextDuration, clampedExistingResume)
    : clampedExistingResume;

  if (statusChanged) {
    if (params.nextStatus === 'completed') {
      if (!params.hasExplicitWatched) nextWatched = nextDuration;
      if (!params.hasExplicitResume) nextResume = nextDuration;
    } else if (params.nextStatus === 'not_started') {
      if (params.origin === 'lecture_update') {
        if (!params.hasExplicitWatched) nextWatched = 0;
        if (!params.hasExplicitResume) nextResume = 0;
      } else if (existing.status === 'completed') {
        if (!params.hasExplicitWatched) nextWatched = 0;
        if (!params.hasExplicitResume) nextResume = 0;
      }
    } else if (params.nextStatus === 'in_progress' && existing.status === 'completed') {
      const maxInProgress = Math.max(0, nextDuration - 1);
      if (!params.hasExplicitWatched && nextWatched >= nextDuration) {
        nextWatched = maxInProgress;
      }
      if (!params.hasExplicitResume && nextResume >= nextDuration) {
        nextResume = maxInProgress;
      }
    }
  }

  return {
    durationMinutes: nextDuration,
    watchedMinutes: nextWatched,
    resumePositionMinutes: nextResume,
  };
}

export function reconcileLecturesForIds(
  prev: StudyWorkspaceState,
  tasks: readonly StudyTask[],
  lectureIds: Iterable<string | undefined>,
  now: string,
  origin: 'task_sync' = 'task_sync'
): Lecture[] {
  const uniqueIds = new Set<string>();
  for (const id of lectureIds) {
    if (typeof id === 'string' && id.trim().length > 0) {
      uniqueIds.add(id);
    }
  }
  if (uniqueIds.size === 0) return prev.lectures;

  let nextLectures: Lecture[] | null = null;
  for (let idx = 0; idx < prev.lectures.length; idx++) {
    const lec = prev.lectures[idx];
    if (!uniqueIds.has(lec.id)) continue;
    if (!validatePlannerExists(prev, lec.plannerId).ok) continue;

    const samePlannerLinked = tasks.filter(
      (t) => t.plannerId === lec.plannerId && t.lectureId === lec.id
    );
    const derived = deriveLectureStatusFromLinkedTasks(samePlannerLinked);
    if (derived === null || derived === lec.status) continue;

    const normalized = normalizeLectureProgress(lec, {
      nextStatus: derived,
      origin,
    });
    const updatedLecture: Lecture = {
      ...lec,
      status: derived,
      durationMinutes: normalized.durationMinutes,
      watchedMinutes: normalized.watchedMinutes,
      resumePositionMinutes: normalized.resumePositionMinutes,
      updatedAt: now,
    };
    if (!nextLectures) {
      nextLectures = prev.lectures.slice();
    }
    nextLectures[idx] = updatedLecture;
  }

  return nextLectures ?? prev.lectures;
}

export function transitionTaskStatusInWorkspace(
  prev: StudyWorkspaceState,
  taskId: string,
  toStatus: TaskStatus,
  meta: {
    now: string;
    reason?: string;
    histId: string;
    timestamp?: string;
  }
): StudyWorkspaceState {
  const index = prev.tasks.findIndex((t) => t.id === taskId);
  if (index === -1) return prev;
  const target = prev.tasks[index];

  if (!validatePlannerExists(prev, target.plannerId).ok) {
    return prev;
  }

  const rawNextSkipReason = toStatus === 'skipped' ? meta.reason || target.skipReason : undefined;
  const nextSkipReason =
    typeof rawNextSkipReason === 'string' && rawNextSkipReason.length > 0
      ? clampText(rawNextSkipReason, MAX_REASON_TEXT_LEN)
      : undefined;

  if (target.status === toStatus && nextSkipReason === target.skipReason) {
    return prev;
  }

  const actionMap: Record<TaskStatus, TaskHistoryEntry['action']> = {
    pending: 'undone',
    in_progress: 'started',
    completed: 'completed',
    skipped: 'skipped',
    deferred: 'deferred',
  };

  const nextTask: StudyTask = {
    ...target,
    status: toStatus,
    actualMinutes:
      toStatus === 'completed' && target.actualMinutes === 0
        ? target.estimatedMinutes
        : toStatus === 'pending'
        ? 0
        : target.actualMinutes,
    skipReason: nextSkipReason,
    updatedAt: meta.now,
  };
  const nextTasks = prev.tasks.slice();
  nextTasks[index] = nextTask;

  const usedIds = new Set(prev.taskHistory.map((h) => sanitizeId(h.id)));
  const fallbackCounter = { value: 0 };
  const entryId = allocateUniqueHistoryId(() => meta.histId, usedIds, fallbackCounter);
  const clampedReason =
    typeof meta.reason === 'string' && meta.reason.length > 0
      ? clampText(meta.reason, MAX_REASON_TEXT_LEN)
      : meta.reason;

  const entry: TaskHistoryEntry = {
    id: entryId,
    userId: prev.profile.userId,
    plannerId: target.plannerId,
    taskId,
    taskTitle: target.title,
    action: actionMap[toStatus],
    fromStatus: target.status,
    toStatus,
    reason: clampedReason,
    timestamp: meta.timestamp ?? new Date().toISOString(),
  };

  let nextLectures = prev.lectures;
  if (target.lectureId) {
    const linkedLecture = prev.lectures.find((l) => l.id === target.lectureId);
    if (linkedLecture && linkedLecture.plannerId === target.plannerId) {
      nextLectures = reconcileLecturesForIds(prev, nextTasks, [target.lectureId], meta.now, 'task_sync');
    }
  }

  return {
    ...prev,
    tasks: nextTasks,
    lectures: nextLectures,
    taskHistory: [entry, ...prev.taskHistory.slice(0, MAX_LOCAL_TASK_HISTORY - 1)],
  };
}

export function applyDeleteTaskToWorkspace(
  prev: StudyWorkspaceState,
  taskId: string,
  now?: string
): StudyWorkspaceState {
  const deletedTask = prev.tasks.find((t) => t.id === taskId);
  const nextTasks = prev.tasks.filter((t) => t.id !== taskId);
  const nextDailyPlans = removeTaskIdsFromDailyPlans(prev.dailyPlans, [taskId]);
  if (nextTasks.length === prev.tasks.length && nextDailyPlans === prev.dailyPlans) {
    return prev;
  }
  const nextLectures = deletedTask?.lectureId
    ? reconcileLecturesForIds(
        prev,
        nextTasks,
        [deletedTask.lectureId],
        now ?? deletedTask.updatedAt ?? '',
        'task_sync'
      )
    : prev.lectures;
  return {
    ...prev,
    tasks: nextTasks,
    lectures: nextLectures,
    dailyPlans: nextDailyPlans,
  };
}

export function applyDeleteLectureToWorkspace(
  prev: StudyWorkspaceState,
  lectureId: string,
  now: string
): StudyWorkspaceState {
  if (!prev.lectures.some((l) => l.id === lectureId)) {
    return prev;
  }
  const nextLectures = prev.lectures.filter((l) => l.id !== lectureId);
  let tasksChanged = false;
  const nextTasks = prev.tasks.map((t) => {
    if (t.lectureId !== lectureId) return t;
    tasksChanged = true;
    return {
      ...t,
      lectureId: undefined,
      updatedAt: now,
    };
  });
  return {
    ...prev,
    lectures: nextLectures,
    tasks: tasksChanged ? nextTasks : prev.tasks,
  };
}

export function applyDeleteSubjectToWorkspace(
  prev: StudyWorkspaceState,
  subjectId: string,
  now?: string
): StudyWorkspaceState {
  const targetSubject = prev.subjects.find((s) => s.id === subjectId);
  if (!targetSubject) {
    return prev;
  }
  const targetPlannerId = targetSubject.plannerId;
  const nextSubjects = prev.subjects.filter((s) => s.id !== subjectId);

  const removedChapterIds = new Set<string>();
  const survivingChapters: Chapter[] = [];
  let chaptersChanged = false;
  for (const c of prev.chapters) {
    if (c.plannerId === targetPlannerId && c.subjectId === subjectId) {
      removedChapterIds.add(c.id);
      chaptersChanged = true;
    } else {
      survivingChapters.push(c);
    }
  }

  let nextChapters = survivingChapters;
  if (removedChapterIds.size > 0) {
    let prereqsChanged = false;
    const cleanedChapters = survivingChapters.map((c) => {
      if (!c.prerequisiteIds.some((id) => removedChapterIds.has(id))) {
        return c;
      }
      prereqsChanged = true;
      return {
        ...c,
        prerequisiteIds: c.prerequisiteIds.filter((id) => !removedChapterIds.has(id)),
        updatedAt: now ?? c.updatedAt,
      };
    });
    if (prereqsChanged) {
      chaptersChanged = true;
      nextChapters = cleanedChapters;
    }
  }

  const removedLectureIds = new Set<string>();
  const survivingSamePlannerLectureIds = new Set<string>();
  const survivingLectures: Lecture[] = [];
  let lecturesRemoved = false;
  for (const l of prev.lectures) {
    if (
      l.plannerId === targetPlannerId &&
      (l.subjectId === subjectId || removedChapterIds.has(l.chapterId))
    ) {
      removedLectureIds.add(l.id);
      lecturesRemoved = true;
    } else {
      survivingLectures.push(l);
      if (l.plannerId === targetPlannerId) {
        survivingSamePlannerLectureIds.add(l.id);
      }
    }
  }

  const removedTaskIds: string[] = [];
  const affectedSurvivingLectureIds = new Set<string>();
  const nextTasks: StudyTask[] = [];
  let tasksChanged = false;
  for (const t of prev.tasks) {
    if (t.plannerId === targetPlannerId && t.subjectId === subjectId) {
      removedTaskIds.push(t.id);
      tasksChanged = true;
      if (t.lectureId && survivingSamePlannerLectureIds.has(t.lectureId)) {
        affectedSurvivingLectureIds.add(t.lectureId);
      }
    } else {
      const clearSubject = t.subjectId === subjectId;
      const clearChapter = Boolean(t.chapterId && removedChapterIds.has(t.chapterId));
      const clearLecture = Boolean(t.lectureId && removedLectureIds.has(t.lectureId));
      if (clearSubject || clearChapter || clearLecture) {
        tasksChanged = true;
        nextTasks.push({
          ...t,
          ...(clearSubject ? { subjectId: undefined } : {}),
          ...(clearChapter ? { chapterId: undefined } : {}),
          ...(clearLecture ? { lectureId: undefined } : {}),
          updatedAt: now ?? t.updatedAt,
        });
      } else {
        nextTasks.push(t);
      }
    }
  }

  const nextDailyPlans =
    removedTaskIds.length > 0
      ? removeTaskIdsFromDailyPlans(prev.dailyPlans, removedTaskIds)
      : prev.dailyPlans;

  const filteredPractice = prev.practiceRecords.filter(
    (p) =>
      !(
        p.plannerId === targetPlannerId &&
        (p.subjectId === subjectId || removedChapterIds.has(p.chapterId))
      )
  );
  const nextPracticeRecords =
    filteredPractice.length === prev.practiceRecords.length
      ? prev.practiceRecords
      : filteredPractice;

  const filteredRevisions = prev.revisionRecords.filter(
    (r) =>
      !(
        r.plannerId === targetPlannerId &&
        (r.subjectId === subjectId || removedChapterIds.has(r.chapterId))
      )
  );
  const nextRevisionRecords =
    filteredRevisions.length === prev.revisionRecords.length
      ? prev.revisionRecords
      : filteredRevisions;

  let testsChanged = false;
  const nextTests = prev.tests.map((test) => {
    const hasDeletedSubject = test.subjectIds.includes(subjectId);
    const hasDeletedChapter =
      removedChapterIds.size > 0 &&
      test.chapterIds.some((id) => removedChapterIds.has(id));
    if (!hasDeletedSubject && !hasDeletedChapter) {
      return test;
    }
    testsChanged = true;
    return {
      ...test,
      subjectIds: hasDeletedSubject
        ? test.subjectIds.filter((id) => id !== subjectId)
        : test.subjectIds,
      chapterIds: hasDeletedChapter
        ? test.chapterIds.filter((id) => !removedChapterIds.has(id))
        : test.chapterIds,
      updatedAt: now ?? test.updatedAt,
    };
  });

  const finalTasks = tasksChanged ? nextTasks : prev.tasks;
  const baseLectures = lecturesRemoved ? survivingLectures : prev.lectures;
  const nextLectures =
    affectedSurvivingLectureIds.size > 0
      ? reconcileLecturesForIds(
          { ...prev, lectures: baseLectures },
          finalTasks,
          affectedSurvivingLectureIds,
          now ?? targetSubject.updatedAt ?? '',
          'task_sync'
        )
      : baseLectures;

  return {
    ...prev,
    subjects: nextSubjects,
    chapters: chaptersChanged ? nextChapters : prev.chapters,
    lectures: nextLectures,
    tasks: finalTasks,
    dailyPlans: nextDailyPlans,
    practiceRecords: nextPracticeRecords,
    revisionRecords: nextRevisionRecords,
    tests: testsChanged ? nextTests : prev.tests,
  };
}

export function applyDeleteChapterToWorkspace(
  prev: StudyWorkspaceState,
  chapterId: string,
  now: string
): StudyWorkspaceState {
  const targetChapter = prev.chapters.find((c) => c.id === chapterId);
  if (!targetChapter) {
    return prev;
  }
  const targetPlannerId = targetChapter.plannerId;

  const nextChapters: Chapter[] = [];
  for (const c of prev.chapters) {
    if (c.id === chapterId) {
      continue;
    }
    if (c.prerequisiteIds.includes(chapterId)) {
      nextChapters.push({
        ...c,
        prerequisiteIds: c.prerequisiteIds.filter((id) => id !== chapterId),
        updatedAt: now,
      });
    } else {
      nextChapters.push(c);
    }
  }

  const removedLectureIds = new Set<string>();
  const survivingSamePlannerLectureIds = new Set<string>();
  const survivingLectures: Lecture[] = [];
  let lecturesRemoved = false;
  for (const l of prev.lectures) {
    if (l.plannerId === targetPlannerId && l.chapterId === chapterId) {
      removedLectureIds.add(l.id);
      lecturesRemoved = true;
    } else {
      survivingLectures.push(l);
      if (l.plannerId === targetPlannerId) {
        survivingSamePlannerLectureIds.add(l.id);
      }
    }
  }

  const removedTaskIds: string[] = [];
  const affectedSurvivingLectureIds = new Set<string>();
  const nextTasks: StudyTask[] = [];
  let tasksChanged = false;
  for (const t of prev.tasks) {
    if (t.plannerId === targetPlannerId && t.chapterId === chapterId) {
      removedTaskIds.push(t.id);
      tasksChanged = true;
      if (t.lectureId && survivingSamePlannerLectureIds.has(t.lectureId)) {
        affectedSurvivingLectureIds.add(t.lectureId);
      }
    } else {
      const clearChapter = t.chapterId === chapterId;
      const clearLecture = Boolean(t.lectureId && removedLectureIds.has(t.lectureId));
      if (clearChapter || clearLecture) {
        tasksChanged = true;
        nextTasks.push({
          ...t,
          ...(clearChapter ? { chapterId: undefined } : {}),
          ...(clearLecture ? { lectureId: undefined } : {}),
          updatedAt: now,
        });
      } else {
        nextTasks.push(t);
      }
    }
  }

  const nextDailyPlans =
    removedTaskIds.length > 0
      ? removeTaskIdsFromDailyPlans(prev.dailyPlans, removedTaskIds)
      : prev.dailyPlans;

  const filteredPractice = prev.practiceRecords.filter(
    (p) => !(p.plannerId === targetPlannerId && p.chapterId === chapterId)
  );
  const nextPracticeRecords =
    filteredPractice.length === prev.practiceRecords.length
      ? prev.practiceRecords
      : filteredPractice;

  const filteredRevisions = prev.revisionRecords.filter(
    (r) => !(r.plannerId === targetPlannerId && r.chapterId === chapterId)
  );
  const nextRevisionRecords =
    filteredRevisions.length === prev.revisionRecords.length
      ? prev.revisionRecords
      : filteredRevisions;

  let testsChanged = false;
  const nextTests = prev.tests.map((test) => {
    if (!test.chapterIds.includes(chapterId)) {
      return test;
    }
    testsChanged = true;
    return {
      ...test,
      chapterIds: test.chapterIds.filter((id) => id !== chapterId),
      updatedAt: now,
    };
  });

  const finalTasks = tasksChanged ? nextTasks : prev.tasks;
  const baseLectures = lecturesRemoved ? survivingLectures : prev.lectures;
  const nextLectures =
    affectedSurvivingLectureIds.size > 0
      ? reconcileLecturesForIds(
          { ...prev, lectures: baseLectures },
          finalTasks,
          affectedSurvivingLectureIds,
          now,
          'task_sync'
        )
      : baseLectures;

  return {
    ...prev,
    chapters: nextChapters,
    lectures: nextLectures,
    tasks: finalTasks,
    dailyPlans: nextDailyPlans,
    practiceRecords: nextPracticeRecords,
    revisionRecords: nextRevisionRecords,
    tests: testsChanged ? nextTests : prev.tests,
  };
}

export function applyDeleteExamProfileToWorkspace(
  prev: StudyWorkspaceState,
  examId: string,
  now: string
): StudyWorkspaceState {
  if (!prev.examProfiles.some((e) => e.id === examId)) {
    return prev;
  }

  const nextExamProfiles = prev.examProfiles.filter((e) => e.id !== examId);

  let subjectsChanged = false;
  const nextSubjects = prev.subjects.map((s) => {
    if (!s.examProfileIds.includes(examId)) {
      return s;
    }
    subjectsChanged = true;
    return {
      ...s,
      examProfileIds: s.examProfileIds.filter((id) => id !== examId),
      updatedAt: now,
    };
  });

  let testsChanged = false;
  const nextTests = prev.tests.map((test) => {
    if (test.examProfileId !== examId) {
      return test;
    }
    testsChanged = true;
    return {
      ...test,
      examProfileId: undefined,
      updatedAt: now,
    };
  });

  return {
    ...prev,
    examProfiles: nextExamProfiles,
    subjects: subjectsChanged ? nextSubjects : prev.subjects,
    tests: testsChanged ? nextTests : prev.tests,
  };
}

export interface OwnedScheduleDraft {
  plannerId: string;
  output: SchedulerOutput;
}

export interface PlannerDraftControlState {
  activePlannerId: string;
  genMode: SchedulingMode;
  genCapacityMin: number;
  draftPlan: OwnedScheduleDraft | null;
  planActivatedMsg: string;
  draftError: string;
}

export function reconcilePlannerDraftStateOnPlannerChange(
  prev: PlannerDraftControlState,
  nextPlanner: Pick<Planner, 'id' | 'schedulingMode' | 'dailyCapacityMinutes'>
): PlannerDraftControlState {
  if (prev.activePlannerId === nextPlanner.id) {
    return prev;
  }
  return {
    activePlannerId: nextPlanner.id,
    genMode: nextPlanner.schedulingMode,
    genCapacityMin: nextPlanner.dailyCapacityMinutes,
    draftPlan: null,
    planActivatedMsg: '',
    draftError: '',
  };
}

export type ScheduleDraftAcceptanceResult =
  | { ok: true; plannerId: string }
  | {
      ok: false;
      reason: 'missing_draft' | 'planner_mismatch' | 'planner_missing' | 'foreign_tasks';
      error: string;
    };

export function validateScheduleDraftAcceptance(params: {
  draft: OwnedScheduleDraft | null;
  activePlannerId: string;
  planners: ReadonlyArray<Pick<Planner, 'id'>>;
}): ScheduleDraftAcceptanceResult {
  const { draft, activePlannerId, planners } = params;
  if (!draft) {
    return {
      ok: false,
      reason: 'missing_draft',
      error: 'There is no draft plan to activate. Please generate a plan first.',
    };
  }
  if (!activePlannerId || draft.plannerId !== activePlannerId) {
    return {
      ok: false,
      reason: 'planner_mismatch',
      error: 'This draft plan belongs to another planner and cannot be applied here. Please generate a new plan.',
    };
  }
  if (!planners.some((p) => p.id === draft.plannerId)) {
    return {
      ok: false,
      reason: 'planner_missing',
      error: 'This planner is no longer available. Please select an existing planner and generate a new plan.',
    };
  }
  if (draft.output.tasks.some((t) => t.plannerId !== draft.plannerId)) {
    return {
      ok: false,
      reason: 'foreign_tasks',
      error: 'This draft contains tasks from another planner and cannot be activated. Please generate a new plan.',
    };
  }
  return { ok: true, plannerId: draft.plannerId };
}

export function applyGeneratedScheduleToWorkspace(
  prev: StudyWorkspaceState,
  plannerId: string,
  newTasks: StudyTask[],
  now: string
): StudyWorkspaceState {
  if (!plannerId || !prev.planners.some((p) => p.id === plannerId)) {
    return prev;
  }
  if (newTasks.some((t) => t.plannerId !== plannerId)) {
    return prev;
  }

  const newTaskIdSet = new Set(newTasks.map((t) => t.id));
  const replacedTaskIds = prev.tasks
    .filter((t) => t.plannerId === plannerId && !newTaskIdSet.has(t.id))
    .map((t) => t.id);
  const affectedLectureIds = new Set<string>();
  for (const t of prev.tasks) {
    if (t.plannerId === plannerId && t.lectureId) {
      affectedLectureIds.add(t.lectureId);
    }
  }
  for (const t of newTasks) {
    if (t.lectureId) {
      affectedLectureIds.add(t.lectureId);
    }
  }
  const otherPlannerTasks = prev.tasks.filter((t) => t.plannerId !== plannerId);
  const nextTasks = [...otherPlannerTasks, ...newTasks];
  const nextLectures =
    affectedLectureIds.size > 0
      ? reconcileLecturesForIds(prev, nextTasks, affectedLectureIds, now, 'task_sync')
      : prev.lectures;
  return {
    ...prev,
    tasks: nextTasks,
    lectures: nextLectures,
    dailyPlans: removeTaskIdsFromDailyPlans(prev.dailyPlans, replacedTaskIds, plannerId),
    planners: prev.planners.map((p) =>
      p.id === plannerId ? { ...p, lastGeneratedAt: now, updatedAt: now } : p
    ),
  };
}

export type CalendarViewMode = 'daily' | 'weekly' | 'monthly';

export interface CalendarFilterState<TMode extends string = CalendarViewMode> {
  activePlannerId: string;
  plannerFilter: string;
  subjectFilter: string;
  selectedTask: StudyTask | null;
  viewMode?: TMode;
  focusDate?: string;
}

export function reconcileCalendarFilterState<TMode extends string = CalendarViewMode>(
  prev: CalendarFilterState<TMode>,
  params: {
    nextActivePlannerId: string;
    planners: ReadonlyArray<Pick<Planner, 'id'>>;
    subjects: ReadonlyArray<Pick<Subject, 'id' | 'plannerId'>>;
  }
): CalendarFilterState<TMode> {
  const { nextActivePlannerId, planners, subjects } = params;
  const activeChanged = prev.activePlannerId !== nextActivePlannerId;

  let nextPlannerFilter = activeChanged ? nextActivePlannerId : prev.plannerFilter;
  if (nextPlannerFilter !== 'all' && !planners.some((p) => p.id === nextPlannerFilter)) {
    nextPlannerFilter = nextActivePlannerId;
  }

  let nextSubjectFilter =
    activeChanged || nextPlannerFilter !== prev.plannerFilter ? 'all' : prev.subjectFilter;
  if (nextSubjectFilter !== 'all') {
    const subjectInScope = subjects.some(
      (s) =>
        s.id === nextSubjectFilter &&
        planners.some((p) => p.id === s.plannerId) &&
        (nextPlannerFilter === 'all' || s.plannerId === nextPlannerFilter)
    );
    if (!subjectInScope) {
      nextSubjectFilter = 'all';
    }
  }

  let nextSelectedTask: StudyTask | null = prev.selectedTask;
  if (nextSelectedTask) {
    const taskPlannerExists = planners.some((p) => p.id === nextSelectedTask!.plannerId);
    const inPlannerScope =
      nextPlannerFilter === 'all' || nextSelectedTask.plannerId === nextPlannerFilter;
    const inSubjectScope =
      nextSubjectFilter === 'all' || nextSelectedTask.subjectId === nextSubjectFilter;
    if (!taskPlannerExists || !inPlannerScope || !inSubjectScope) {
      nextSelectedTask = null;
    }
  }

  if (
    prev.activePlannerId === nextActivePlannerId &&
    nextPlannerFilter === prev.plannerFilter &&
    nextSubjectFilter === prev.subjectFilter &&
    nextSelectedTask === prev.selectedTask
  ) {
    return prev;
  }

  return {
    ...prev,
    activePlannerId: nextActivePlannerId,
    plannerFilter: nextPlannerFilter,
    subjectFilter: nextSubjectFilter,
    selectedTask: nextSelectedTask,
  };
}

// ============================================================================
// Pure Planner-Ownership Validated Mutation Helpers (Task 0.2B.5B)
// ============================================================================

export function addExamProfileToWorkspace(
  prev: StudyWorkspaceState,
  input: Omit<ExamProfile, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
  meta: { id: string; now: string }
): StudyWorkspaceState {
  if (!validatePlannerExists(prev, input.plannerId).ok) {
    return prev;
  }
  const safeTargetYear = sanitizeFiniteIntRange(
    input.targetYear,
    2024,
    2040,
    new Date().getFullYear() + 1
  );
  return {
    ...prev,
    examProfiles: [
      ...prev.examProfiles,
      {
        ...input,
        plannerId: input.plannerId,
        targetYear: safeTargetYear,
        id: meta.id,
        userId: prev.profile.userId,
        createdAt: meta.now,
        updatedAt: meta.now,
      },
    ],
  };
}

export function updateExamProfileInWorkspace(
  prev: StudyWorkspaceState,
  examId: string,
  patch: Partial<ExamProfile>,
  now: string
): StudyWorkspaceState {
  const index = prev.examProfiles.findIndex((e) => e.id === examId);
  if (index === -1) return prev;
  const existing = prev.examProfiles[index];

  if (!validatePlannerExists(prev, existing.plannerId).ok) {
    return prev;
  }
  if ('plannerId' in patch && patch.plannerId !== existing.plannerId) {
    return prev;
  }

  const nextExam: ExamProfile = {
    ...existing,
    ...patch,
    id: existing.id,
    userId: existing.userId,
    plannerId: existing.plannerId,
    createdAt: existing.createdAt,
    targetYear:
      'targetYear' in patch
        ? sanitizeFiniteIntRange(patch.targetYear, 2024, 2040, existing.targetYear)
        : existing.targetYear,
    updatedAt: now,
  };
  const nextExamProfiles = prev.examProfiles.slice();
  nextExamProfiles[index] = nextExam;
  return {
    ...prev,
    examProfiles: nextExamProfiles,
  };
}

export function addSubjectToWorkspace(
  prev: StudyWorkspaceState,
  input: Omit<Subject, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
  meta: { id: string; now: string }
): { nextState: StudyWorkspaceState; ok: boolean } {
  const examCheck = validateExamProfileIdsOwnership(
    prev,
    input.plannerId,
    input.examProfileIds ?? []
  );
  if (!examCheck.ok) {
    return { nextState: prev, ok: false };
  }
  const safeEstimatedHours = sanitizeFiniteRange(input.estimatedHours, 0, 5000, 0);
  return {
    ok: true,
    nextState: {
      ...prev,
      subjects: [
        ...prev.subjects,
        {
          ...input,
          plannerId: input.plannerId,
          examProfileIds: examCheck.value,
          estimatedHours: safeEstimatedHours,
          id: meta.id,
          userId: prev.profile.userId,
          createdAt: meta.now,
          updatedAt: meta.now,
        },
      ],
    },
  };
}

export function updateSubjectInWorkspace(
  prev: StudyWorkspaceState,
  subjectId: string,
  patch: Partial<Subject>,
  now: string
): StudyWorkspaceState {
  const index = prev.subjects.findIndex((s) => s.id === subjectId);
  if (index === -1) return prev;
  const existing = prev.subjects[index];

  if (!validatePlannerExists(prev, existing.plannerId).ok) {
    return prev;
  }
  if ('plannerId' in patch && patch.plannerId !== existing.plannerId) {
    return prev;
  }

  let nextExamProfileIds = existing.examProfileIds;
  if ('examProfileIds' in patch) {
    const examCheck = validateExamProfileIdsOwnership(
      prev,
      existing.plannerId,
      patch.examProfileIds
    );
    if (!examCheck.ok) return prev;
    nextExamProfileIds = examCheck.value;
  }

  const nextSubject: Subject = {
    ...existing,
    ...patch,
    id: existing.id,
    userId: existing.userId,
    plannerId: existing.plannerId,
    examProfileIds: nextExamProfileIds,
    createdAt: existing.createdAt,
    estimatedHours:
      'estimatedHours' in patch
        ? sanitizeFiniteRange(patch.estimatedHours, 0, 5000, existing.estimatedHours)
        : existing.estimatedHours,
    updatedAt: now,
  };
  const nextSubjects = prev.subjects.slice();
  nextSubjects[index] = nextSubject;
  return {
    ...prev,
    subjects: nextSubjects,
  };
}

export function addChapterToWorkspace(
  prev: StudyWorkspaceState,
  input: Omit<Chapter, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
  meta: { id: string; now: string }
): { nextState: StudyWorkspaceState; ok: boolean } {
  if (!validateSubjectOwnership(prev, input.plannerId, input.subjectId).ok) {
    return { nextState: prev, ok: false };
  }
  const prereqCheck = validatePrerequisiteChapterIds(
    prev,
    input.plannerId,
    input.prerequisiteIds ?? [],
    meta.id
  );
  if (!prereqCheck.ok) {
    return { nextState: prev, ok: false };
  }

  const safeEstimatedHours = sanitizeFiniteRange(input.estimatedHours, 0, 1000, 0);
  const safeProgress = {
    lectures: sanitizeFiniteRange(input.progress?.lectures, 0, 100, 0),
    notes: sanitizeFiniteRange(input.progress?.notes, 0, 100, 0),
    practice: sanitizeFiniteRange(input.progress?.practice, 0, 100, 0),
    pyq: sanitizeFiniteRange(input.progress?.pyq, 0, 100, 0),
    revision: sanitizeFiniteRange(input.progress?.revision, 0, 100, 0),
  };

  return {
    ok: true,
    nextState: {
      ...prev,
      chapters: [
        ...prev.chapters,
        {
          ...input,
          plannerId: input.plannerId,
          subjectId: input.subjectId,
          prerequisiteIds: prereqCheck.value,
          estimatedHours: safeEstimatedHours,
          progress: safeProgress,
          id: meta.id,
          userId: prev.profile.userId,
          createdAt: meta.now,
          updatedAt: meta.now,
        },
      ],
    },
  };
}

export function updateChapterInWorkspace(
  prev: StudyWorkspaceState,
  chapterId: string,
  patch: Partial<Chapter>,
  now: string
): StudyWorkspaceState {
  const index = prev.chapters.findIndex((c) => c.id === chapterId);
  if (index === -1) return prev;
  const existing = prev.chapters[index];

  if (!validatePlannerExists(prev, existing.plannerId).ok) {
    return prev;
  }
  if ('plannerId' in patch && patch.plannerId !== existing.plannerId) {
    return prev;
  }

  let nextSubjectId = existing.subjectId;
  if ('subjectId' in patch) {
    if (!validateSubjectOwnership(prev, existing.plannerId, patch.subjectId).ok) {
      return prev;
    }
    nextSubjectId = patch.subjectId as string;
  }

  let nextPrerequisiteIds = existing.prerequisiteIds;
  if ('prerequisiteIds' in patch) {
    const prereqCheck = validatePrerequisiteChapterIds(
      prev,
      existing.plannerId,
      patch.prerequisiteIds,
      existing.id
    );
    if (!prereqCheck.ok) return prev;
    nextPrerequisiteIds = prereqCheck.value;
  }

  const nextEstimatedHours =
    'estimatedHours' in patch
      ? sanitizeFiniteRange(patch.estimatedHours, 0, 1000, existing.estimatedHours)
      : existing.estimatedHours;
  const nextProgress = patch.progress
    ? {
        lectures: sanitizeFiniteRange(patch.progress.lectures, 0, 100, existing.progress.lectures),
        notes: sanitizeFiniteRange(patch.progress.notes, 0, 100, existing.progress.notes),
        practice: sanitizeFiniteRange(patch.progress.practice, 0, 100, existing.progress.practice),
        pyq: sanitizeFiniteRange(patch.progress.pyq, 0, 100, existing.progress.pyq),
        revision: sanitizeFiniteRange(patch.progress.revision, 0, 100, existing.progress.revision),
      }
    : existing.progress;

  const nextChapter: Chapter = {
    ...existing,
    ...patch,
    id: existing.id,
    userId: existing.userId,
    plannerId: existing.plannerId,
    subjectId: nextSubjectId,
    prerequisiteIds: nextPrerequisiteIds,
    createdAt: existing.createdAt,
    estimatedHours: nextEstimatedHours,
    progress: nextProgress,
    updatedAt: now,
  };
  const nextChapters = prev.chapters.slice();
  nextChapters[index] = nextChapter;
  return {
    ...prev,
    chapters: nextChapters,
  };
}

export function importSyllabusTemplateToWorkspace(
  prev: StudyWorkspaceState,
  templateId: string,
  plannerId: string,
  now: string,
  createId: (prefix: string) => string
): { nextState: StudyWorkspaceState; result: { subjectsAdded: number; chaptersAdded: number } } {
  const tpl = PREDEFINED_SYLLABI.find((t) => t.id === templateId);
  if (!tpl || !validatePlannerExists(prev, plannerId).ok) {
    return { nextState: prev, result: { subjectsAdded: 0, chaptersAdded: 0 } };
  }

  const nextSubjects = [...prev.subjects];
  const nextChapters = [...prev.chapters];
  let subjectsAdded = 0;
  let chaptersAdded = 0;

  for (const tplSub of tpl.subjects) {
    let existingSub = nextSubjects.find(
      (s) => s.plannerId === plannerId && s.name.toLowerCase() === tplSub.name.toLowerCase()
    );
    if (!existingSub) {
      existingSub = {
        id: createId('sub'),
        userId: prev.profile.userId,
        plannerId,
        name: tplSub.name,
        category: tplSub.category,
        examProfileIds: [],
        priority: 'high',
        targetCompletionDate: '',
        estimatedHours: tplSub.estimatedHours,
        color: tplSub.color,
        notes: `Imported from ${tpl.label}`,
        createdAt: now,
        updatedAt: now,
      };
      nextSubjects.push(existingSub);
      subjectsAdded++;
    }

    for (const tplCh of tplSub.chapters) {
      const exists = nextChapters.some(
        (c) =>
          c.plannerId === plannerId &&
          c.subjectId === existingSub!.id &&
          c.title.toLowerCase() === tplCh.title.toLowerCase()
      );
      if (!exists) {
        nextChapters.push({
          id: createId('ch'),
          userId: prev.profile.userId,
          plannerId,
          subjectId: existingSub.id,
          title: tplCh.title,
          status: 'not_started',
          difficulty: tplCh.difficulty,
          priority: 'medium',
          estimatedHours: tplCh.estimatedHours,
          prerequisiteIds: [],
          subtopics: tplCh.subtopics.map((st) => ({ id: createId('st'), title: st, completed: false })),
          progress: { lectures: 0, notes: 0, practice: 0, pyq: 0, revision: 0 },
          applicableComponents: {
            lectures: true,
            notes: true,
            practice: tplSub.name !== 'English Core',
            pyq: tplSub.name !== 'English Core',
            revision: true,
          },
          createdAt: now,
          updatedAt: now,
        });
        chaptersAdded++;
      }
    }
  }

  if (subjectsAdded === 0 && chaptersAdded === 0) {
    return { nextState: prev, result: { subjectsAdded: 0, chaptersAdded: 0 } };
  }

  return {
    nextState: {
      ...prev,
      subjects: nextSubjects,
      chapters: nextChapters,
    },
    result: { subjectsAdded, chaptersAdded },
  };
}

export function addLectureToWorkspace(
  prev: StudyWorkspaceState,
  input: Omit<Lecture, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
  meta: { id: string; now: string }
): { nextState: StudyWorkspaceState; ok: boolean } {
  if (!validateSubjectOwnership(prev, input.plannerId, input.subjectId).ok) {
    return { nextState: prev, ok: false };
  }
  if (!validateChapterOwnership(prev, input.plannerId, input.chapterId, input.subjectId).ok) {
    return { nextState: prev, ok: false };
  }

  return {
    ok: true,
    nextState: {
      ...prev,
      lectures: [
        ...prev.lectures,
        {
          ...input,
          plannerId: input.plannerId,
          subjectId: input.subjectId,
          chapterId: input.chapterId,
          durationMinutes: sanitizeFiniteIntRange(input.durationMinutes, 1, 1440, 60),
          playbackSpeed: sanitizeFiniteRange(input.playbackSpeed, 0.5, 4, 1),
          notesMinutes: sanitizeFiniteIntRange(input.notesMinutes, 0, 600, 0),
          watchedMinutes: sanitizeFiniteIntRange(input.watchedMinutes, 0, 1440, 0),
          resumePositionMinutes: sanitizeFiniteIntRange(input.resumePositionMinutes, 0, 1440, 0),
          id: meta.id,
          userId: prev.profile.userId,
          createdAt: meta.now,
          updatedAt: meta.now,
        },
      ],
    },
  };
}

export function bulkImportLecturesToWorkspace(
  prev: StudyWorkspaceState,
  items: Array<Omit<Lecture, 'id' | 'userId' | 'createdAt' | 'updatedAt'>>,
  now: string,
  createId: (prefix: string) => string
): { nextState: StudyWorkspaceState; result: number } {
  if (items.length === 0) {
    return { nextState: prev, result: 0 };
  }

  for (const item of items) {
    if (!validateSubjectOwnership(prev, item.plannerId, item.subjectId).ok) {
      return { nextState: prev, result: 0 };
    }
    if (!validateChapterOwnership(prev, item.plannerId, item.chapterId, item.subjectId).ok) {
      return { nextState: prev, result: 0 };
    }
  }

  const added: Lecture[] = items.map((item) => ({
    ...item,
    plannerId: item.plannerId,
    subjectId: item.subjectId,
    chapterId: item.chapterId,
    durationMinutes: sanitizeFiniteIntRange(item.durationMinutes, 1, 1440, 90),
    playbackSpeed: sanitizeFiniteRange(item.playbackSpeed, 0.5, 4, 1),
    notesMinutes: sanitizeFiniteIntRange(item.notesMinutes, 0, 600, 15),
    watchedMinutes: sanitizeFiniteIntRange(item.watchedMinutes, 0, 1440, 0),
    resumePositionMinutes: sanitizeFiniteIntRange(item.resumePositionMinutes, 0, 1440, 0),
    id: createId('lec'),
    userId: prev.profile.userId,
    createdAt: now,
    updatedAt: now,
  }));

  return {
    nextState: { ...prev, lectures: [...prev.lectures, ...added] },
    result: added.length,
  };
}

export function updateLectureInWorkspace(
  prev: StudyWorkspaceState,
  lectureId: string,
  patch: Partial<Lecture>,
  now: string,
  opts?: { createHistId?: () => string; timestamp?: string }
): StudyWorkspaceState {
  const index = prev.lectures.findIndex((l) => l.id === lectureId);
  if (index === -1) return prev;
  const existing = prev.lectures[index];

  if (!validatePlannerExists(prev, existing.plannerId).ok) {
    return prev;
  }
  if ('plannerId' in patch && patch.plannerId !== existing.plannerId) {
    return prev;
  }

  const nextSubjectId = 'subjectId' in patch ? (patch.subjectId as string) : existing.subjectId;
  const nextChapterId = 'chapterId' in patch ? (patch.chapterId as string) : existing.chapterId;
  if ('subjectId' in patch || 'chapterId' in patch) {
    if (!validateSubjectOwnership(prev, existing.plannerId, nextSubjectId).ok) {
      return prev;
    }
    if (!validateChapterOwnership(prev, existing.plannerId, nextChapterId, nextSubjectId).ok) {
      return prev;
    }
  }

  const nextStatus = 'status' in patch && patch.status !== undefined ? patch.status : existing.status;
  const progress = normalizeLectureProgress(existing, {
    nextDurationMinutes: 'durationMinutes' in patch ? patch.durationMinutes : undefined,
    nextStatus,
    hasExplicitWatched: 'watchedMinutes' in patch,
    watchedMinutes: patch.watchedMinutes,
    hasExplicitResume: 'resumePositionMinutes' in patch,
    resumePositionMinutes: patch.resumePositionMinutes,
    origin: 'lecture_update',
  });

  const nextLecture: Lecture = {
    ...existing,
    ...patch,
    id: existing.id,
    userId: existing.userId,
    plannerId: existing.plannerId,
    subjectId: nextSubjectId,
    chapterId: nextChapterId,
    status: nextStatus,
    createdAt: existing.createdAt,
    durationMinutes: progress.durationMinutes,
    playbackSpeed:
      'playbackSpeed' in patch
        ? sanitizeFiniteRange(patch.playbackSpeed, 0.5, 4, existing.playbackSpeed)
        : existing.playbackSpeed,
    notesMinutes:
      'notesMinutes' in patch
        ? sanitizeFiniteIntRange(patch.notesMinutes, 0, 600, existing.notesMinutes)
        : existing.notesMinutes,
    watchedMinutes: progress.watchedMinutes,
    resumePositionMinutes: progress.resumePositionMinutes,
    updatedAt: now,
  };
  const nextLectures = prev.lectures.slice();
  nextLectures[index] = nextLecture;

  const statusChanged = 'status' in patch && patch.status !== undefined && patch.status !== existing.status;
  if (!statusChanged) {
    return {
      ...prev,
      lectures: nextLectures,
    };
  }

  const linkedTasks = prev.tasks
    .filter((t) => t.plannerId === existing.plannerId && t.lectureId === existing.id)
    .sort((a, b) => {
      const dateCmp = cmpCodeUnitAsc(a.date, b.date);
      if (dateCmp !== 0) return dateCmp;
      const seqCmp = a.sequence - b.sequence;
      if (seqCmp !== 0) return seqCmp;
      return cmpCodeUnitAsc(a.id, b.id);
    });

  if (linkedTasks.length === 0) {
    return {
      ...prev,
      lectures: nextLectures,
    };
  }

  const taskUpdates = new Map<
    string,
    {
      status: TaskStatus;
      actualMinutes: number;
      skipReason: string | undefined;
      action: TaskHistoryEntry['action'];
      reason: string;
    }
  >();

  const titleForReason = nextLecture.title;
  if (nextStatus === 'not_started') {
    const reason = clampText(`Synced from lecture reset: ${titleForReason}`, MAX_REASON_TEXT_LEN);
    for (const t of linkedTasks) {
      if (t.status === 'completed' || t.status === 'in_progress' || t.status === 'skipped') {
        taskUpdates.set(t.id, {
          status: 'pending',
          actualMinutes: 0,
          skipReason: undefined,
          action: 'undone',
          reason,
        });
      }
    }
  } else if (nextStatus === 'in_progress') {
    const currentDerived = deriveLectureStatusFromLinkedTasks(linkedTasks);
    if (currentDerived !== 'in_progress') {
      const completedTasks = linkedTasks.filter((t) => t.status === 'completed');
      if (completedTasks.length > 0) {
        const picked = selectTaskToReopen(completedTasks);
        const reasonPrefix =
          existing.status === 'completed'
            ? 'Synced from lecture reopened: '
            : 'Synced from lecture started: ';
        taskUpdates.set(picked.id, {
          status: 'in_progress',
          actualMinutes: picked.actualMinutes,
          skipReason: undefined,
          action: 'started',
          reason: clampText(`${reasonPrefix}${titleForReason}`, MAX_REASON_TEXT_LEN),
        });
      } else {
        const picked = selectTaskToStart(linkedTasks);
        taskUpdates.set(picked.id, {
          status: 'in_progress',
          actualMinutes: picked.actualMinutes,
          skipReason: undefined,
          action: 'started',
          reason: clampText(`Synced from lecture started: ${titleForReason}`, MAX_REASON_TEXT_LEN),
        });
      }
    }
  } else if (nextStatus === 'completed') {
    const allSkipped = linkedTasks.every((t) => t.status === 'skipped');
    const reason = clampText(`Synced from lecture completion: ${titleForReason}`, MAX_REASON_TEXT_LEN);
    for (const t of linkedTasks) {
      const shouldComplete = allSkipped
        ? t.status === 'skipped'
        : t.status === 'pending' || t.status === 'in_progress' || t.status === 'deferred';
      if (shouldComplete) {
        taskUpdates.set(t.id, {
          status: 'completed',
          actualMinutes: t.actualMinutes === 0 ? t.estimatedMinutes : t.actualMinutes,
          skipReason: undefined,
          action: 'completed',
          reason,
        });
      }
    }
  } else if (nextStatus === 'skipped') {
    const reason = clampText(`Synced from skipped lecture: ${titleForReason}`, MAX_REASON_TEXT_LEN);
    for (const t of linkedTasks) {
      if (t.status !== 'skipped') {
        taskUpdates.set(t.id, {
          status: 'skipped',
          actualMinutes: t.actualMinutes,
          skipReason: reason,
          action: 'skipped',
          reason,
        });
      }
    }
  }

  if (taskUpdates.size === 0) {
    return {
      ...prev,
      lectures: nextLectures,
    };
  }

  let fallbackSeq = 0;
  const createHistId =
    opts?.createHistId ?? (() => `hist_${now}_${existing.id}_${++fallbackSeq}`);
  const usedIds = new Set(prev.taskHistory.map((h) => sanitizeId(h.id)));
  const fallbackCounter = { value: 0 };
  const histTimestamp = opts?.timestamp ?? new Date().toISOString();

  const newHistEntries: TaskHistoryEntry[] = [];
  for (const t of linkedTasks) {
    const upd = taskUpdates.get(t.id);
    if (!upd) continue;
    newHistEntries.push({
      id: allocateUniqueHistoryId(createHistId, usedIds, fallbackCounter),
      userId: prev.profile.userId,
      plannerId: existing.plannerId,
      taskId: t.id,
      taskTitle: t.title,
      action: upd.action,
      fromStatus: t.status,
      toStatus: upd.status,
      reason: upd.reason,
      timestamp: histTimestamp,
    });
  }

  const nextTasks = prev.tasks.map((t) => {
    const upd = taskUpdates.get(t.id);
    if (!upd) return t;
    return {
      ...t,
      status: upd.status,
      actualMinutes: upd.actualMinutes,
      skipReason: upd.skipReason,
      updatedAt: now,
    };
  });

  return {
    ...prev,
    lectures: nextLectures,
    tasks: nextTasks,
    taskHistory: [...newHistEntries, ...prev.taskHistory].slice(0, MAX_LOCAL_TASK_HISTORY),
  };
}

export function addTaskToWorkspace(
  prev: StudyWorkspaceState,
  input: Omit<StudyTask, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
  meta: { id: string; histId: string; now: string; timestamp?: string }
): { nextState: StudyWorkspaceState; ok: boolean } {
  if (
    !validateStudyTaskLinks(prev, input.plannerId, {
      subjectId: input.subjectId,
      chapterId: input.chapterId,
      lectureId: input.lectureId,
    }).ok
  ) {
    return { nextState: prev, ok: false };
  }

  const newTask: StudyTask = {
    ...input,
    plannerId: input.plannerId,
    estimatedMinutes: sanitizeFiniteIntRange(input.estimatedMinutes, 1, 720, 30),
    actualMinutes: sanitizeFiniteIntRange(input.actualMinutes, 0, 1440, 0),
    sequence: sanitizeFiniteIntRange(input.sequence, 0, 1000, 0),
    id: meta.id,
    userId: prev.profile.userId,
    createdAt: meta.now,
    updatedAt: meta.now,
  };
  const nextTasks = [...prev.tasks, newTask];
  const nextLectures = input.lectureId
    ? reconcileLecturesForIds(prev, nextTasks, [input.lectureId], meta.now, 'task_sync')
    : prev.lectures;

  const usedIds = new Set(prev.taskHistory.map((h) => sanitizeId(h.id)));
  const fallbackCounter = { value: 0 };
  const entryId = allocateUniqueHistoryId(() => meta.histId, usedIds, fallbackCounter);

  return {
    ok: true,
    nextState: {
      ...prev,
      tasks: nextTasks,
      lectures: nextLectures,
      taskHistory: [
        {
          id: entryId,
          userId: prev.profile.userId,
          plannerId: input.plannerId,
          taskId: meta.id,
          taskTitle: input.title,
          action: 'created',
          toStatus: input.status,
          timestamp: meta.timestamp ?? new Date().toISOString(),
        },
        ...prev.taskHistory.slice(0, MAX_LOCAL_TASK_HISTORY - 1),
      ],
    },
  };
}

export function updateTaskInWorkspace(
  prev: StudyWorkspaceState,
  taskId: string,
  patch: Partial<StudyTask>,
  now: string
): StudyWorkspaceState {
  const index = prev.tasks.findIndex((t) => t.id === taskId);
  if (index === -1) return prev;
  const existing = prev.tasks[index];

  if (!validatePlannerExists(prev, existing.plannerId).ok) {
    return prev;
  }
  if ('plannerId' in patch && patch.plannerId !== existing.plannerId) {
    return prev;
  }

  const nextSubjectId = 'subjectId' in patch ? patch.subjectId : existing.subjectId;
  const nextChapterId = 'chapterId' in patch ? patch.chapterId : existing.chapterId;
  const nextLectureId = 'lectureId' in patch ? patch.lectureId : existing.lectureId;
  if ('subjectId' in patch || 'chapterId' in patch || 'lectureId' in patch) {
    if (
      !validateStudyTaskLinks(prev, existing.plannerId, {
        subjectId: nextSubjectId,
        chapterId: nextChapterId,
        lectureId: nextLectureId,
      }).ok
    ) {
      return prev;
    }
  }

  const nextTask: StudyTask = {
    ...existing,
    ...patch,
    id: existing.id,
    userId: existing.userId,
    plannerId: existing.plannerId,
    subjectId: nextSubjectId,
    chapterId: nextChapterId,
    lectureId: nextLectureId,
    createdAt: existing.createdAt,
    estimatedMinutes:
      'estimatedMinutes' in patch
        ? sanitizeFiniteIntRange(patch.estimatedMinutes, 1, 720, existing.estimatedMinutes)
        : existing.estimatedMinutes,
    actualMinutes:
      'actualMinutes' in patch
        ? sanitizeFiniteIntRange(patch.actualMinutes, 0, 1440, existing.actualMinutes)
        : existing.actualMinutes,
    sequence:
      'sequence' in patch
        ? sanitizeFiniteIntRange(patch.sequence, 0, 1000, existing.sequence)
        : existing.sequence,
    updatedAt: now,
  };
  const nextTasks = prev.tasks.slice();
  nextTasks[index] = nextTask;
  const shouldReconcileLectures = 'status' in patch || 'lectureId' in patch;
  const nextLectures = shouldReconcileLectures
    ? reconcileLecturesForIds(prev, nextTasks, [existing.lectureId, nextLectureId], now, 'task_sync')
    : prev.lectures;
  return {
    ...prev,
    tasks: nextTasks,
    lectures: nextLectures,
  };
}

export function addTestRecordToWorkspace(
  prev: StudyWorkspaceState,
  input: Omit<TestRecord, 'id' | 'userId' | 'auditHistory' | 'createdAt' | 'updatedAt'>,
  meta: { id: string; auditId: string; now: string; timestamp?: string }
): { nextState: StudyWorkspaceState; ok: boolean } {
  const linkCheck = validateTestRecordLinks(prev, input.plannerId, {
    examProfileId: input.examProfileId,
    subjectIds: input.subjectIds ?? [],
    chapterIds: input.chapterIds ?? [],
  });
  if (!linkCheck.ok) {
    return { nextState: prev, ok: false };
  }

  const safeDuration = sanitizeFiniteIntRange(input.durationMinutes, 5, 600, 180);
  const safeMaxMarks = sanitizeFiniteRange(input.maxMarks, 1, 2000, 100);
  const safeObtainedMarks = isFiniteNumber(input.obtainedMarks)
    ? sanitizeFiniteRange(input.obtainedMarks, -500, 2000, 0)
    : undefined;
  const safeCorrect = sanitizeFiniteIntRange(input.correctCount, 0, 1000, 0);
  const safeIncorrect = sanitizeFiniteIntRange(input.incorrectCount, 0, 1000, 0);
  const safeUnattempted = sanitizeFiniteIntRange(input.unattemptedCount, 0, 1000, 0);

  return {
    ok: true,
    nextState: {
      ...prev,
      tests: [
        ...prev.tests,
        {
          ...input,
          plannerId: input.plannerId,
          examProfileId: input.examProfileId,
          subjectIds: linkCheck.subjectIds,
          chapterIds: linkCheck.chapterIds,
          durationMinutes: safeDuration,
          maxMarks: safeMaxMarks,
          obtainedMarks: safeObtainedMarks,
          correctCount: safeCorrect,
          incorrectCount: safeIncorrect,
          unattemptedCount: safeUnattempted,
          id: meta.id,
          userId: prev.profile.userId,
          auditHistory:
            input.status === 'completed'
              ? [
                  {
                    id: meta.auditId,
                    editedAt: meta.timestamp ?? new Date().toISOString(),
                    summary: `Initial result recorded: ${safeObtainedMarks ?? 0}/${safeMaxMarks}`,
                    newMarks: safeObtainedMarks,
                  },
                ]
              : [],
          createdAt: meta.now,
          updatedAt: meta.now,
        },
      ],
    },
  };
}

export function updateTestRecordInWorkspace(
  prev: StudyWorkspaceState,
  testId: string,
  patch: Partial<TestRecord>,
  meta: { auditId: string; now: string; editSummary?: string; timestamp?: string }
): StudyWorkspaceState {
  const index = prev.tests.findIndex((t) => t.id === testId);
  if (index === -1) return prev;
  const existing = prev.tests[index];

  if (!validatePlannerExists(prev, existing.plannerId).ok) {
    return prev;
  }
  if ('plannerId' in patch && patch.plannerId !== existing.plannerId) {
    return prev;
  }

  let nextExamProfileId = existing.examProfileId;
  let nextSubjectIds = existing.subjectIds;
  let nextChapterIds = existing.chapterIds;
  if ('examProfileId' in patch || 'subjectIds' in patch || 'chapterIds' in patch) {
    const candidateExamProfileId =
      'examProfileId' in patch ? patch.examProfileId : existing.examProfileId;
    const candidateSubjectIds =
      'subjectIds' in patch ? patch.subjectIds : existing.subjectIds;
    const candidateChapterIds =
      'chapterIds' in patch ? patch.chapterIds : existing.chapterIds;
    const linkCheck = validateTestRecordLinks(prev, existing.plannerId, {
      examProfileId: candidateExamProfileId,
      subjectIds: candidateSubjectIds,
      chapterIds: candidateChapterIds,
    });
    if (!linkCheck.ok) return prev;
    nextExamProfileId = candidateExamProfileId;
    nextSubjectIds = linkCheck.subjectIds;
    nextChapterIds = linkCheck.chapterIds;
  }

  const nextDuration =
    'durationMinutes' in patch
      ? sanitizeFiniteIntRange(patch.durationMinutes, 5, 600, existing.durationMinutes)
      : existing.durationMinutes;
  const nextMaxMarks =
    'maxMarks' in patch
      ? sanitizeFiniteRange(patch.maxMarks, 1, 2000, existing.maxMarks)
      : existing.maxMarks;
  const nextObtainedMarks =
    'obtainedMarks' in patch
      ? patch.obtainedMarks === undefined
        ? undefined
        : isFiniteNumber(patch.obtainedMarks)
        ? sanitizeFiniteRange(patch.obtainedMarks, -500, 2000, existing.obtainedMarks ?? 0)
        : existing.obtainedMarks
      : existing.obtainedMarks;
  const nextCorrect =
    'correctCount' in patch
      ? sanitizeFiniteIntRange(patch.correctCount, 0, 1000, existing.correctCount)
      : existing.correctCount;
  const nextIncorrect =
    'incorrectCount' in patch
      ? sanitizeFiniteIntRange(patch.incorrectCount, 0, 1000, existing.incorrectCount)
      : existing.incorrectCount;
  const nextUnattempted =
    'unattemptedCount' in patch
      ? sanitizeFiniteIntRange(patch.unattemptedCount, 0, 1000, existing.unattemptedCount)
      : existing.unattemptedCount;

  const summary =
    meta.editSummary ||
    `Updated test (${
      isFiniteNumber(nextObtainedMarks) && nextObtainedMarks !== existing.obtainedMarks
        ? `marks ${existing.obtainedMarks ?? '-'} -> ${nextObtainedMarks}`
        : 'details edited'
    })`;
  const auditEntry = {
    id: meta.auditId,
    editedAt: meta.timestamp ?? new Date().toISOString(),
    summary,
    previousMarks: existing.obtainedMarks,
    newMarks: nextObtainedMarks,
    previousNotes: existing.analysisNotes,
  };

  const nextTest: TestRecord = {
    ...existing,
    ...patch,
    id: existing.id,
    userId: existing.userId,
    plannerId: existing.plannerId,
    examProfileId: nextExamProfileId,
    subjectIds: nextSubjectIds,
    chapterIds: nextChapterIds,
    createdAt: existing.createdAt,
    durationMinutes: nextDuration,
    maxMarks: nextMaxMarks,
    obtainedMarks: nextObtainedMarks,
    correctCount: nextCorrect,
    incorrectCount: nextIncorrect,
    unattemptedCount: nextUnattempted,
    auditHistory: [auditEntry, ...existing.auditHistory].slice(0, 50),
    updatedAt: meta.now,
  };
  const nextTests = prev.tests.slice();
  nextTests[index] = nextTest;
  return {
    ...prev,
    tests: nextTests,
  };
}

export function addRevisionRecordToWorkspace(
  prev: StudyWorkspaceState,
  input: Omit<RevisionRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
  meta: { id: string; now: string }
): { nextState: StudyWorkspaceState; ok: boolean } {
  if (!validateSubjectOwnership(prev, input.plannerId, input.subjectId).ok) {
    return { nextState: prev, ok: false };
  }
  if (!validateChapterOwnership(prev, input.plannerId, input.chapterId, input.subjectId).ok) {
    return { nextState: prev, ok: false };
  }
  return {
    ok: true,
    nextState: {
      ...prev,
      revisionRecords: [
        ...prev.revisionRecords,
        {
          ...input,
          plannerId: input.plannerId,
          subjectId: input.subjectId,
          chapterId: input.chapterId,
          cycleNumber: sanitizeFiniteIntRange(input.cycleNumber, 1, 20, 1),
          intervalDays: sanitizeFiniteIntRange(input.intervalDays, 1, 365, 1),
          id: meta.id,
          userId: prev.profile.userId,
          createdAt: meta.now,
          updatedAt: meta.now,
        },
      ],
    },
  };
}

export interface OwnedRecoveryPreview {
  plannerId: string;
  preview: RecoveryPreview;
}

function isOwnedRecoveryPreview(
  value: OwnedRecoveryPreview | RecoveryPreview
): value is OwnedRecoveryPreview {
  return (
    typeof value === 'object' &&
    value !== null &&
    'plannerId' in value &&
    'preview' in value &&
    typeof value.preview === 'object' &&
    value.preview !== null
  );
}

export function applyBacklogRecoveryToWorkspace(
  prev: StudyWorkspaceState,
  ownedOrPreview: OwnedRecoveryPreview | RecoveryPreview,
  expectedPlannerId: string,
  now: string,
  createHistId: () => string,
  timestamp?: string
): StudyWorkspaceState {
  if (!validatePlannerExists(prev, expectedPlannerId).ok) {
    return prev;
  }

  let preview: RecoveryPreview;
  if (isOwnedRecoveryPreview(ownedOrPreview)) {
    if (ownedOrPreview.plannerId !== expectedPlannerId) {
      return prev;
    }
    preview = ownedOrPreview.preview;
  } else {
    preview = ownedOrPreview;
  }

  if (!preview || !Array.isArray(preview.recoveredTasks) || preview.recoveredTasks.length === 0) {
    return prev;
  }

  const taskById = new Map(prev.tasks.map((t) => [t.id, t]));
  const moveMap = new Map<string, string>();
  for (const rec of preview.recoveredTasks) {
    if (
      !rec ||
      typeof rec.taskId !== 'string' ||
      !rec.taskId.trim() ||
      typeof rec.toDate !== 'string' ||
      !rec.toDate.trim()
    ) {
      return prev;
    }
    const target = taskById.get(rec.taskId);
    if (!target || target.plannerId !== expectedPlannerId) {
      return prev;
    }
    moveMap.set(rec.taskId, rec.toDate);
  }

  const histTimestamp = timestamp ?? new Date().toISOString();
  const usedIds = new Set(prev.taskHistory.map((h) => sanitizeId(h.id)));
  const fallbackCounter = { value: 0 };
  const newHist: TaskHistoryEntry[] = [];
  const recoveredLectureIds = new Set<string>();
  const nextTasks = prev.tasks.map((t) => {
    const toDate = moveMap.get(t.id);
    if (!toDate) return t;
    if (t.lectureId) {
      recoveredLectureIds.add(t.lectureId);
    }
    newHist.push({
      id: allocateUniqueHistoryId(createHistId, usedIds, fallbackCounter),
      userId: prev.profile.userId,
      plannerId: expectedPlannerId,
      taskId: t.id,
      taskTitle: t.title,
      action: 'recovered',
      fromStatus: t.status,
      toStatus: 'pending',
      reason: clampText(`Backlog recovery (${preview.mode}) -> ${toDate}`, MAX_REASON_TEXT_LEN),
      timestamp: histTimestamp,
    });
    return {
      ...t,
      date: toDate,
      status: 'pending' as TaskStatus,
      updatedAt: now,
    };
  });

  if (newHist.length === 0) {
    return prev;
  }

  const nextLectures =
    recoveredLectureIds.size > 0
      ? reconcileLecturesForIds(prev, nextTasks, recoveredLectureIds, now, 'task_sync')
      : prev.lectures;

  return {
    ...prev,
    tasks: nextTasks,
    lectures: nextLectures,
    taskHistory: [...newHist, ...prev.taskHistory].slice(0, MAX_LOCAL_TASK_HISTORY),
  };
}

export function generateChapterRevisionsInWorkspace(
  prev: StudyWorkspaceState,
  params: {
    chapterId: string;
    expectedPlannerId: string;
    baseDate: string;
  }
): { nextState: StudyWorkspaceState; result: number } {
  const { chapterId, expectedPlannerId, baseDate } = params;
  if (!validateChapterOwnership(prev, expectedPlannerId, chapterId).ok) {
    return { nextState: prev, result: 0 };
  }
  const ch = prev.chapters.find((c) => c.id === chapterId);
  if (!ch || ch.plannerId !== expectedPlannerId) {
    return { nextState: prev, result: 0 };
  }
  if (!validateSubjectOwnership(prev, expectedPlannerId, ch.subjectId).ok) {
    return { nextState: prev, result: 0 };
  }

  const generated = buildRevisionSchedule({
    userId: prev.profile.userId,
    plannerId: ch.plannerId,
    subjectId: ch.subjectId,
    chapterId: ch.id,
    topicTitle: ch.title,
    baseDate,
    intervals: prev.profile.revisionIntervals,
  });
  const existingIds = new Set(prev.revisionRecords.map((r) => r.id));
  const toAdd = generated.filter((g) => !existingIds.has(g.id));
  if (toAdd.length === 0) {
    return { nextState: prev, result: 0 };
  }
  return {
    nextState: {
      ...prev,
      revisionRecords: [...prev.revisionRecords, ...toAdd],
    },
    result: toAdd.length,
  };
}

/**
 * Pure DailyPlan reconciliation after cloud sync completes:
 * - Reconciles BOTH remote additions AND remote/merge-driven removals
 * - Preserves newer post-snapshot local additions & removals without resurrection
 * - Deduplicates taskIds and removedTaskIds
 * - Never performs side effects inside React state updaters (StrictMode-safe)
 */
export function reconcileAppliedDailyPlansInWorkspace(
  prev: StudyWorkspaceState,
  uid: string,
  mergedPlans: DailyPlan[],
  syncSnapshot?: StudyWorkspaceState
): StudyWorkspaceState {
  if (prev.profile.userId !== uid) return prev;
  const byId = new Map(mergedPlans.map((d) => [d.id, d]));
  const snapPlanById = syncSnapshot
    ? new Map(syncSnapshot.dailyPlans.map((d) => [d.id, d]))
    : null;
  const deletedTasksAfterSnap = new Set<string>();
  if (syncSnapshot) {
    const currTaskIds = new Set(prev.tasks.map((t) => t.id));
    for (const t of syncSnapshot.tasks) {
      if (!currTaskIds.has(t.id)) {
        deletedTasksAfterSnap.add(t.id);
      }
    }
  }

  let changed = false;
  const nextDailyPlans = prev.dailyPlans.map((dp) => {
    const merged = byId.get(dp.id);
    const dpIds = dedupeStringList(dp.taskIds, 100);
    const dpRemoved = dedupeStringList(dp.removedTaskIds);

    if (!merged) {
      if (!sameStringList(dp.taskIds, dpIds) || !sameStringList(dp.removedTaskIds ?? [], dpRemoved)) {
        changed = true;
        const cleaned: DailyPlan = { ...dp, taskIds: dpIds };
        if (dpRemoved.length > 0) cleaned.removedTaskIds = dpRemoved;
        else delete cleaned.removedTaskIds;
        return cleaned;
      }
      return dp;
    }

    const dpRemovedSet = new Set(dpRemoved);
    const mergedIds = dedupeStringList(merged.taskIds, 100);
    const mergedIdsSet = new Set(mergedIds);
    const mergedRemoved = dedupeStringList(merged.removedTaskIds);
    const snapPlan = snapPlanById?.get(dp.id);

    const postSnapRemoved = new Set<string>(deletedTasksAfterSnap);
    const postSnapReadded = new Set<string>();
    const mergePrunedIds = new Set<string>();

    if (snapPlan) {
      const snapIds = dedupeStringList(snapPlan.taskIds, 100);
      const snapIdsSet = new Set(snapIds);
      const snapRemovedSet = new Set(dedupeStringList(snapPlan.removedTaskIds));

      for (const tid of snapIds) {
        if (!dpIds.includes(tid)) {
          postSnapRemoved.add(tid);
        }
        if (!mergedIdsSet.has(tid)) {
          mergePrunedIds.add(tid);
        }
      }
      for (const tid of dpRemoved) {
        if (!snapRemovedSet.has(tid)) {
          postSnapRemoved.add(tid);
        }
      }
      for (const tid of dpIds) {
        if (!snapIdsSet.has(tid) && !dpRemovedSet.has(tid) && !deletedTasksAfterSnap.has(tid)) {
          postSnapReadded.add(tid);
        }
      }
    }

    const finalRemoved = dedupeStringList([
      ...mergedRemoved,
      ...dpRemoved,
      ...postSnapRemoved,
    ]).filter((tid) => !postSnapReadded.has(tid));
    const finalRemovedSet = new Set(finalRemoved);

    const seen = new Set<string>();
    const finalTaskIds: string[] = [];
    for (const tid of dpIds) {
      if (finalRemovedSet.has(tid) || postSnapRemoved.has(tid)) continue;
      if (snapPlan && mergePrunedIds.has(tid) && !postSnapReadded.has(tid)) continue;
      if (!snapPlan && !mergedIdsSet.has(tid)) continue;
      if (!seen.has(tid)) {
        seen.add(tid);
        finalTaskIds.push(tid);
      }
    }
    for (const tid of mergedIds) {
      if (finalRemovedSet.has(tid) || postSnapRemoved.has(tid) || seen.has(tid)) continue;
      seen.add(tid);
      finalTaskIds.push(tid);
    }

    const cappedTaskIds = finalTaskIds.slice(0, 100);
    const nextCreatedAt = merged.createdAt || dp.createdAt;
    const idsChanged = !sameStringList(dp.taskIds, cappedTaskIds);
    const removedChanged = !sameStringList(dp.removedTaskIds ?? [], finalRemoved);
    const createdChanged = nextCreatedAt !== dp.createdAt;

    if (!idsChanged && !removedChanged && !createdChanged) {
      return dp;
    }

    changed = true;
    const nextPlan: DailyPlan = {
      ...dp,
      taskIds: cappedTaskIds,
      createdAt: nextCreatedAt,
    };
    if (finalRemoved.length > 0) {
      nextPlan.removedTaskIds = finalRemoved;
    } else {
      delete nextPlan.removedTaskIds;
    }
    return nextPlan;
  });

  if (!changed) return prev;
  return {
    ...prev,
    dailyPlans: nextDailyPlans,
  };
}

export function isOnlyMergedDailyPlansDiff(
  prevAuthState: StudyWorkspaceState,
  currentState: StudyWorkspaceState,
  uid: string,
  mergedPlans: DailyPlan[],
  syncSnapshot?: StudyWorkspaceState
): boolean {
  if (
    prevAuthState.schemaVersion !== currentState.schemaVersion ||
    prevAuthState.profile !== currentState.profile ||
    prevAuthState.planners !== currentState.planners ||
    prevAuthState.examProfiles !== currentState.examProfiles ||
    prevAuthState.subjects !== currentState.subjects ||
    prevAuthState.chapters !== currentState.chapters ||
    prevAuthState.lectures !== currentState.lectures ||
    prevAuthState.tasks !== currentState.tasks ||
    prevAuthState.practiceRecords !== currentState.practiceRecords ||
    prevAuthState.tests !== currentState.tests ||
    prevAuthState.revisionRecords !== currentState.revisionRecords ||
    prevAuthState.taskHistory !== currentState.taskHistory ||
    prevAuthState.customExamNotices !== currentState.customExamNotices
  ) {
    return false;
  }

  const expected = reconcileAppliedDailyPlansInWorkspace(
    prevAuthState,
    uid,
    mergedPlans,
    syncSnapshot
  );
  if (expected.dailyPlans.length !== currentState.dailyPlans.length) {
    return false;
  }
  return expected.dailyPlans.every((exp, i) => {
    const cur = currentState.dailyPlans[i];
    return (
      exp.id === cur.id &&
      exp.capacityMinutes === cur.capacityMinutes &&
      exp.isLocked === cur.isLocked &&
      exp.createdAt === cur.createdAt &&
      exp.updatedAt === cur.updatedAt &&
      sameStringList(exp.taskIds, cur.taskIds) &&
      sameStringList(exp.removedTaskIds ?? [], cur.removedTaskIds ?? [])
    );
  });
}

// ============================================================================
// Async Auth Race Guards for Context Lifecycle Operations
// ============================================================================

export async function executeGuardedHydration(params: {
  uid: string;
  isCurrent: () => boolean;
  hydrateFn: (canProceed: () => boolean) => Promise<HydrateSessionResult>;
  loadCachedFn: (uid: string) => StudyWorkspaceState | null;
  formatErrorFn: (err: unknown) => string;
  onStart: () => void;
  onOfflineResult: (res: HydrateSessionResult) => void;
  onSyncedResult: (res: HydrateSessionResult) => void;
  onErrorResult: (cached: StudyWorkspaceState | null, message: string) => void;
}): Promise<{ applied: boolean; reason: 'synced' | 'offline_error' | 'error' | 'aborted' }> {
  const {
    uid,
    isCurrent,
    hydrateFn,
    loadCachedFn,
    formatErrorFn,
    onStart,
    onOfflineResult,
    onSyncedResult,
    onErrorResult,
  } = params;

  if (!isCurrent()) {
    return { applied: false, reason: 'aborted' };
  }
  onStart();

  try {
    const res = await hydrateFn(isCurrent);
    if (!isCurrent() || res.status === 'aborted') {
      return { applied: false, reason: 'aborted' };
    }
    if (res.status === 'offline_error') {
      onOfflineResult(res);
      return { applied: true, reason: 'offline_error' };
    }
    onSyncedResult(res);
    return { applied: true, reason: 'synced' };
  } catch (err) {
    if (!isCurrent()) {
      return { applied: false, reason: 'aborted' };
    }
    const cached = loadCachedFn(uid);
    if (!isCurrent()) {
      return { applied: false, reason: 'aborted' };
    }
    onErrorResult(cached, formatErrorFn(err));
    return { applied: true, reason: 'error' };
  }
}

export async function executeGuardedForceSync(params: {
  isCurrent: () => boolean;
  syncFn: () => Promise<SyncRuntimeResult>;
  formatErrorFn: (err: unknown) => string;
  onStart: () => void;
  onSynced: (res: SyncRuntimeResult) => void;
  onError: (message: string) => void;
}): Promise<{ applied: boolean; outcome: 'synced' | 'error' | 'aborted' }> {
  const { isCurrent, syncFn, formatErrorFn, onStart, onSynced, onError } = params;

  if (!isCurrent()) {
    return { applied: false, outcome: 'aborted' };
  }
  onStart();

  try {
    const res = await syncFn();
    if (!isCurrent() || res.skipped) {
      return { applied: false, outcome: 'aborted' };
    }
    onSynced(res);
    return { applied: true, outcome: 'synced' };
  } catch (err) {
    if (!isCurrent()) {
      return { applied: false, outcome: 'aborted' };
    }
    onError(formatErrorFn(err));
    return { applied: true, outcome: 'error' };
  }
}

export function resolvePostSyncUiStatus(params: {
  isCurrent: () => boolean;
  isSnapshotCurrent: () => boolean;
  hasPendingWork: () => boolean;
}): 'synced' | 'syncing' | null {
  const { isCurrent, isSnapshotCurrent, hasPendingWork } = params;
  if (!isCurrent()) {
    return null;
  }
  if (!isSnapshotCurrent() || hasPendingWork()) {
    return 'syncing';
  }
  return 'synced';
}

export interface AppliedDailyPlanMergeRecord {
  uid: string;
  mergedPlans: DailyPlan[];
  snapshot?: StudyWorkspaceState;
}

export function evaluateAuthenticatedStateSyncAction(params: {
  uid: string;
  prevAuthState: StudyWorkspaceState | null;
  nextState: StudyWorkspaceState;
  appliedMerge: AppliedDailyPlanMergeRecord | null;
  hasPendingWork: boolean;
}): {
  action: 'skip' | 'schedule_sync';
  nextPrevAuthState: StudyWorkspaceState | null;
  clearAppliedMerge: boolean;
  shouldReconcileAndMarkPending: boolean;
} {
  const { uid, prevAuthState, nextState, appliedMerge, hasPendingWork } = params;
  const stateChanged = Boolean(prevAuthState) && prevAuthState !== nextState;

  if (stateChanged && prevAuthState) {
    if (
      appliedMerge &&
      appliedMerge.uid === uid &&
      isOnlyMergedDailyPlansDiff(
        prevAuthState,
        nextState,
        uid,
        appliedMerge.mergedPlans,
        appliedMerge.snapshot
      )
    ) {
      return {
        action: hasPendingWork ? 'schedule_sync' : 'skip',
        nextPrevAuthState: nextState,
        clearAppliedMerge: true,
        shouldReconcileAndMarkPending: false,
      };
    }

    return {
      action: 'schedule_sync',
      nextPrevAuthState: nextState,
      clearAppliedMerge: true,
      shouldReconcileAndMarkPending: true,
    };
  }

  return {
    action: hasPendingWork ? 'schedule_sync' : 'skip',
    nextPrevAuthState: prevAuthState,
    clearAppliedMerge: false,
    shouldReconcileAndMarkPending: false,
  };
}

export async function executeGuardedSignOut(params: {
  prevUid: string | undefined;
  beginSignOut: () => { opId: number; signOutEpoch: number };
  isEpochCurrent: (signOutEpoch: number) => boolean;
  signOutFirebaseFn: () => Promise<void>;
  finalizeSignedOutSessionFn: (prevUid: string | undefined) => StudyWorkspaceState;
  onSuccess: (guestWorkspace: StudyWorkspaceState) => void;
  onError: (message: string) => void;
  endSignOut: (opId: number) => void;
  formatErrorFn: (err: unknown) => string;
}): Promise<{ ok: boolean; aborted?: boolean; transitionedExternally?: boolean; error?: string }> {
  const {
    prevUid,
    beginSignOut,
    isEpochCurrent,
    signOutFirebaseFn,
    finalizeSignedOutSessionFn,
    onSuccess,
    onError,
    endSignOut,
    formatErrorFn,
  } = params;

  const { opId, signOutEpoch } = beginSignOut();

  try {
    await signOutFirebaseFn();
    endSignOut(opId);
    if (!isEpochCurrent(signOutEpoch)) {
      return { ok: true, transitionedExternally: true };
    }
    const guestWorkspace = finalizeSignedOutSessionFn(prevUid);
    onSuccess(guestWorkspace);
    return { ok: true, transitionedExternally: false };
  } catch (err) {
    endSignOut(opId);
    if (!isEpochCurrent(signOutEpoch)) {
      return { ok: false, aborted: true };
    }
    const message = formatErrorFn(err);
    onError(message);
    return { ok: false, aborted: false, error: message };
  }
}

export async function executeGuardedAccountDeletion(params: {
  targetUid: string | null;
  beginDeletion: () => { opId: number; deleteEpoch: number };
  isEpochCurrent: (deleteEpoch: number) => boolean;
  deleteCloudFn: (uid: string) => Promise<void>;
  onCloudDeletedBeforeSignOut: () => void;
  restoreActiveUidOnSignOutFailure: (uid: string) => void;
  signOutFirebaseFn: () => Promise<void>;
  loadGuestFn: () => StudyWorkspaceState;
  resetGuestWorkspaceFn: () => StudyWorkspaceState;
  onSuccess: (guestWorkspace: StudyWorkspaceState) => void;
  onError: (message: string) => void;
  endDeletion: (opId: number) => void;
  formatErrorFn: (err: unknown) => string;
}): Promise<void> {
  const {
    targetUid,
    beginDeletion,
    isEpochCurrent,
    deleteCloudFn,
    onCloudDeletedBeforeSignOut,
    restoreActiveUidOnSignOutFailure,
    signOutFirebaseFn,
    loadGuestFn,
    resetGuestWorkspaceFn,
    onSuccess,
    onError,
    endDeletion,
    formatErrorFn,
  } = params;

  const { opId, deleteEpoch } = beginDeletion();

  try {
    if (targetUid) {
      await deleteCloudFn(targetUid);
      if (!isEpochCurrent(deleteEpoch)) {
        return;
      }
      onCloudDeletedBeforeSignOut();
      await signOutFirebaseFn();
      if (!isEpochCurrent(deleteEpoch)) {
        return;
      }
      const guestWorkspace = loadGuestFn();
      onSuccess(guestWorkspace);
    } else {
      if (!isEpochCurrent(deleteEpoch)) {
        return;
      }
      const freshGuest = resetGuestWorkspaceFn();
      onSuccess(freshGuest);
    }
  } catch (err) {
    if (isEpochCurrent(deleteEpoch)) {
      if (targetUid) {
        restoreActiveUidOnSignOutFailure(targetUid);
      }
      onError(formatErrorFn(err));
    }
    throw err;
  } finally {
    endDeletion(opId);
  }
}

export interface WorkspaceStateController {
  getSnapshot: () => StudyWorkspaceState;
  subscribe: (listener: () => void) => () => void;
  apply: <T>(
    transition: (current: StudyWorkspaceState) => {
      nextState: StudyWorkspaceState;
      result: T;
    }
  ) => T;
  update: (updater: (current: StudyWorkspaceState) => StudyWorkspaceState) => boolean;
  replace: (nextState: StudyWorkspaceState) => boolean;
}

export function createWorkspaceStateController(
  initialState: StudyWorkspaceState | (() => StudyWorkspaceState)
): WorkspaceStateController {
  let current =
    typeof initialState === 'function'
      ? (initialState as () => StudyWorkspaceState)()
      : initialState;
  const listeners = new Set<() => void>();

  const commit = (nextState: StudyWorkspaceState): boolean => {
    if (Object.is(nextState, current)) {
      return false;
    }
    current = nextState;
    for (const listener of Array.from(listeners)) {
      listener();
    }
    return true;
  };

  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    apply: (transition) => {
      const outcome = transition(current);
      commit(outcome.nextState);
      return outcome.result;
    },
    update: (updater) => {
      const nextState = updater(current);
      return commit(nextState);
    },
    replace: (nextState) => commit(nextState),
  };
}
