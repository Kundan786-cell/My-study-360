import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocFromServer,
  getDocs,
  getFirestore,
  serverTimestamp,
  writeBatch,
  type DocumentReference,
  type UpdateData,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { StudyWorkspaceState } from '../types/study';
import {
  createSyncSessionTracker,
  loadCloudWorkspaceCore,
  type SubcollectionName,
  type SyncSentinels,
  type SyncTransport,
  type SyncWriteOp,
} from './firebaseSyncCore';
import {
  clearPendingBackupImport as clearPendingBackupImportCore,
  clearPendingCloudSync as clearPendingCloudSyncCore,
  createWorkspaceSyncRuntime,
  deleteAccountWithRuntime,
  hasPendingBackupImport as hasPendingBackupImportCore,
  hasPendingCloudSync as hasPendingCloudSyncCore,
  hydratePendingDeletesForUid as hydratePendingDeletesCore,
  hydrateWorkspaceSession,
  importBackupForSession,
  loadGuestWorkspace,
  loadUserWorkspaceCache,
  markPendingBackupImport as markPendingBackupImportCore,
  markPendingCloudSync as markPendingCloudSyncCore,
  persistGuestWorkspace,
  persistUserWorkspaceCache,
  queueIntentionalPlannerHistoryDeletion as queueIntentionalPlannerHistoryDeletionCore,
  queueIntentionalTaskHistoryDeletions as queueIntentionalTaskHistoryDeletionsCore,
  queuePendingDeletions as queuePendingDeletionsCore,
  reconcilePendingDeletionsFromState as reconcilePendingDeletionsCore,
  resetUidSyncSession as resetUidSyncSessionCore,
  resolveAuthStateChangeSession,
  signOutWorkspaceSession,
  syncWorkspaceWithRuntime,
  type HydrateSessionResult,
  type SyncRuntimeResult,
} from './workspaceSession';
import {
  buildRedactedFirestoreDiagnostic,
  formatAccountDeletionErrorMessage,
  formatSyncErrorMessage,
  type RedactedFirestoreErrorInfo,
} from './settingsSyncFeedback';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export type FirestoreErrorInfo = RedactedFirestoreErrorInfo;

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo = buildRedactedFirestoreDiagnostic({
    error,
    operationType,
    path,
    authenticated: Boolean(auth.currentUser),
  });
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export interface ConnectionCheckResult {
  ok: boolean;
  status: 'connected' | 'offline' | 'unauthenticated' | 'permission_denied' | 'error';
  error?: string;
}

export async function checkFirestoreConnection(): Promise<ConnectionCheckResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, status: 'offline', error: 'Browser is offline.' };
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true, status: 'connected' };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: string } | null)?.code || '';
    const lower = `${code} ${msg}`.toLowerCase();
    if (lower.includes('offline') || lower.includes('unavailable') || lower.includes('network')) {
      return { ok: false, status: 'offline', error: msg };
    }
    if (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
      return {
        ok: false,
        status: auth.currentUser ? 'permission_denied' : 'unauthenticated',
        error: msg,
      };
    }
    return { ok: false, status: 'error', error: msg };
  }
}

export async function testFirestoreConnection(): Promise<boolean> {
  const result = await checkFirestoreConnection();
  return result.ok;
}

export async function signInWithGooglePopup(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

// ============================================================================
// Persistent Tombstone, Isolation & Sync Runtime (Strictly Scoped per UID)
// ============================================================================

const runtime = createWorkspaceSyncRuntime();

export {
  loadGuestWorkspace,
  loadUserWorkspaceCache,
  persistGuestWorkspace,
  persistUserWorkspaceCache,
};

export function queuePendingDeletions(
  uid: string,
  deletions: Array<{ col: SubcollectionName; id: string }>
): void {
  queuePendingDeletionsCore(uid, deletions, runtime.tracker);
}

export function queueIntentionalTaskHistoryDeletions(
  uid: string,
  localHistoryIds: string[]
): void {
  queueIntentionalTaskHistoryDeletionsCore(uid, localHistoryIds, runtime.tracker);
}

export function queueIntentionalPlannerHistoryDeletion(
  uid: string,
  plannerId: string,
  localHistoryIdsForPlanner: string[]
): void {
  queueIntentionalPlannerHistoryDeletionCore(
    uid,
    plannerId,
    localHistoryIdsForPlanner,
    runtime.tracker
  );
}

export function reconcilePendingDeletionsFromState(
  uid: string,
  prevState: StudyWorkspaceState,
  nextState: StudyWorkspaceState
): void {
  reconcilePendingDeletionsCore(uid, prevState, nextState, runtime.tracker);
}

export function getPendingDeletesForUid(uid: string): string[] {
  return Array.from(hydratePendingDeletesCore(uid, runtime.tracker));
}

export function hasPendingCloudSync(uid: string): boolean {
  return hasPendingCloudSyncCore(uid);
}

export function markPendingCloudSync(uid: string): void {
  markPendingCloudSyncCore(uid);
}

export function clearPendingCloudSync(uid: string): void {
  clearPendingCloudSyncCore(uid);
}

export function hasPendingBackupImport(uid: string): boolean {
  return hasPendingBackupImportCore(uid);
}

export function markPendingBackupImport(uid: string): void {
  markPendingBackupImportCore(uid);
}

export function clearPendingBackupImport(uid: string): void {
  clearPendingBackupImportCore(uid);
}

export function resetUidSyncSession(uid?: string): void {
  resetUidSyncSessionCore(runtime.tracker, uid);
}

export function isDeletingAccount(uid: string): boolean {
  return runtime.deletingUids.has(uid);
}

export { formatAccountDeletionErrorMessage, formatSyncErrorMessage };

// ============================================================================
// Firestore SDK Transport Binding
// ============================================================================

const firebaseSentinels: SyncSentinels = {
  serverTimestamp: () => serverTimestamp(),
  deleteField: () => deleteField(),
};

function opToDocRef(op: Pick<SyncWriteOp, 'col' | 'id'>, uid: string): DocumentReference {
  if (op.col === 'users') {
    return doc(db, 'users', uid);
  }
  return doc(db, 'users', uid, op.col, op.id);
}

function createFirestoreTransport(uid: string): SyncTransport {
  return {
    isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    getProfileExists: async (targetUid: string) => {
      const userPath = `users/${targetUid}`;
      try {
        const snap = await getDocFromServer(doc(db, 'users', targetUid));
        return snap.exists();
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, userPath);
      }
    },
    getProfileData: async (targetUid: string) => {
      const userPath = `users/${targetUid}`;
      try {
        const snap = await getDocFromServer(doc(db, 'users', targetUid));
        return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, userPath);
      }
    },
    getDocData: async (path: string) => {
      const parts = path.split('/');
      if (parts.length !== 2 && parts.length !== 4) return null;
      const ref =
        parts.length === 2
          ? doc(db, parts[0], parts[1])
          : doc(db, parts[0], parts[1], parts[2], parts[3]);
      try {
        const snap = await getDocFromServer(ref);
        return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, path);
      }
    },
    listSubcollectionDocs: async (targetUid: string, col: SubcollectionName) => {
      const colPath = `users/${targetUid}/${col}`;
      try {
        const snap = await getDocs(collection(db, 'users', targetUid, col));
        return snap.docs.map((d) => ({
          id: d.id,
          data: d.data() as Record<string, unknown>,
        }));
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, colPath);
      }
    },
    commitOps: async (ops: SyncWriteOp[]) => {
      if (ops.length === 0) return;
      const batch = writeBatch(db);
      for (const op of ops) {
        const ref = opToDocRef(op, uid);
        if (op.kind === 'set') {
          batch.set(ref, op.data);
        } else if (op.kind === 'update') {
          batch.update(ref, op.data as UpdateData<Record<string, unknown>>);
        } else {
          batch.delete(ref);
        }
      }
      const hasDelete = ops.some((o) => o.kind === 'delete');
      const hasUpdate = ops.some((o) => o.kind === 'update');
      const opType =
        hasDelete && ops.every((o) => o.kind === 'delete')
          ? OperationType.DELETE
          : hasUpdate && ops.every((o) => o.kind === 'update')
          ? OperationType.UPDATE
          : OperationType.WRITE;
      try {
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, opType, `users/${uid}/batch`);
      }
    },
    deleteDocDirect: async (path: string) => {
      const parts = path.split('/');
      const ref =
        parts.length === 2
          ? doc(db, parts[0], parts[1])
          : doc(db, parts[0], parts[1], parts[2], parts[3]);
      try {
        await deleteDoc(ref);
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
  };
}

export async function loadCloudWorkspace(uid: string): Promise<Partial<StudyWorkspaceState> | null> {
  hydratePendingDeletesCore(uid, runtime.tracker);
  const transport = createFirestoreTransport(uid);
  try {
    return await loadCloudWorkspaceCore(uid, transport, runtime.tracker);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('{')) throw err;
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }
}

export async function hydrateUserSessionFromCloud(
  user: Pick<User, 'uid' | 'displayName'>,
  currentState: StudyWorkspaceState,
  canProceed?: () => boolean
): Promise<HydrateSessionResult> {
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  const transport = createFirestoreTransport(user.uid);
  const checkProceed = () =>
    Boolean(auth.currentUser && auth.currentUser.uid === user.uid) &&
    (!canProceed || canProceed());
  try {
    return await hydrateWorkspaceSession({
      uid: user.uid,
      displayName: user.displayName,
      isOnline,
      currentState,
      transport,
      runtime,
      sentinels: firebaseSentinels,
      canProceed: checkProceed,
    });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('{')) throw err;
    handleFirestoreError(err, OperationType.GET, `users/${user.uid}`);
  }
}

export function signOutClientSession(prevUid?: string): StudyWorkspaceState {
  return signOutWorkspaceSession(prevUid, runtime);
}

export function resolveAuthStateChangeClientSession(params: {
  prevUid: string | null;
  nextUid: string | null;
  currentStateUserId: string;
  isDeletingAccount: boolean;
}): { shouldResetToGuest: boolean; workspace: StudyWorkspaceState | null } {
  return resolveAuthStateChangeSession({
    ...params,
    runtime,
  });
}

export function importBackupClientSession(
  jsonText: string,
  activeUid: string | null,
  prevState: StudyWorkspaceState
): { ok: true; workspace: StudyWorkspaceState } | { ok: false; error: string } {
  return importBackupForSession({
    jsonText,
    activeUid,
    prevState,
    runtime,
  });
}

export async function syncWorkspaceToCloud(
  uid: string,
  state: StudyWorkspaceState,
  isSnapshotCurrent?: () => boolean,
  canProceed?: () => boolean
): Promise<SyncRuntimeResult> {
  const checkProceed = () =>
    Boolean(auth.currentUser && auth.currentUser.uid === uid) &&
    (!canProceed || canProceed());
  if (!checkProceed()) {
    return { writtenCount: 0, deletedCount: 0, skipped: true };
  }
  const transport = createFirestoreTransport(uid);
  try {
    return await syncWorkspaceWithRuntime(
      uid,
      state,
      transport,
      runtime,
      firebaseSentinels,
      undefined,
      checkProceed,
      isSnapshotCurrent
    );
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('{')) throw err;
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }
}

export async function deleteCloudAccountData(uid: string): Promise<void> {
  const transport = createFirestoreTransport(uid);
  try {
    await deleteAccountWithRuntime(uid, transport, runtime);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('{')) throw err;
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}`);
  }
}

// Keep unused import reference check clean for createSyncSessionTracker if needed externally
export { createSyncSessionTracker };
