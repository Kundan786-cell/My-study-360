import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import type {
  Chapter,
  DailyPlan,
  ExamProfile,
  ExamUpdateItem,
  Lecture,
  Planner,
  PracticeRecord,
  RecoveryPreview,
  RevisionRecord,
  StudyTask,
  StudyWorkspaceState,
  Subject,
  TaskHistoryEntry,
  TaskStatus,
  TestRecord,
  UserProfile,
} from '../types/study';
import { createInitialSeedState, getTodayLocalStr } from '../data/seedData';
import {
  addPracticeRecordToWorkspace,
  sanitizeFiniteIntRange,
  sanitizeFiniteRange,
  sanitizeIntList,
  updatePracticeRecordInWorkspace,
  type PracticeRecordMutationResult,
} from '../engine/numericValidation';
import { MAX_LOCAL_TASK_HISTORY } from '../services/firebaseSyncCore';
import {
  auth,
  deleteCloudAccountData,
  formatAccountDeletionErrorMessage,
  formatSyncErrorMessage,
  getPendingDeletesForUid,
  hasPendingBackupImport,
  hasPendingCloudSync,
  hydrateUserSessionFromCloud,
  importBackupClientSession,
  isDeletingAccount,
  loadGuestWorkspace,
  loadUserWorkspaceCache,
  markPendingCloudSync,
  persistGuestWorkspace,
  persistUserWorkspaceCache,
  queueIntentionalPlannerHistoryDeletion,
  queueIntentionalTaskHistoryDeletions,
  reconcilePendingDeletionsFromState,
  resolveAuthStateChangeClientSession,
  signInWithGooglePopup,
  signOutClientSession,
  signOutFirebase,
  syncWorkspaceToCloud,
  testFirestoreConnection,
} from '../services/firebaseClient';
import {
  isForceSyncSessionReady,
  resolveForceSyncOutcome,
  type ForceCloudSyncResult,
} from '../services/settingsSyncFeedback';
import {
  addChapterToWorkspace,
  addExamProfileToWorkspace,
  addLectureToWorkspace,
  addRevisionRecordToWorkspace,
  addSubjectToWorkspace,
  addTaskToWorkspace,
  addTestRecordToWorkspace,
  applyBacklogRecoveryToWorkspace,
  applyDeleteChapterToWorkspace,
  applyDeleteLectureToWorkspace,
  applyDeleteSubjectToWorkspace,
  applyDeleteTaskToWorkspace,
  applyGeneratedScheduleToWorkspace,
  bulkImportLecturesToWorkspace,
  createWorkspaceStateController,
  evaluateAuthenticatedStateSyncAction,
  executeGuardedAccountDeletion,
  executeGuardedForceSync,
  executeGuardedHydration,
  executeGuardedSignOut,
  generateChapterRevisionsInWorkspace,
  importSyllabusTemplateToWorkspace,
  reconcileAppliedDailyPlansInWorkspace,
  resolvePostSyncUiStatus,
  transitionTaskStatusInWorkspace,
  updateChapterInWorkspace,
  updateExamProfileInWorkspace,
  updateLectureInWorkspace,
  updateSubjectInWorkspace,
  updateTaskInWorkspace,
  updateTestRecordInWorkspace,
  type AppliedDailyPlanMergeRecord,
  type OwnedRecoveryPreview,
  type WorkspaceStateController,
} from '../services/workspaceSession';

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export interface StudyContextValue {
  state: StudyWorkspaceState;
  todayStr: string;
  activePlanner: Planner;
  firebaseUser: User | null;
  authReady: boolean;
  syncStatus: 'local' | 'syncing' | 'synced' | 'error';
  syncError: string | null;
  signInWithGoogle: () => Promise<void>;
  signOutUser: () => Promise<void>;
  forceCloudSync: () => Promise<ForceCloudSyncResult>;

  // Profile & Settings
  updateProfile: (patch: Partial<UserProfile>) => void;
  toggleTheme: () => void;
  importBackupJson: (jsonText: string) => { ok: boolean; error?: string };
  resetProgressKeepStructure: () => void;
  resetAllToDemo: () => void;
  deleteAccountAndData: () => Promise<void>;

  // Planners
  switchPlanner: (plannerId: string) => void;
  createPlanner: (input: Pick<Planner, 'name' | 'description' | 'dailyCapacityMinutes' | 'schedulingMode'>) => string;
  updatePlanner: (plannerId: string, patch: Partial<Planner>) => void;
  setPrimaryPlanner: (plannerId: string) => void;
  deletePlanner: (plannerId: string) => void;

  // Exam Profiles
  addExamProfile: (input: Omit<ExamProfile, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => void;
  updateExamProfile: (examId: string, patch: Partial<ExamProfile>) => void;
  deleteExamProfile: (examId: string) => void;

  // Subjects
  addSubject: (input: Omit<Subject, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => string;
  updateSubject: (subjectId: string, patch: Partial<Subject>) => void;
  deleteSubject: (subjectId: string) => void;

  // Chapters
  addChapter: (input: Omit<Chapter, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => string;
  updateChapter: (chapterId: string, patch: Partial<Chapter>) => void;
  deleteChapter: (chapterId: string) => void;
  importSyllabusTemplate: (templateId: string, plannerId: string) => { subjectsAdded: number; chaptersAdded: number };

  // Lectures
  addLecture: (input: Omit<Lecture, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => string;
  bulkImportLectures: (items: Array<Omit<Lecture, 'id' | 'userId' | 'createdAt' | 'updatedAt'>>) => number;
  updateLecture: (lectureId: string, patch: Partial<Lecture>) => void;
  deleteLecture: (lectureId: string) => void;

  // Tasks & Scheduling
  addTask: (input: Omit<StudyTask, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => string;
  updateTask: (taskId: string, patch: Partial<StudyTask>) => void;
  transitionTaskStatus: (taskId: string, toStatus: TaskStatus, reason?: string) => void;
  rescheduleTask: (taskId: string, newDate: string, reason?: string) => void;
  deleteTask: (taskId: string) => void;
  applyGeneratedSchedule: (plannerId: string, newTasks: StudyTask[]) => void;
  applyBacklogRecovery: (preview: OwnedRecoveryPreview | RecoveryPreview, expectedPlannerId?: string) => boolean;

  // Practice
  addPracticeRecord: (
    input: Omit<PracticeRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>
  ) => PracticeRecordMutationResult;
  updatePracticeRecord: (
    recordId: string,
    patch: Partial<PracticeRecord>
  ) => PracticeRecordMutationResult;
  deletePracticeRecord: (recordId: string) => void;

  // Tests (with immutable audit log on edits)
  addTestRecord: (input: Omit<TestRecord, 'id' | 'userId' | 'auditHistory' | 'createdAt' | 'updatedAt'>) => void;
  updateTestRecord: (testId: string, patch: Partial<TestRecord>, editSummary?: string) => void;
  deleteTestRecord: (testId: string) => void;

  // Revisions
  addRevisionRecord: (input: Omit<RevisionRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => void;
  completeRevisionRecord: (revId: string) => void;
  generateChapterRevisions: (chapterId: string, baseDate?: string, expectedPlannerId?: string) => number;
  deleteRevisionRecord: (revId: string) => void;

  // Custom exam notices
  addCustomExamNotice: (notice: Omit<ExamUpdateItem, 'id' | 'isOfficial'>) => void;
  deleteCustomExamNotice: (noticeId: string) => void;
}

const StudyContext = createContext<StudyContextValue | null>(null);

export const StudyProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const controllerRef = useRef<WorkspaceStateController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createWorkspaceStateController(() => loadGuestWorkspace());
  }
  const controller = controllerRef.current;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<'local' | 'syncing' | 'synced' | 'error'>('local');
  const [syncError, setSyncError] = useState<string | null>(null);
  const todayStr = getTodayLocalStr();
  const syncTimerRef = useRef<number | null>(null);
  const cloudReadyUidRef = useRef<string | null>(null);
  const prevAuthenticatedStateRef = useRef<StudyWorkspaceState | null>(null);
  const needsInitialCloudLoadRef = useRef<boolean>(false);
  const deletingStateRef = useRef<{ opId: number; epoch: number } | null>(null);
  const deleteOpIdRef = useRef<number>(0);
  const signingOutStateRef = useRef<{ opId: number; epoch: number } | null>(null);
  const signOutOpIdRef = useRef<number>(0);
  const activeUidRef = useRef<string | null>(null);
  const authEpochRef = useRef<number>(0);
  const appliedMergeRef = useRef<AppliedDailyPlanMergeRecord | null>(null);

  const isDeletingForCurrentEpoch = useCallback(() => {
    return (
      deletingStateRef.current !== null &&
      deletingStateRef.current.epoch === authEpochRef.current
    );
  }, []);

  const isSigningOutForCurrentEpoch = useCallback(() => {
    return (
      signingOutStateRef.current !== null &&
      signingOutStateRef.current.epoch === authEpochRef.current
    );
  }, []);

  const hasPendingWorkForUid = useCallback((uid: string) => {
    return (
      hasPendingCloudSync(uid) ||
      hasPendingBackupImport(uid) ||
      getPendingDeletesForUid(uid).length > 0
    );
  }, []);

  const isSessionCurrent = useCallback(
    (uid: string, expectedEpoch: number) => {
      return (
        !isDeletingForCurrentEpoch() &&
        !isSigningOutForCurrentEpoch() &&
        !isDeletingAccount(uid) &&
        activeUidRef.current === uid &&
        authEpochRef.current === expectedEpoch
      );
    },
    [isDeletingForCurrentEpoch, isSigningOutForCurrentEpoch]
  );

  const applyMergedDailyPlans = useCallback(
    (
      uid: string,
      mergedPlans: DailyPlan[],
      expectedEpoch: number,
      syncSnapshot?: StudyWorkspaceState
    ) => {
      if (!isSessionCurrent(uid, expectedEpoch) || cloudReadyUidRef.current !== uid) {
        return;
      }
      appliedMergeRef.current = { uid, mergedPlans, snapshot: syncSnapshot };
      controller.update((prev) =>
        reconcileAppliedDailyPlansInWorkspace(prev, uid, mergedPlans, syncSnapshot)
      );
    },
    [controller, isSessionCurrent]
  );

  const handleSyncedResult = useCallback(
    (
      uid: string,
      expectedEpoch: number,
      snapshot: StudyWorkspaceState,
      res: Awaited<ReturnType<typeof syncWorkspaceToCloud>>
    ): 'synced' | 'syncing' | null => {
      const isCurrent = () => isSessionCurrent(uid, expectedEpoch);
      const isSnapshotCurrent = () => controller.getSnapshot() === snapshot;
      if (res.dailyPlansMerged && res.effectiveState) {
        applyMergedDailyPlans(
          uid,
          res.effectiveState.dailyPlans,
          expectedEpoch,
          snapshot
        );
      }
      const nextStatus = resolvePostSyncUiStatus({
        isCurrent,
        isSnapshotCurrent,
        hasPendingWork: () => hasPendingWorkForUid(uid),
      });
      if (!nextStatus) return null;
      setSyncStatus(nextStatus);
      setSyncError(null);
      return nextStatus;
    },
    [applyMergedDailyPlans, controller, hasPendingWorkForUid, isSessionCurrent]
  );

  // Sync theme class on <html>
  useEffect(() => {
    const isDark = state.profile.theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
  }, [state.profile.theme]);

  // Persist locally strictly scoped to either guest or the active authenticated UID
  useEffect(() => {
    if (isDeletingForCurrentEpoch()) return;
    if (firebaseUser) {
      persistUserWorkspaceCache(firebaseUser.uid, state);
    } else {
      persistGuestWorkspace(state);
    }
  }, [state, firebaseUser, isDeletingForCurrentEpoch]);

  const hydrateUserFromCloud = useCallback(
    async (user: User, expectedEpoch = authEpochRef.current) => {
      await executeGuardedHydration({
        uid: user.uid,
        isCurrent: () => isSessionCurrent(user.uid, expectedEpoch),
        hydrateFn: (canProceed) =>
          hydrateUserSessionFromCloud(user, controller.getSnapshot(), canProceed),
        loadCachedFn: loadUserWorkspaceCache,
        formatErrorFn: formatSyncErrorMessage,
        onStart: () => {
          setSyncStatus('syncing');
          setSyncError(null);
        },
        onOfflineResult: (res) => {
          if (res.workspace) {
            prevAuthenticatedStateRef.current = res.workspace;
            cloudReadyUidRef.current = res.cloudReadyUid;
            needsInitialCloudLoadRef.current = false;
            controller.replace(res.workspace);
          } else {
            cloudReadyUidRef.current = null;
            needsInitialCloudLoadRef.current = res.needsInitialCloudLoad;
          }
          setSyncStatus('error');
          setSyncError(
            res.errorMessage ||
              'Offline: changes saved locally and will sync automatically when reconnected.'
          );
        },
        onSyncedResult: (res) => {
          if (res.workspace) {
            prevAuthenticatedStateRef.current = res.workspace;
            cloudReadyUidRef.current = res.cloudReadyUid;
            needsInitialCloudLoadRef.current = false;
            controller.replace(res.workspace);
          }
          setSyncStatus('synced');
          setSyncError(null);
        },
        onErrorResult: (cached, message) => {
          if (cached) {
            cloudReadyUidRef.current = user.uid;
            prevAuthenticatedStateRef.current = cached;
            needsInitialCloudLoadRef.current = false;
            controller.replace(cached);
          } else {
            cloudReadyUidRef.current = null;
            needsInitialCloudLoadRef.current = true;
          }
          setSyncStatus('error');
          setSyncError(message);
        },
      });
    },
    [controller, isSessionCurrent]
  );

  // Test Firestore connection on boot and monitor Firebase Auth
  useEffect(() => {
    void testFirestoreConnection();

    const unsub = onAuthStateChanged(auth, (user) => {
      const prevUid = activeUidRef.current;
      const nextUid = user?.uid ?? null;
      if (prevUid !== nextUid) {
        authEpochRef.current += 1;
      }
      activeUidRef.current = nextUid;
      const currentEpoch = authEpochRef.current;

      if (prevUid && prevUid !== nextUid) {
        if (syncTimerRef.current) {
          window.clearTimeout(syncTimerRef.current);
          syncTimerRef.current = null;
        }
        cloudReadyUidRef.current = null;
        prevAuthenticatedStateRef.current = null;
        needsInitialCloudLoadRef.current = false;
        appliedMergeRef.current = null;
      }

      const authTransition = resolveAuthStateChangeClientSession({
        prevUid,
        nextUid,
        currentStateUserId: controller.getSnapshot().profile.userId,
        isDeletingAccount: isDeletingForCurrentEpoch(),
      });
      if (authTransition.shouldResetToGuest && authTransition.workspace) {
        controller.replace(authTransition.workspace);
      }

      setFirebaseUser(user);
      setAuthReady(true);

      if (user) {
        void hydrateUserFromCloud(user, currentEpoch);
      } else {
        if (syncTimerRef.current) {
          window.clearTimeout(syncTimerRef.current);
          syncTimerRef.current = null;
        }
        cloudReadyUidRef.current = null;
        prevAuthenticatedStateRef.current = null;
        needsInitialCloudLoadRef.current = false;
        appliedMergeRef.current = null;
        setSyncStatus('local');
        setSyncError(null);
      }
    });

    return () => unsub();
  }, [controller, hydrateUserFromCloud, isDeletingForCurrentEpoch]);

  // Track deletions and debounced cloud sync when signed in and hydrated
  useEffect(() => {
    if (!firebaseUser) return;
    const uid = firebaseUser.uid;
    const expectedEpoch = authEpochRef.current;
    if (!isSessionCurrent(uid, expectedEpoch)) return;
    if (cloudReadyUidRef.current !== uid) return;

    const prevStateBeforeChange = prevAuthenticatedStateRef.current;
    const syncDecision = evaluateAuthenticatedStateSyncAction({
      uid,
      prevAuthState: prevStateBeforeChange,
      nextState: state,
      appliedMerge: appliedMergeRef.current,
      hasPendingWork: hasPendingWorkForUid(uid),
    });
    if (syncDecision.clearAppliedMerge) {
      appliedMergeRef.current = null;
    }
    if (syncDecision.shouldReconcileAndMarkPending && prevStateBeforeChange) {
      reconcilePendingDeletionsFromState(uid, prevStateBeforeChange, state);
      markPendingCloudSync(uid);
    }
    prevAuthenticatedStateRef.current = syncDecision.nextPrevAuthState;
    if (syncDecision.action === 'skip') {
      return;
    }

    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    const snapshot = state;
    syncTimerRef.current = window.setTimeout(() => {
      void executeGuardedForceSync({
        isCurrent: () => isSessionCurrent(uid, expectedEpoch),
        syncFn: () =>
          syncWorkspaceToCloud(
            uid,
            snapshot,
            () => controller.getSnapshot() === snapshot,
            () => isSessionCurrent(uid, expectedEpoch)
          ),
        formatErrorFn: formatSyncErrorMessage,
        onStart: () => setSyncStatus('syncing'),
        onSynced: (res) => handleSyncedResult(uid, expectedEpoch, snapshot, res),
        onError: (message) => {
          setSyncStatus('error');
          setSyncError(message);
        },
      });
    }, 1200);
    return () => {
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
    };
  }, [state, firebaseUser, controller, handleSyncedResult, hasPendingWorkForUid, isSessionCurrent]);

  // Automatic retry on reconnection & immediate status notice on offline
  useEffect(() => {
    const handleOffline = () => {
      if (!firebaseUser) return;
      setSyncStatus('error');
      setSyncError('Offline: changes saved locally and will sync automatically when reconnected.');
    };

    const handleOnline = () => {
      if (!firebaseUser) return;
      const uid = firebaseUser.uid;
      const expectedEpoch = authEpochRef.current;
      if (!isSessionCurrent(uid, expectedEpoch)) return;
      if (needsInitialCloudLoadRef.current || cloudReadyUidRef.current !== uid) {
        void hydrateUserFromCloud(firebaseUser, expectedEpoch);
        return;
      }
      const snapshot = controller.getSnapshot();
      void executeGuardedForceSync({
        isCurrent: () => isSessionCurrent(uid, expectedEpoch),
        syncFn: () =>
          syncWorkspaceToCloud(
            uid,
            snapshot,
            () => controller.getSnapshot() === snapshot,
            () => isSessionCurrent(uid, expectedEpoch)
          ),
        formatErrorFn: formatSyncErrorMessage,
        onStart: () => setSyncStatus('syncing'),
        onSynced: (res) => handleSyncedResult(uid, expectedEpoch, snapshot, res),
        onError: (message) => {
          setSyncStatus('error');
          setSyncError(message);
        },
      });
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [firebaseUser, controller, hydrateUserFromCloud, handleSyncedResult, isSessionCurrent]);

  const activePlanner = useMemo(() => {
    return (
      state.planners.find((p) => p.id === state.profile.activePlannerId) ||
      state.planners.find((p) => p.isPrimary) ||
      state.planners[0]
    );
  }, [state.planners, state.profile.activePlannerId]);

  const signInWithGoogle = useCallback(async () => {
    await signInWithGooglePopup();
  }, []);

  const signOutUser = useCallback(async () => {
    const prevUid = firebaseUser?.uid;
    await executeGuardedSignOut({
      prevUid,
      beginSignOut: () => {
        if (syncTimerRef.current) {
          window.clearTimeout(syncTimerRef.current);
          syncTimerRef.current = null;
        }
        appliedMergeRef.current = null;
        authEpochRef.current += 1;
        const signOutEpoch = authEpochRef.current;
        signOutOpIdRef.current += 1;
        const opId = signOutOpIdRef.current;
        signingOutStateRef.current = { opId, epoch: signOutEpoch };
        return { opId, signOutEpoch };
      },
      isEpochCurrent: (signOutEpoch) => authEpochRef.current === signOutEpoch,
      signOutFirebaseFn: signOutFirebase,
      finalizeSignedOutSessionFn: (uid) => {
        activeUidRef.current = null;
        cloudReadyUidRef.current = null;
        prevAuthenticatedStateRef.current = null;
        needsInitialCloudLoadRef.current = false;
        appliedMergeRef.current = null;
        return signOutClientSession(uid);
      },
      onSuccess: (guestWorkspace) => {
        controller.replace(guestWorkspace);
        setSyncStatus('local');
        setSyncError(null);
      },
      onError: (message) => {
        setSyncStatus('error');
        setSyncError(message);
      },
      endSignOut: (opId) => {
        if (signingOutStateRef.current?.opId === opId) {
          signingOutStateRef.current = null;
        }
      },
      formatErrorFn: formatSyncErrorMessage,
    });
  }, [controller, firebaseUser]);

  const forceCloudSync = useCallback(async (): Promise<ForceCloudSyncResult> => {
    if (!firebaseUser) return { status: 'aborted', reason: 'session_inactive' };
    const uid = firebaseUser.uid;
    const expectedEpoch = authEpochRef.current;
    if (!isSessionCurrent(uid, expectedEpoch)) {
      return { status: 'aborted', reason: 'session_inactive' };
    }
    if (
      !isForceSyncSessionReady({
        uid,
        isSessionCurrent: true,
        needsInitialCloudLoad: needsInitialCloudLoadRef.current,
        cloudReadyUid: cloudReadyUidRef.current,
      })
    ) {
      return { status: 'aborted', reason: 'not_ready' };
    }
    const isManualSyncReady = () =>
      isForceSyncSessionReady({
        uid,
        isSessionCurrent: isSessionCurrent(uid, expectedEpoch),
        needsInitialCloudLoad: needsInitialCloudLoadRef.current,
        cloudReadyUid: cloudReadyUidRef.current,
      });
    const snapshot = controller.getSnapshot();
    let postSyncStatus: 'synced' | 'syncing' | null = null;
    let errorMessage: string | null = null;
    const result = await executeGuardedForceSync({
      isCurrent: isManualSyncReady,
      syncFn: () =>
        syncWorkspaceToCloud(
          uid,
          snapshot,
          () => controller.getSnapshot() === snapshot,
          isManualSyncReady
        ),
      formatErrorFn: formatSyncErrorMessage,
      onStart: () => setSyncStatus('syncing'),
      onSynced: (res) => {
        postSyncStatus = handleSyncedResult(uid, expectedEpoch, snapshot, res);
      },
      onError: (message) => {
        errorMessage = message;
        setSyncStatus('error');
        setSyncError(message);
      },
    });
    const abortedReason =
      isSessionCurrent(uid, expectedEpoch) &&
      (needsInitialCloudLoadRef.current || cloudReadyUidRef.current !== uid)
        ? 'not_ready'
        : 'session_inactive';
    return resolveForceSyncOutcome({
      outcome: result.outcome,
      postSyncStatus,
      errorMessage,
      abortedReason,
    });
  }, [controller, firebaseUser, handleSyncedResult, isSessionCurrent]);

  const updateProfile = useCallback((patch: Partial<UserProfile>) => {
    controller.update((prev) => {
      const cur = prev.profile;
      const nextDaily =
        'dailyAvailableMinutes' in patch
          ? sanitizeFiniteIntRange(patch.dailyAvailableMinutes, 30, 1440, cur.dailyAvailableMinutes)
          : cur.dailyAvailableMinutes;
      const nextPreferredDays =
        'preferredStudyDays' in patch && Array.isArray(patch.preferredStudyDays)
          ? sanitizeIntList(patch.preferredStudyDays, 0, 6, 7)
          : cur.preferredStudyDays;
      const nextBreakDays =
        'defaultBreakDays' in patch && Array.isArray(patch.defaultBreakDays)
          ? sanitizeIntList(patch.defaultBreakDays, 0, 6, 7)
          : cur.defaultBreakDays;
      const nextWeights =
        patch.chapterWeights !== undefined
          ? {
              lectures: sanitizeFiniteRange(patch.chapterWeights.lectures, 0, 100, cur.chapterWeights.lectures),
              notes: sanitizeFiniteRange(patch.chapterWeights.notes, 0, 100, cur.chapterWeights.notes),
              practice: sanitizeFiniteRange(patch.chapterWeights.practice, 0, 100, cur.chapterWeights.practice),
              pyq: sanitizeFiniteRange(patch.chapterWeights.pyq, 0, 100, cur.chapterWeights.pyq),
              revision: sanitizeFiniteRange(patch.chapterWeights.revision, 0, 100, cur.chapterWeights.revision),
            }
          : cur.chapterWeights;
      const parsedIntervals =
        'revisionIntervals' in patch && Array.isArray(patch.revisionIntervals)
          ? sanitizeIntList(patch.revisionIntervals, 1, 365, 10)
          : null;
      const nextRevisionIntervals =
        parsedIntervals && parsedIntervals.length > 0 ? parsedIntervals : cur.revisionIntervals;

      return {
        ...prev,
        profile: {
          ...cur,
          ...patch,
          dailyAvailableMinutes: nextDaily,
          preferredStudyDays: nextPreferredDays,
          defaultBreakDays: nextBreakDays,
          chapterWeights: nextWeights,
          revisionIntervals: nextRevisionIntervals,
          updatedAt: getTodayLocalStr(),
        },
      };
    });
  }, [controller]);

  const toggleTheme = useCallback(() => {
    controller.update((prev) => ({
      ...prev,
      profile: {
        ...prev.profile,
        theme: prev.profile.theme === 'dark' ? 'light' : 'dark',
        updatedAt: getTodayLocalStr(),
      },
    }));
  }, [controller]);

  const importBackupJson = useCallback(
    (jsonText: string): { ok: boolean; error?: string } => {
      const res = importBackupClientSession(
        jsonText,
        firebaseUser?.uid ?? null,
        controller.getSnapshot()
      );
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      controller.replace(res.workspace);
      return { ok: true };
    },
    [controller, firebaseUser]
  );

  const resetProgressKeepStructure = useCallback(() => {
    const now = getTodayLocalStr();
    const currentHistoryIds = controller.getSnapshot().taskHistory.map((h) => h.id);
    if (firebaseUser?.uid) {
      queueIntentionalTaskHistoryDeletions(firebaseUser.uid, currentHistoryIds);
    }
    controller.update((prev) => ({
      ...prev,
      chapters: prev.chapters.map((c) => ({
        ...c,
        status: 'not_started',
        progress: { lectures: 0, notes: 0, practice: 0, pyq: 0, revision: 0 },
        subtopics: c.subtopics.map((st) => ({ ...st, completed: false })),
        updatedAt: now,
      })),
      lectures: prev.lectures.map((l) => ({
        ...l,
        status: 'not_started',
        watchedMinutes: 0,
        resumePositionMinutes: 0,
        updatedAt: now,
      })),
      tasks: prev.tasks.map((t) => ({
        ...t,
        status: 'pending',
        actualMinutes: 0,
        skipReason: undefined,
        updatedAt: now,
      })),
      practiceRecords: prev.practiceRecords.map((p) => ({
        ...p,
        attemptedQuestions: 0,
        correctAnswers: 0,
        incorrectAnswers: 0,
        skippedQuestions: sanitizeFiniteIntRange(p.totalQuestions, 1, 1000, 10),
        status: 'pending',
        completionDate: undefined,
        updatedAt: now,
      })),
      revisionRecords: prev.revisionRecords.map((r) => ({
        ...r,
        status: 'pending',
        completedDate: undefined,
        updatedAt: now,
      })),
      taskHistory: [],
    }));
  }, [controller, firebaseUser]);

  const resetAllToDemo = useCallback(() => {
    const currentHistoryIds = controller.getSnapshot().taskHistory.map((h) => h.id);
    if (firebaseUser?.uid) {
      queueIntentionalTaskHistoryDeletions(firebaseUser.uid, currentHistoryIds);
    }
    const fresh = createInitialSeedState(firebaseUser?.uid || 'local_guest');
    controller.replace(fresh);
  }, [controller, firebaseUser]);

  const deleteAccountAndData = useCallback(async () => {
    const targetUid = firebaseUser?.uid ?? null;
    await executeGuardedAccountDeletion({
      targetUid,
      beginDeletion: () => {
        if (syncTimerRef.current) {
          window.clearTimeout(syncTimerRef.current);
          syncTimerRef.current = null;
        }
        appliedMergeRef.current = null;
        authEpochRef.current += 1;
        const deleteEpoch = authEpochRef.current;
        deleteOpIdRef.current += 1;
        const opId = deleteOpIdRef.current;
        deletingStateRef.current = { opId, epoch: deleteEpoch };
        return { opId, deleteEpoch };
      },
      isEpochCurrent: (deleteEpoch) => authEpochRef.current === deleteEpoch,
      deleteCloudFn: deleteCloudAccountData,
      onCloudDeletedBeforeSignOut: () => {
        cloudReadyUidRef.current = null;
        prevAuthenticatedStateRef.current = null;
        needsInitialCloudLoadRef.current = false;
        activeUidRef.current = null;
      },
      restoreActiveUidOnSignOutFailure: (uid) => {
        activeUidRef.current = uid;
      },
      signOutFirebaseFn: signOutFirebase,
      loadGuestFn: loadGuestWorkspace,
      resetGuestWorkspaceFn: () => {
        const freshGuest = createInitialSeedState('local_guest');
        persistGuestWorkspace(freshGuest);
        return freshGuest;
      },
      onSuccess: (guestWorkspace) => {
        controller.replace(guestWorkspace);
        setSyncStatus('local');
        setSyncError(null);
      },
      onError: (message) => {
        setSyncStatus('error');
        setSyncError(message);
      },
      endDeletion: (opId) => {
        if (deletingStateRef.current?.opId === opId) {
          deletingStateRef.current = null;
        }
      },
      formatErrorFn: formatAccountDeletionErrorMessage,
    });
  }, [controller, firebaseUser]);

  const switchPlanner = useCallback((plannerId: string) => {
    controller.update((prev) => ({
      ...prev,
      profile: { ...prev.profile, activePlannerId: plannerId, updatedAt: getTodayLocalStr() },
    }));
  }, [controller]);

  const createPlanner = useCallback(
    (input: Pick<Planner, 'name' | 'description' | 'dailyCapacityMinutes' | 'schedulingMode'>) => {
      const id = makeId('plan');
      const now = getTodayLocalStr();
      const safeCap = sanitizeFiniteIntRange(input.dailyCapacityMinutes, 30, 1440, 300);
      controller.update((prev) => ({
        ...prev,
        planners: [
          ...prev.planners,
          {
            id,
            userId: prev.profile.userId,
            name: input.name,
            description: input.description,
            status: 'active',
            isPrimary: prev.planners.length === 0,
            schedulingMode: input.schedulingMode,
            dailyCapacityMinutes: safeCap,
            studyDays: [...prev.profile.preferredStudyDays],
            holidays: [],
            createdAt: now,
            updatedAt: now,
          },
        ],
        profile: { ...prev.profile, activePlannerId: id, updatedAt: now },
      }));
      return id;
    },
    [controller]
  );

  const updatePlanner = useCallback((plannerId: string, patch: Partial<Planner>) => {
    const now = getTodayLocalStr();
    controller.update((prev) => ({
      ...prev,
      planners: prev.planners.map((p) => {
        if (p.id !== plannerId) return p;
        const nextCap =
          'dailyCapacityMinutes' in patch
            ? sanitizeFiniteIntRange(patch.dailyCapacityMinutes, 30, 1440, p.dailyCapacityMinutes)
            : p.dailyCapacityMinutes;
        const nextStudyDays =
          'studyDays' in patch && Array.isArray(patch.studyDays)
            ? sanitizeIntList(patch.studyDays, 0, 6, 7)
            : p.studyDays;
        return {
          ...p,
          ...patch,
          id: p.id,
          userId: p.userId,
          createdAt: p.createdAt,
          dailyCapacityMinutes: nextCap,
          studyDays: nextStudyDays,
          updatedAt: now,
        };
      }),
    }));
  }, [controller]);

  const setPrimaryPlanner = useCallback((plannerId: string) => {
    const now = getTodayLocalStr();
    controller.update((prev) => ({
      ...prev,
      planners: prev.planners.map((p) => ({ ...p, isPrimary: p.id === plannerId, updatedAt: now })),
      profile: { ...prev.profile, activePlannerId: plannerId, updatedAt: now },
    }));
  }, [controller]);

  const deletePlanner = useCallback(
    (plannerId: string) => {
      const current = controller.getSnapshot();
      if (current.planners.length <= 1) return;
      if (firebaseUser?.uid) {
        const removedHistoryIds = current.taskHistory
          .filter((h) => h.plannerId === plannerId)
          .map((h) => h.id);
        queueIntentionalPlannerHistoryDeletion(firebaseUser.uid, plannerId, removedHistoryIds);
      }
      controller.update((prev) => {
        if (prev.planners.length <= 1) return prev;
        const remaining = prev.planners.filter((p) => p.id !== plannerId);
        const nextActive =
          prev.profile.activePlannerId === plannerId ? remaining[0].id : prev.profile.activePlannerId;
        return {
          ...prev,
          planners: remaining,
          examProfiles: prev.examProfiles.filter((e) => e.plannerId !== plannerId),
          subjects: prev.subjects.filter((s) => s.plannerId !== plannerId),
          chapters: prev.chapters.filter((c) => c.plannerId !== plannerId),
          lectures: prev.lectures.filter((l) => l.plannerId !== plannerId),
          tasks: prev.tasks.filter((t) => t.plannerId !== plannerId),
          dailyPlans: prev.dailyPlans.filter((d) => d.plannerId !== plannerId),
          practiceRecords: prev.practiceRecords.filter((r) => r.plannerId !== plannerId),
          tests: prev.tests.filter((t) => t.plannerId !== plannerId),
          revisionRecords: prev.revisionRecords.filter((r) => r.plannerId !== plannerId),
          taskHistory: prev.taskHistory.filter((h) => h.plannerId !== plannerId),
          profile: { ...prev.profile, activePlannerId: nextActive, updatedAt: getTodayLocalStr() },
        };
      });
    },
    [controller, firebaseUser]
  );

  const addExamProfile = useCallback(
    (input: Omit<ExamProfile, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => {
      const now = getTodayLocalStr();
      const id = makeId('exam');
      controller.update((prev) => addExamProfileToWorkspace(prev, input, { id, now }));
    },
    [controller]
  );

  const updateExamProfile = useCallback(
    (examId: string, patch: Partial<ExamProfile>) => {
      const now = getTodayLocalStr();
      controller.update((prev) => updateExamProfileInWorkspace(prev, examId, patch, now));
    },
    [controller]
  );

  const deleteExamProfile = useCallback((examId: string) => {
    const now = getTodayLocalStr();
    controller.update((prev) => ({
      ...prev,
      examProfiles: prev.examProfiles.filter((e) => e.id !== examId),
      subjects: prev.subjects.map((s) =>
        s.examProfileIds.includes(examId)
          ? { ...s, examProfileIds: s.examProfileIds.filter((id) => id !== examId), updatedAt: now }
          : s
      ),
    }));
  }, [controller]);

  const addSubject = useCallback(
    (input: Omit<Subject, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => {
      const now = getTodayLocalStr();
      const id = makeId('sub');
      return controller.apply((prev) => {
        const res = addSubjectToWorkspace(prev, input, { id, now });
        return { nextState: res.nextState, result: res.ok ? id : '' };
      });
    },
    [controller]
  );

  const updateSubject = useCallback(
    (subjectId: string, patch: Partial<Subject>) => {
      const now = getTodayLocalStr();
      controller.update((prev) => updateSubjectInWorkspace(prev, subjectId, patch, now));
    },
    [controller]
  );

  const deleteSubject = useCallback((subjectId: string) => {
    const now = getTodayLocalStr();
    controller.update((prev) => applyDeleteSubjectToWorkspace(prev, subjectId, now));
  }, [controller]);

  const addChapter = useCallback(
    (input: Omit<Chapter, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => {
      const now = getTodayLocalStr();
      const id = makeId('ch');
      return controller.apply((prev) => {
        const res = addChapterToWorkspace(prev, input, { id, now });
        return { nextState: res.nextState, result: res.ok ? id : '' };
      });
    },
    [controller]
  );

  const updateChapter = useCallback(
    (chapterId: string, patch: Partial<Chapter>) => {
      const now = getTodayLocalStr();
      controller.update((prev) => updateChapterInWorkspace(prev, chapterId, patch, now));
    },
    [controller]
  );

  const deleteChapter = useCallback((chapterId: string) => {
    const now = getTodayLocalStr();
    controller.update((prev) => applyDeleteChapterToWorkspace(prev, chapterId, now));
  }, [controller]);

  const importSyllabusTemplate = useCallback(
    (templateId: string, plannerId: string): { subjectsAdded: number; chaptersAdded: number } => {
      const now = getTodayLocalStr();
      return controller.apply((prev) =>
        importSyllabusTemplateToWorkspace(prev, templateId, plannerId, now, makeId)
      );
    },
    [controller]
  );

  const addLecture = useCallback(
    (input: Omit<Lecture, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => {
      const now = getTodayLocalStr();
      const id = makeId('lec');
      return controller.apply((prev) => {
        const res = addLectureToWorkspace(prev, input, { id, now });
        return { nextState: res.nextState, result: res.ok ? id : '' };
      });
    },
    [controller]
  );

  const bulkImportLectures = useCallback(
    (items: Array<Omit<Lecture, 'id' | 'userId' | 'createdAt' | 'updatedAt'>>) => {
      if (items.length === 0) return 0;
      const now = getTodayLocalStr();
      return controller.apply((prev) => bulkImportLecturesToWorkspace(prev, items, now, makeId));
    },
    [controller]
  );

  const updateLecture = useCallback(
    (lectureId: string, patch: Partial<Lecture>) => {
      const now = getTodayLocalStr();
      controller.update((prev) =>
        updateLectureInWorkspace(prev, lectureId, patch, now, {
          createHistId: () => makeId('hist'),
        })
      );
    },
    [controller]
  );

  const deleteLecture = useCallback((lectureId: string) => {
    const now = getTodayLocalStr();
    controller.update((prev) => applyDeleteLectureToWorkspace(prev, lectureId, now));
  }, [controller]);

  const addTask = useCallback(
    (input: Omit<StudyTask, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => {
      const now = getTodayLocalStr();
      const id = makeId('task');
      const histId = makeId('hist');
      return controller.apply((prev) => {
        const res = addTaskToWorkspace(prev, input, { id, histId, now });
        return { nextState: res.nextState, result: res.ok ? id : '' };
      });
    },
    [controller]
  );

  const updateTask = useCallback(
    (taskId: string, patch: Partial<StudyTask>) => {
      const now = getTodayLocalStr();
      controller.update((prev) => updateTaskInWorkspace(prev, taskId, patch, now));
    },
    [controller]
  );

  const transitionTaskStatus = useCallback((taskId: string, toStatus: TaskStatus, reason?: string) => {
    const now = getTodayLocalStr();
    controller.update((prev) =>
      transitionTaskStatusInWorkspace(prev, taskId, toStatus, {
        now,
        reason,
        histId: makeId('hist'),
      })
    );
  }, [controller]);

  const rescheduleTask = useCallback((taskId: string, newDate: string, reason?: string) => {
    const now = getTodayLocalStr();
    controller.update((prev) => {
      const target = prev.tasks.find((t) => t.id === taskId);
      if (!target) return prev;
      return {
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                date: newDate,
                status: t.status === 'deferred' ? 'pending' : t.status,
                updatedAt: now,
              }
            : t
        ),
        taskHistory: [
          {
            id: makeId('hist'),
            userId: prev.profile.userId,
            plannerId: target.plannerId,
            taskId,
            taskTitle: target.title,
            action: 'rescheduled',
            fromStatus: target.status,
            toStatus: 'pending',
            reason: reason || `Moved from ${target.date} to ${newDate}`,
            timestamp: new Date().toISOString(),
          },
          ...prev.taskHistory.slice(0, MAX_LOCAL_TASK_HISTORY - 1),
        ],
      };
    });
  }, [controller]);

  const deleteTask = useCallback((taskId: string) => {
    const now = getTodayLocalStr();
    controller.update((prev) => applyDeleteTaskToWorkspace(prev, taskId, now));
  }, [controller]);

  const applyGeneratedSchedule = useCallback((plannerId: string, newTasks: StudyTask[]) => {
    const now = getTodayLocalStr();
    controller.update((prev) => applyGeneratedScheduleToWorkspace(prev, plannerId, newTasks, now));
  }, [controller]);

  const applyBacklogRecovery = useCallback(
    (preview: OwnedRecoveryPreview | RecoveryPreview, expectedPlannerId?: string): boolean => {
      const now = getTodayLocalStr();
      return controller.update((prev) =>
        applyBacklogRecoveryToWorkspace(
          prev,
          preview,
          expectedPlannerId ?? prev.profile.activePlannerId,
          now,
          () => makeId('hist')
        )
      );
    },
    [controller]
  );

  const addPracticeRecord = useCallback(
    (
      input: Omit<PracticeRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>
    ): PracticeRecordMutationResult => {
      const now = getTodayLocalStr();
      const id = makeId('prac');
      return controller.apply<PracticeRecordMutationResult>((current) => {
        const res = addPracticeRecordToWorkspace(current, input, { id, now });
        if (!res.ok) {
          return { nextState: current, result: { ok: false, error: res.error } };
        }
        return {
          nextState: res.workspace,
          result: { ok: true, record: res.record },
        };
      });
    },
    [controller]
  );

  const updatePracticeRecord = useCallback(
    (recordId: string, patch: Partial<PracticeRecord>): PracticeRecordMutationResult => {
      const now = getTodayLocalStr();
      return controller.apply<PracticeRecordMutationResult>((current) => {
        const res = updatePracticeRecordInWorkspace(current, recordId, patch, now);
        if (!res.ok) {
          return { nextState: current, result: { ok: false, error: res.error } };
        }
        return {
          nextState: res.workspace,
          result: { ok: true, record: res.record },
        };
      });
    },
    [controller]
  );

  const deletePracticeRecord = useCallback((recordId: string) => {
    controller.update((prev) => ({
      ...prev,
      practiceRecords: prev.practiceRecords.filter((r) => r.id !== recordId),
    }));
  }, [controller]);

  const addTestRecord = useCallback(
    (input: Omit<TestRecord, 'id' | 'userId' | 'auditHistory' | 'createdAt' | 'updatedAt'>) => {
      const now = getTodayLocalStr();
      const id = makeId('test');
      const auditId = makeId('aud');
      controller.update((prev) => addTestRecordToWorkspace(prev, input, { id, auditId, now }).nextState);
    },
    [controller]
  );

  const updateTestRecord = useCallback(
    (testId: string, patch: Partial<TestRecord>, editSummary?: string) => {
      const now = getTodayLocalStr();
      const auditId = makeId('aud');
      controller.update((prev) =>
        updateTestRecordInWorkspace(prev, testId, patch, { auditId, now, editSummary })
      );
    },
    [controller]
  );

  const deleteTestRecord = useCallback((testId: string) => {
    controller.update((prev) => ({
      ...prev,
      tests: prev.tests.filter((t) => t.id !== testId),
    }));
  }, [controller]);

  const addRevisionRecord = useCallback(
    (input: Omit<RevisionRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => {
      const now = getTodayLocalStr();
      const id = makeId('rev');
      controller.update((prev) => addRevisionRecordToWorkspace(prev, input, { id, now }).nextState);
    },
    [controller]
  );

  const completeRevisionRecord = useCallback((revId: string) => {
    const now = getTodayLocalStr();
    controller.update((prev) => ({
      ...prev,
      revisionRecords: prev.revisionRecords.map((r) =>
        r.id === revId
          ? {
              ...r,
              status: r.status === 'completed' ? 'pending' : 'completed',
              completedDate: r.status === 'completed' ? undefined : now,
              updatedAt: now,
            }
          : r
      ),
    }));
  }, [controller]);

  const generateChapterRevisions = useCallback(
    (chapterId: string, baseDate?: string, expectedPlannerId?: string): number => {
      const start = baseDate || getTodayLocalStr();
      return controller.apply((prev) =>
        generateChapterRevisionsInWorkspace(prev, {
          chapterId,
          expectedPlannerId: expectedPlannerId ?? prev.profile.activePlannerId,
          baseDate: start,
        })
      );
    },
    [controller]
  );

  const deleteRevisionRecord = useCallback((revId: string) => {
    controller.update((prev) => ({
      ...prev,
      revisionRecords: prev.revisionRecords.filter((r) => r.id !== revId),
    }));
  }, [controller]);

  const addCustomExamNotice = useCallback((notice: Omit<ExamUpdateItem, 'id' | 'isOfficial'>) => {
    const now = getTodayLocalStr();
    controller.update((prev) => ({
      ...prev,
      customExamNotices: [
        { ...notice, id: makeId('notice'), userId: prev.profile.userId, isOfficial: false, createdAt: now },
        ...prev.customExamNotices,
      ],
    }));
  }, [controller]);

  const deleteCustomExamNotice = useCallback((noticeId: string) => {
    controller.update((prev) => ({
      ...prev,
      customExamNotices: prev.customExamNotices.filter((n) => n.id !== noticeId),
    }));
  }, [controller]);

  const value: StudyContextValue = {
    state,
    todayStr,
    activePlanner,
    firebaseUser,
    authReady,
    syncStatus,
    syncError,
    signInWithGoogle,
    signOutUser,
    forceCloudSync,
    updateProfile,
    toggleTheme,
    importBackupJson,
    resetProgressKeepStructure,
    resetAllToDemo,
    deleteAccountAndData,
    switchPlanner,
    createPlanner,
    updatePlanner,
    setPrimaryPlanner,
    deletePlanner,
    addExamProfile,
    updateExamProfile,
    deleteExamProfile,
    addSubject,
    updateSubject,
    deleteSubject,
    addChapter,
    updateChapter,
    deleteChapter,
    importSyllabusTemplate,
    addLecture,
    bulkImportLectures,
    updateLecture,
    deleteLecture,
    addTask,
    updateTask,
    transitionTaskStatus,
    rescheduleTask,
    deleteTask,
    applyGeneratedSchedule,
    applyBacklogRecovery,
    addPracticeRecord,
    updatePracticeRecord,
    deletePracticeRecord,
    addTestRecord,
    updateTestRecord,
    deleteTestRecord,
    addRevisionRecord,
    completeRevisionRecord,
    generateChapterRevisions,
    deleteRevisionRecord,
    addCustomExamNotice,
    deleteCustomExamNotice,
  };

  return <StudyContext.Provider value={value}>{children}</StudyContext.Provider>;
};

export function useStudy(): StudyContextValue {
  const ctx = useContext(StudyContext);
  if (!ctx) throw new Error('useStudy must be used within StudyProvider');
  return ctx;
}
