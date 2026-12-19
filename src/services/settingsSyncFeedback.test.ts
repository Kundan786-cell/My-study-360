import test from 'node:test';
import assert from 'node:assert/strict';
import { DailyPlanRemovedLimitError } from './firebaseSyncCore';
import {
  buildRedactedFirestoreDiagnostic,
  formatAccountDeletionErrorMessage,
  formatSyncErrorMessage,
  isForceSyncSessionReady,
  redactFirestorePath,
  resolveForceSyncOutcome,
  runManualSyncWithGuard,
  sanitizeDiagnosticCode,
  sanitizeDiagnosticOperationType,
  type ForceCloudSyncResult,
  type ManualSyncFeedbackState,
} from './settingsSyncFeedback';
import {
  executeGuardedForceSync,
  resolvePostSyncUiStatus,
} from './workspaceSession';

test('0.2A.9-F01: delayed manual sync does not show success prematurely and reports success only after completion', async () => {
  let resolveSync!: (value: { writtenCount: number; deletedCount: number }) => void;
  const inFlightRef = { current: false };
  let isSyncing = false;
  let feedback: ManualSyncFeedbackState | null = {
    kind: 'error',
    tone: 'error',
    message: 'Stale error',
  };
  let syncCalls = 0;

  const forceCloudSync = async (): Promise<ForceCloudSyncResult> => {
    let postSyncStatus: 'synced' | 'syncing' | null = null;
    let errorMessage: string | null = null;
    const res = await executeGuardedForceSync({
      isCurrent: () => true,
      syncFn: () => {
        syncCalls += 1;
        return new Promise((resolve) => {
          resolveSync = resolve;
        });
      },
      formatErrorFn: formatSyncErrorMessage,
      onStart: () => {},
      onSynced: () => {
        postSyncStatus = resolvePostSyncUiStatus({
          isCurrent: () => true,
          isSnapshotCurrent: () => true,
          hasPendingWork: () => false,
        });
      },
      onError: (msg) => {
        errorMessage = msg;
      },
    });
    return resolveForceSyncOutcome({
      outcome: res.outcome,
      postSyncStatus,
      errorMessage,
    });
  };

  const pendingRun = runManualSyncWithGuard({
    inFlightRef,
    forceCloudSync,
    onStart: () => {
      isSyncing = true;
      feedback = null;
    },
    onFeedback: (next) => {
      feedback = next;
    },
    onFinish: () => {
      isSyncing = false;
    },
  });

  // Immediately after click, sync has started but success feedback must NOT be shown prematurely
  assert.equal(syncCalls, 1);
  assert.equal(isSyncing, true);
  assert.equal(inFlightRef.current, true);
  assert.equal(feedback, null);

  // Repeated click while in flight is ignored cleanly
  const duplicateClick = await runManualSyncWithGuard({
    inFlightRef,
    forceCloudSync,
    onStart: () => {
      isSyncing = true;
    },
    onFeedback: (next) => {
      feedback = next;
    },
    onFinish: () => {
      isSyncing = false;
    },
  });
  assert.equal(duplicateClick.ran, false);
  assert.equal(syncCalls, 1);
  assert.equal(isSyncing, true);
  assert.equal(feedback, null);

  // Complete sync
  resolveSync({ writtenCount: 2, deletedCount: 0 });
  const firstResult = await pendingRun;
  assert.equal(firstResult.ran, true);
  assert.equal(isSyncing, false);
  assert.equal(inFlightRef.current, false);
  assert.deepEqual(feedback, {
    kind: 'success',
    tone: 'success',
    message: 'Synced workspace to Cloud Firestore.',
  });
});

test('0.2A.11-A01: manual sync readiness guard skips upload before hydration, preserves pending work, releases lock, and allows retry', async () => {
  const uid = 'uid_ready_check';
  let cloudReadyUid: string | null = null;
  let needsInitialCloudLoad = true;
  let hasPendingLocalWork = true;
  let syncCalls = 0;
  const inFlightRef = { current: false };
  let isSyncing = false;
  let feedback: ManualSyncFeedbackState | null = null;

  const forceCloudSync = async (): Promise<ForceCloudSyncResult> => {
    if (
      !isForceSyncSessionReady({
        uid,
        isSessionCurrent: true,
        needsInitialCloudLoad,
        cloudReadyUid,
      })
    ) {
      return { status: 'aborted', reason: 'not_ready' };
    }
    let postSyncStatus: 'synced' | 'syncing' | null = null;
    let errorMessage: string | null = null;
    const res = await executeGuardedForceSync({
      isCurrent: () =>
        isForceSyncSessionReady({
          uid,
          isSessionCurrent: true,
          needsInitialCloudLoad,
          cloudReadyUid,
        }),
      syncFn: async () => {
        syncCalls += 1;
        hasPendingLocalWork = false;
        return { writtenCount: 1, deletedCount: 0 };
      },
      formatErrorFn: formatSyncErrorMessage,
      onStart: () => {},
      onSynced: () => {
        postSyncStatus = resolvePostSyncUiStatus({
          isCurrent: () => true,
          isSnapshotCurrent: () => true,
          hasPendingWork: () => hasPendingLocalWork,
        });
      },
      onError: (msg) => {
        errorMessage = msg;
      },
    });
    return resolveForceSyncOutcome({
      outcome: res.outcome,
      postSyncStatus,
      errorMessage,
      abortedReason:
        needsInitialCloudLoad || cloudReadyUid !== uid ? 'not_ready' : 'session_inactive',
    });
  };

  // 1. Before initial cloud hydration completes (needsInitialCloudLoad = true, cloudReadyUid = null)
  await runManualSyncWithGuard({
    inFlightRef,
    forceCloudSync,
    onStart: () => {
      isSyncing = true;
    },
    onFeedback: (next) => {
      feedback = next;
    },
    onFinish: () => {
      isSyncing = false;
    },
  });

  assert.equal(syncCalls, 0);
  assert.equal(hasPendingLocalWork, true);
  assert.equal(inFlightRef.current, false);
  assert.equal(isSyncing, false);
  assert.ok(feedback);
  assert.equal((feedback as ManualSyncFeedbackState).kind, 'aborted');
  assert.equal((feedback as ManualSyncFeedbackState).tone, 'warning');
  assert.match((feedback as ManualSyncFeedbackState).message, /initial cloud hydration has not completed/i);
  assert.doesNotMatch((feedback as ManualSyncFeedbackState).message, /synced/i);

  // 2. Hydration in-flight (needsInitialCloudLoad = false, cloudReadyUid still null) also blocks upload
  needsInitialCloudLoad = false;
  cloudReadyUid = null;
  await runManualSyncWithGuard({
    inFlightRef,
    forceCloudSync,
    onFeedback: (next) => {
      feedback = next;
    },
  });
  assert.equal(syncCalls, 0);
  assert.equal(hasPendingLocalWork, true);
  assert.equal(inFlightRef.current, false);
  assert.equal((feedback as ManualSyncFeedbackState).kind, 'aborted');

  // 3. Once hydration completes (cloudReadyUid === uid), retry uploads and reports synced
  cloudReadyUid = uid;
  await runManualSyncWithGuard({
    inFlightRef,
    forceCloudSync,
    onFeedback: (next) => {
      feedback = next;
    },
  });
  assert.equal(syncCalls, 1);
  assert.equal(hasPendingLocalWork, false);
  assert.equal(inFlightRef.current, false);
  assert.deepEqual(feedback, {
    kind: 'success',
    tone: 'success',
    message: 'Synced workspace to Cloud Firestore.',
  });
});

test('0.2A.9/0.2A.11-F01: manual sync distinguishes committed-with-pending, aborted, failed, and rejected outcomes and releases lock', async () => {
  // 1. Submitted snapshot committed while newer local edit/work remains pending -> 'pending', accurate wording, lock released
  {
    const inFlightRef = { current: false };
    let feedback: ManualSyncFeedbackState | null = null;
    let isSnapshotCurrent = true;

    const forceCloudSync = async (): Promise<ForceCloudSyncResult> => {
      let postSyncStatus: 'synced' | 'syncing' | null = null;
      let errorMessage: string | null = null;
      const res = await executeGuardedForceSync({
        isCurrent: () => true,
        syncFn: async () => {
          isSnapshotCurrent = false;
          return { writtenCount: 1, deletedCount: 0 };
        },
        formatErrorFn: formatSyncErrorMessage,
        onStart: () => {},
        onSynced: () => {
          postSyncStatus = resolvePostSyncUiStatus({
            isCurrent: () => true,
            isSnapshotCurrent: () => isSnapshotCurrent,
            hasPendingWork: () => true,
          });
        },
        onError: (msg) => {
          errorMessage = msg;
        },
      });
      return resolveForceSyncOutcome({
        outcome: res.outcome,
        postSyncStatus,
        errorMessage,
      });
    };

    await runManualSyncWithGuard({
      inFlightRef,
      forceCloudSync,
      onFeedback: (next) => {
        feedback = next;
      },
    });
    assert.equal(inFlightRef.current, false);
    assert.ok(feedback);
    assert.equal((feedback as ManualSyncFeedbackState).kind, 'pending');
    assert.equal((feedback as ManualSyncFeedbackState).tone, 'warning');
    assert.match(
      (feedback as ManualSyncFeedbackState).message,
      /submitted snapshot synced.*additional pending local work still awaits sync/i
    );
    assert.doesNotMatch((feedback as ManualSyncFeedbackState).message, /Current snapshot/i);
  }

  // 2. Sync skipped / aborted -> 'aborted', NOT 'success', lock released
  {
    const inFlightRef = { current: false };
    let feedback: ManualSyncFeedbackState | null = null;
    await runManualSyncWithGuard({
      inFlightRef,
      forceCloudSync: async () => ({ status: 'aborted', reason: 'session_inactive' }),
      onFeedback: (next) => {
        feedback = next;
      },
    });
    assert.equal(inFlightRef.current, false);
    assert.equal((feedback as unknown as ManualSyncFeedbackState).kind, 'aborted');
    assert.doesNotMatch(
      (feedback as unknown as ManualSyncFeedbackState).message,
      /Synced workspace to Cloud Firestore|submitted snapshot synced/i
    );
  }

  // 3. Guarded sync error (DailyPlanRemovedLimitError) -> 'error', unlocked for retry
  {
    const inFlightRef = { current: false };
    let feedback: ManualSyncFeedbackState | null = null;
    let shouldFail = true;

    const forceCloudSync = async (): Promise<ForceCloudSyncResult> => {
      let postSyncStatus: 'synced' | 'syncing' | null = null;
      let errorMessage: string | null = null;
      const res = await executeGuardedForceSync({
        isCurrent: () => true,
        syncFn: async () => {
          if (shouldFail) {
            throw new DailyPlanRemovedLimitError('dp_1', 1001);
          }
          return { writtenCount: 1, deletedCount: 0 };
        },
        formatErrorFn: formatSyncErrorMessage,
        onStart: () => {},
        onSynced: () => {
          postSyncStatus = 'synced';
        },
        onError: (msg) => {
          errorMessage = msg;
        },
      });
      return resolveForceSyncOutcome({
        outcome: res.outcome,
        postSyncStatus,
        errorMessage,
      });
    };

    await runManualSyncWithGuard({
      inFlightRef,
      forceCloudSync,
      onFeedback: (next) => {
        feedback = next;
      },
    });
    assert.equal(inFlightRef.current, false);
    assert.equal((feedback as unknown as ManualSyncFeedbackState).kind, 'error');
    assert.equal((feedback as unknown as ManualSyncFeedbackState).tone, 'error');
    assert.match((feedback as unknown as ManualSyncFeedbackState).message, /1001 removed task markers/);

    shouldFail = false;
    await runManualSyncWithGuard({
      inFlightRef,
      forceCloudSync,
      onFeedback: (next) => {
        feedback = next;
      },
    });
    assert.equal(inFlightRef.current, false);
    assert.equal((feedback as unknown as ManualSyncFeedbackState).kind, 'success');
  }

  // 4. Unexpected promise rejection from forceCloudSync is caught and formatted safely
  {
    const inFlightRef = { current: false };
    let feedback: ManualSyncFeedbackState | null = null;
    await runManualSyncWithGuard({
      inFlightRef,
      forceCloudSync: async () => {
        throw new Error(
          JSON.stringify({
            error: 'Missing or insufficient permissions.',
            authInfo: { userId: 'uid_secret', email: 'secret@example.com' },
            operationType: 'write',
            path: 'users/uid_secret/batch',
          })
        );
      },
      onFeedback: (next) => {
        feedback = next;
      },
    });
    assert.equal(inFlightRef.current, false);
    assert.equal((feedback as unknown as ManualSyncFeedbackState).kind, 'error');
    assert.match((feedback as unknown as ManualSyncFeedbackState).message, /permission rejected/i);
    assert.doesNotMatch((feedback as unknown as ManualSyncFeedbackState).message, /uid_secret|secret@example\.com|\{/);
  }
});

test('0.2A.11-A02: formatSyncErrorMessage and formatAccountDeletionErrorMessage block uncategorized strings, emails, auth strings, and malformed/embedded JSON while preserving DailyPlanRemovedLimitError', () => {
  // 1. Unknown strings containing email addresses must return generic fallback (no email leakage)
  const emailErr = new Error('Operation rejected for student.private@example.com during batch');
  assert.doesNotMatch(formatSyncErrorMessage(emailErr), /student\.private@example\.com/);
  assert.equal(
    formatSyncErrorMessage(emailErr),
    'Cloud sync failed. Changes are saved locally and will retry automatically.'
  );
  assert.doesNotMatch(formatAccountDeletionErrorMessage(emailErr), /student\.private@example\.com/);
  assert.equal(
    formatAccountDeletionErrorMessage(emailErr),
    'Account deletion failed. Existing data was preserved. Please try again.'
  );

  // 2. Unknown auth-related error text must not leak raw Firebase auth internals
  const unknownAuthErr = Object.assign(
    new Error('Firebase: Error (auth/user-token-expired). Token xyz_secret'),
    { code: 'auth/user-token-expired' }
  );
  assert.doesNotMatch(formatSyncErrorMessage(unknownAuthErr), /auth\/user-token-expired|xyz_secret|Firebase:/);
  assert.equal(
    formatSyncErrorMessage(unknownAuthErr),
    'Cloud sync failed. Changes are saved locally and will retry automatically.'
  );
  assert.doesNotMatch(
    formatAccountDeletionErrorMessage(unknownAuthErr),
    /auth\/user-token-expired|xyz_secret|Firebase:/
  );
  assert.equal(
    formatAccountDeletionErrorMessage(unknownAuthErr),
    'Account deletion failed. Existing data was preserved. Please try again.'
  );

  // 3. Preserved useful categories
  assert.match(formatSyncErrorMessage({ code: 'unavailable', message: 'Service unavailable' }), /Offline/i);
  assert.match(formatSyncErrorMessage({ code: 'permission-denied' }), /permission rejected/i);
  assert.match(formatSyncErrorMessage({ code: 'deadline-exceeded' }), /temporary service issue/i);
  assert.match(formatSyncErrorMessage(new Error('Quota exceeded.')), /temporary service issue/i);

  // 4. Safe DailyPlanRemovedLimitError preserved directly and when wrapped in JSON; unsafe plan ID sanitized
  const safeLimitErr = new DailyPlanRemovedLimitError('plan_1_2026-12-01', 1005);
  assert.equal(
    formatSyncErrorMessage(safeLimitErr),
    'Daily plan "plan_1_2026-12-01" has 1005 removed task markers, exceeding the 1000-item Firestore array limit. Re-add tasks or reset this planner before syncing so deletion history is not lost.'
  );
  const unsafeLimitErr = new DailyPlanRemovedLimitError('bad@email.com/users/u1', 1002);
  assert.doesNotMatch(formatSyncErrorMessage(unsafeLimitErr), /bad@email\.com|users\/u1/);
  assert.match(formatSyncErrorMessage(unsafeLimitErr), /1000-item Firestore removed-task marker limit/);

  // 5. Embedded JSON with trailing text still classifies safe permission error without leaking authInfo
  const embeddedWithTrailing = new Error(
    'Sync failed: {"error":"Missing or insufficient permissions.","authInfo":{"userId":"u_99","email":"a@b.com"}} (attempt 1)'
  );
  const embeddedFormatted = formatSyncErrorMessage(embeddedWithTrailing);
  assert.match(embeddedFormatted, /permission rejected/i);
  assert.doesNotMatch(embeddedFormatted, /u_99|a@b\.com|authInfo|\{/);

  // 6. Malformed JSON, sensitive JSON without error field, stack traces, empty, null, undefined
  for (const val of [
    '',
    '   ',
    null,
    undefined,
    new Error(''),
    new Error('   '),
    { raw: 'object' },
    new Error('{"error":"oops","authInfo":{"email":"leak@example.com"'),
    new Error(JSON.stringify({ authInfo: { userId: 'u_leak' }, path: 'users/u_leak' })),
    new Error('Crash at users/u_leak/tasks\n    at syncFn (src/services/firebaseClient.ts:450:5)'),
  ]) {
    const syncOut = formatSyncErrorMessage(val);
    const delOut = formatAccountDeletionErrorMessage(val);
    for (const out of [syncOut, delOut]) {
      assert.ok(out.length > 10);
      assert.doesNotMatch(
        out,
        /\{|\}|authInfo|leak@example\.com|u_leak|firebaseClient\.ts|\[object Object\]/
      );
    }
  }
});

test('0.2A.11-A03: buildRedactedFirestoreDiagnostic redacts PII, auth metadata, and user IDs while preserving categories, codes, and DailyPlan limit round-trip', () => {
  assert.equal(redactFirestorePath('users/uid_secret_123'), 'users/[redacted]');
  assert.equal(redactFirestorePath('users/uid_secret_123/tasks'), 'users/[redacted]/tasks');
  assert.equal(
    redactFirestorePath('users/uid_secret_123/dailyPlans/plan_2026-12-01'),
    'users/[redacted]/dailyPlans/[redacted]'
  );
  assert.equal(redactFirestorePath('users/uid_secret_123/batch'), 'users/[redacted]/batch');
  assert.equal(redactFirestorePath('test/connection'), 'test/connection');

  // 1. Permission error diagnostic omits email/uid/authInfo while preserving category, code, op, and redacted path
  const permDiag = buildRedactedFirestoreDiagnostic({
    error: Object.assign(
      new Error('Missing or insufficient permissions for user.secret@example.com at users/uid_secret_123/tasks/t1'),
      { code: 'permission-denied' }
    ),
    operationType: 'delete',
    path: 'users/uid_secret_123/tasks/t1',
    authenticated: true,
  });
  const permSerialized = JSON.stringify(permDiag);
  assert.equal(permDiag.category, 'permission');
  assert.equal(permDiag.code, 'permission-denied');
  assert.equal(permDiag.operationType, 'delete');
  assert.equal(permDiag.path, 'users/[redacted]/tasks/[redacted]');
  assert.equal(permDiag.authenticated, true);
  assert.doesNotMatch(permSerialized, /uid_secret_123|user\.secret@example\.com|authInfo|providerInfo|userId/);
  assert.match(formatAccountDeletionErrorMessage(new Error(permSerialized)), /permission/i);

  // 2. DailyPlanRemovedLimitError round-trips through buildRedactedFirestoreDiagnostic cleanly
  const limitErr = new DailyPlanRemovedLimitError('dp_india_1', 1003);
  const limitDiag = buildRedactedFirestoreDiagnostic({
    error: limitErr,
    operationType: 'write',
    path: 'users/uid_secret_123/batch',
    authenticated: true,
  });
  const limitSerialized = JSON.stringify(limitDiag);
  assert.equal(limitDiag.category, 'marker_limit');
  assert.equal(limitDiag.path, 'users/[redacted]/batch');
  assert.doesNotMatch(limitSerialized, /uid_secret_123|authInfo|providerInfo/);
  assert.match(
    formatSyncErrorMessage(new Error(limitSerialized)),
    /Daily plan "dp_india_1" has 1003 removed task markers/
  );
});

test('0.2A.13-P3-01: redactFirestorePath and buildRedactedFirestoreDiagnostic enforce schema allowlists, operationType validation, and bounded Firebase error code validation', () => {
  // 1. Valid recognized paths
  assert.equal(redactFirestorePath('users/u1'), 'users/[redacted]');
  assert.equal(redactFirestorePath('users/u1/batch'), 'users/[redacted]/batch');
  assert.equal(redactFirestorePath('test/connection'), 'test/connection');
  for (const col of [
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
  ]) {
    assert.equal(redactFirestorePath(`users/u1/${col}`), `users/[redacted]/${col}`);
    assert.equal(redactFirestorePath(`users/u1/${col}/doc_99`), `users/[redacted]/${col}/[redacted]`);
  }

  // 2. Unexpected, unknown, or malformed paths must never leak segment text
  assert.equal(redactFirestorePath('users/u1/secret@example.com'), '[redacted-path]');
  assert.equal(redactFirestorePath('users/u1/unknownCollection'), '[redacted-path]');
  assert.equal(redactFirestorePath('users/u1/unknownCollection/doc_1'), '[redacted-path]');
  assert.equal(redactFirestorePath('users/u1/batch/extra'), '[redacted-path]');
  assert.equal(redactFirestorePath('users/u1/tasks/t1/nested/n1'), '[redacted-path]');
  assert.equal(redactFirestorePath('users'), '[redacted-path]');
  assert.equal(redactFirestorePath('test/secret'), '[redacted-path]');
  assert.equal(redactFirestorePath('test/connection/extra'), '[redacted-path]');
  assert.equal(redactFirestorePath('otherRoot/secretDoc'), '[redacted-path]');
  assert.equal(redactFirestorePath('users/../admin/secret'), '[redacted-path]');
  assert.equal(redactFirestorePath('users/u1/tasks\ninjected'), '[redacted-path]');
  assert.equal(redactFirestorePath('users/u1/tasks with spaces'), '[redacted-path]');
  assert.equal(redactFirestorePath(null), null);
  assert.equal(redactFirestorePath('   '), null);

  // 3. operationType allowlist validation
  for (const op of ['create', 'update', 'delete', 'list', 'get', 'write']) {
    assert.equal(sanitizeDiagnosticOperationType(op), op);
  }
  for (const badOp of ['arbitrary_op', 'DROP TABLE', 'GET_SECRET', '', '  ', null, undefined]) {
    assert.equal(sanitizeDiagnosticOperationType(badOp), 'unknown');
  }

  // 4. Error code validation: allowlists valid Firebase codes, rejects tokens, emails, and oversized codes
  for (const validCode of [
    'permission-denied',
    'unavailable',
    'deadline-exceeded',
    'resource-exhausted',
    'aborted',
    'unauthenticated',
    'firestore/permission-denied',
    'auth/requires-recent-login',
    'auth/network-request-failed',
    'auth/user-token-expired',
  ]) {
    assert.equal(sanitizeDiagnosticCode(validCode), validCode);
  }
  for (const badCode of [
    'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    'ya29.a0AfH6SecretToken12345',
    'ghp_secretTokenValue123456',
    'user.secret@example.com',
    'permission-denied user@example.com',
    'auth/custom-attacker-code',
    'custom_internal_code',
    'a'.repeat(100),
    '',
    null,
    undefined,
  ]) {
    assert.equal(sanitizeDiagnosticCode(badCode), undefined);
  }

  // 5. Full diagnostic integration with malicious path, op, and code
  const hostileDiag = buildRedactedFirestoreDiagnostic({
    error: Object.assign(new Error('Permission error with token Bearer secret_tok_999'), {
      code: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig',
    }),
    operationType: 'attacker_operation',
    path: 'users/u1/secret@example.com',
    authenticated: true,
  });
  assert.equal(hostileDiag.operationType, 'unknown');
  assert.equal(hostileDiag.path, '[redacted-path]');
  assert.equal(hostileDiag.code, undefined);
  assert.equal(hostileDiag.category, 'error');
  assert.equal(hostileDiag.error, 'Firestore operation failed.');
  assert.doesNotMatch(
    JSON.stringify(hostileDiag),
    /secret@example\.com|Bearer|eyJ|secret_tok_999|attacker_operation/
  );
});

test('0.2A.13-P3-02: unsafe or internal error text fails closed without triggering category substring matches', () => {
  const DEFAULT_SYNC = 'Cloud sync failed. Changes are saved locally and will retry automatically.';
  const DEFAULT_DELETE = 'Account deletion failed. Existing data was preserved. Please try again.';

  // 1. Unsafe paths / filenames / emails / tokens / stack traces containing category keywords must NOT trigger categories
  const unsafeSamples: unknown[] = [
    new Error('Crash at users/u1/network.ts:12'),
    new Error('Error for internal.user@example.com'),
    new Error('Failure while offline check ran\n    at syncWorkspace (src/context/StudyContext.tsx:420:5)'),
    new Error('Unexpected permission check crash\n    at guardFn (app/bundle.js:1:200)'),
    new Error('Timeout helper crashed\n    at retryTimer (worker.ts:88:3)'),
    new Error('Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig rejected offline permission timeout quota retry internal'),
    new Error('Path /var/app/permission/offline/config failed'),
    new Error('User +1-555-234-5678 hit network timeout'),
    new Error('Arbitrary unhandled crash xyz'),
    { unexpected: true },
    '',
    '   ',
    null,
    undefined,
  ];

  for (const sample of unsafeSamples) {
    assert.equal(formatSyncErrorMessage(sample), DEFAULT_SYNC);
    assert.equal(formatAccountDeletionErrorMessage(sample), DEFAULT_DELETE);
  }

  // 2. Safe recognized errors still classify cleanly
  assert.match(formatSyncErrorMessage(new Error('Client is offline.')), /Offline/i);
  assert.match(formatSyncErrorMessage({ code: 'unavailable' }), /Offline/i);
  assert.match(formatSyncErrorMessage({ code: 'permission-denied' }), /permission rejected/i);
  assert.match(
    formatSyncErrorMessage(new Error('Missing or insufficient permissions.')),
    /permission rejected/i
  );
  assert.match(formatSyncErrorMessage({ code: 'deadline-exceeded' }), /temporary service issue/i);
  assert.match(formatSyncErrorMessage(new Error('Quota exceeded.')), /temporary service issue/i);
  assert.match(
    formatAccountDeletionErrorMessage({ code: 'auth/requires-recent-login' }),
    /Recent sign-in required/i
  );

  // 3. Valid vs invalid DailyPlanRemovedLimitError handling preserved
  const validLimit = new DailyPlanRemovedLimitError('dp_2026-12-01', 1004);
  assert.match(
    formatSyncErrorMessage(validLimit),
    /^Daily plan "dp_2026-12-01" has 1004 removed task markers/
  );
  const unsafeLimit = new DailyPlanRemovedLimitError('bad@email.com/users/u1', 1004);
  const unsafeLimitOut = formatSyncErrorMessage(unsafeLimit);
  assert.doesNotMatch(unsafeLimitOut, /bad@email\.com|users\/u1/);
  assert.match(unsafeLimitOut, /1000-item Firestore removed-task marker limit/);
});
