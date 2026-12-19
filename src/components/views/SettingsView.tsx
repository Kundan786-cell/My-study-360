import React, { useEffect, useRef, useState } from 'react';
import { Cloud, Download, LogOut, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import {
  parseFiniteNumberInput,
  parseRevisionIntervalsInput,
  VIEW_NUMERIC_BOUNDS,
} from '../../engine/numericValidation';
import { PWAInstallButton } from '../PWAComponents';
import {
  formatAccountDeletionErrorMessage,
  runManualSyncWithGuard,
  type FeedbackTone,
} from '../../services/settingsSyncFeedback';
import type { ChapterWeights, LanguageCode, ThemeMode } from '../../types/study';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEIGHT_KEYS: Array<keyof ChapterWeights> = ['lectures', 'notes', 'practice', 'pyq', 'revision'];

export const SettingsView: React.FC = () => {
  const {
    state,
    firebaseUser,
    syncStatus,
    syncError,
    signInWithGoogle,
    signOutUser,
    forceCloudSync,
    updateProfile,
    importBackupJson,
    resetProgressKeepStructure,
    resetAllToDemo,
    deleteAccountAndData,
  } = useStudy();

  const fileRef = useRef<HTMLInputElement>(null);
  const manualSyncInFlightRef = useRef(false);
  const profile = state.profile;
  const weights = profile.chapterWeights;
  const canonicalIntervals = profile.revisionIntervals.join(', ');

  const [dailyCapacityInput, setDailyCapacityInput] = useState(() =>
    String(profile.dailyAvailableMinutes)
  );
  const [dailyCapacityError, setDailyCapacityError] = useState('');
  const [weightInputs, setWeightInputs] = useState<Record<keyof ChapterWeights, string>>(() => ({
    lectures: String(weights.lectures),
    notes: String(weights.notes),
    practice: String(weights.practice),
    pyq: String(weights.pyq),
    revision: String(weights.revision),
  }));
  const [weightError, setWeightError] = useState('');
  const prevPersistedWeightsRef = useRef<ChapterWeights>(weights);
  const [intervalsInput, setIntervalsInput] = useState(canonicalIntervals);
  const [intervalsError, setIntervalsError] = useState('');
  const [feedback, setFeedback] = useState<{ message: string; tone: FeedbackTone } | null>(null);
  const [isManualSyncing, setIsManualSyncing] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'reset_progress' | 'reset_demo' | 'delete_all' | null>(
    null
  );

  useEffect(() => {
    setDailyCapacityInput(String(profile.dailyAvailableMinutes));
    setDailyCapacityError('');
  }, [profile.dailyAvailableMinutes]);

  useEffect(() => {
    const prev = prevPersistedWeightsRef.current;
    const changedKeys = WEIGHT_KEYS.filter((k) => prev[k] !== weights[k]);
    if (changedKeys.length > 0) {
      setWeightInputs((cur) => {
        const next = { ...cur };
        for (const k of changedKeys) {
          next[k] = String(weights[k]);
        }
        return next;
      });
      prevPersistedWeightsRef.current = weights;
    }
  }, [weights]);

  useEffect(() => {
    setIntervalsInput(canonicalIntervals);
    setIntervalsError('');
  }, [canonicalIntervals]);

  const showFeedback = (message: string, tone: FeedbackTone = 'info') => {
    setFeedback({ message, tone });
  };

  const commitDailyCapacity = () => {
    const res = parseFiniteNumberInput(dailyCapacityInput, VIEW_NUMERIC_BOUNDS.profileDailyMinutes);
    if (!res.ok) {
      setDailyCapacityError(res.error);
      return;
    }
    setDailyCapacityError('');
    if (res.value !== profile.dailyAvailableMinutes) {
      updateProfile({ dailyAvailableMinutes: res.value });
    }
  };

  const commitWeight = (k: keyof ChapterWeights) => {
    const label = `${k[0].toUpperCase()}${k.slice(1)} weight (%)`;
    const res = parseFiniteNumberInput(weightInputs[k], {
      label,
      min: VIEW_NUMERIC_BOUNDS.chapterWeight.min,
      max: VIEW_NUMERIC_BOUNDS.chapterWeight.max,
    });
    if (!res.ok) {
      setWeightError(res.error);
      return;
    }
    let remainingErr = '';
    for (const key of WEIGHT_KEYS) {
      if (key === k) continue;
      const otherLabel = `${key[0].toUpperCase()}${key.slice(1)} weight (%)`;
      const otherRes = parseFiniteNumberInput(weightInputs[key], {
        label: otherLabel,
        min: VIEW_NUMERIC_BOUNDS.chapterWeight.min,
        max: VIEW_NUMERIC_BOUNDS.chapterWeight.max,
      });
      if (!otherRes.ok) {
        remainingErr = otherRes.error;
        break;
      }
    }
    setWeightError(remainingErr);
    if (res.value !== weights[k]) {
      updateProfile({
        chapterWeights: { ...weights, [k]: res.value },
      });
    }
  };

  const handleApplyIntervals = () => {
    const res = parseRevisionIntervalsInput(intervalsInput);
    if (!res.ok) {
      setIntervalsError(res.error);
      return;
    }
    setIntervalsError('');
    updateProfile({ revisionIntervals: res.value });
    showFeedback(`Updated revision intervals to ${res.value.join(', ')} days.`, 'success');
  };

  const weightSum =
    weights.lectures + weights.notes + weights.practice + weights.pyq + weights.revision;

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mystudy360_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showFeedback('Exported full JSON backup.', 'success');
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const res = importBackupJson(String(reader.result || ''));
      if (res.ok) {
        showFeedback('Backup restored successfully.', 'success');
      } else {
        showFeedback(res.error || 'Import failed.', 'error');
      }
    };
    reader.readAsText(file);
  };

  const handleManualSync = async () => {
    await runManualSyncWithGuard({
      inFlightRef: manualSyncInFlightRef,
      forceCloudSync,
      onStart: () => {
        setIsManualSyncing(true);
        setFeedback(null);
      },
      onFeedback: (nextFeedback) => {
        showFeedback(nextFeedback.message, nextFeedback.tone);
      },
      onFinish: () => {
        setIsManualSyncing(false);
      },
    });
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
          Settings, Account &amp; Data Management
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Configure student profile, study capacity, completion weights, notifications, cloud sync, and backups.
        </p>
      </div>

      {feedback && (
        <div
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.tone === 'error'
              ? 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 text-red-800 dark:text-red-200'
              : feedback.tone === 'warning'
              ? 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200'
              : 'border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Account & Cloud Sync (F01) */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Authentication &amp; Cloud Sync
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {firebaseUser
                ? `Signed in as ${firebaseUser.email || firebaseUser.displayName} · Status: ${syncStatus}`
                : 'Currently running in Local-Only Guest Mode (persisted on this device). Sign in with Google to sync across devices via Cloud Firestore.'}
            </p>
            {syncError && <p className="text-xs text-red-600 mt-1">{syncError}</p>}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <PWAInstallButton />
            {firebaseUser ? (
              <>
                <button
                  type="button"
                  disabled={isManualSyncing}
                  aria-busy={isManualSyncing}
                  onClick={() => {
                    void handleManualSync();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isManualSyncing ? 'animate-spin' : ''}`} />
                  {isManualSyncing ? 'Syncing...' : 'Sync Now'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void signOutUser();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  void signInWithGoogle();
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                <Cloud className="w-3.5 h-3.5" />
                Sign In with Google
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Profile & Study Preferences */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">
          Student Profile &amp; Preferences
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label htmlFor="prof-name" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Display Name
            </label>
            <input
              id="prof-name"
              type="text"
              value={profile.displayName}
              onChange={(e) => updateProfile({ displayName: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="prof-edu" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Class / Education Level
            </label>
            <input
              id="prof-edu"
              type="text"
              value={profile.educationLevel}
              onChange={(e) => updateProfile({ educationLevel: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="prof-board" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Board / Track
            </label>
            <input
              id="prof-board"
              type="text"
              value={profile.board}
              onChange={(e) => updateProfile({ board: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="prof-country" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Country
            </label>
            <input
              id="prof-country"
              type="text"
              value={profile.country}
              onChange={(e) => updateProfile({ country: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="prof-lang" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Preferred Language
            </label>
            <select
              id="prof-lang"
              value={profile.preferredLanguage}
              onChange={(e) => updateProfile({ preferredLanguage: e.target.value as LanguageCode })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              <option value="en">English</option>
              <option value="hi">हिन्दी (Hindi Labels)</option>
            </select>
          </div>
          <div>
            <label htmlFor="prof-theme" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Theme
            </label>
            <select
              id="prof-theme"
              value={profile.theme}
              onChange={(e) => updateProfile({ theme: e.target.value as ThemeMode })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              <option value="light">Light Mode</option>
              <option value="dark">Dark Mode</option>
            </select>
          </div>
          <div>
            <label htmlFor="prof-tz" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Time Zone
            </label>
            <input
              id="prof-tz"
              type="text"
              value={profile.timezone}
              onChange={(e) => updateProfile({ timezone: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="prof-cap" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Default Daily Capacity (Min)
            </label>
            <input
              id="prof-cap"
              type="number"
              min={VIEW_NUMERIC_BOUNDS.profileDailyMinutes.min}
              max={VIEW_NUMERIC_BOUNDS.profileDailyMinutes.max}
              step={15}
              value={dailyCapacityInput}
              onChange={(e) => {
                setDailyCapacityInput(e.target.value);
                if (dailyCapacityError) setDailyCapacityError('');
              }}
              onBlur={commitDailyCapacity}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitDailyCapacity();
                }
              }}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
            />
            {dailyCapacityError && (
              <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                {dailyCapacityError}
              </p>
            )}
          </div>
        </div>

        <div>
          <span className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-2">
            Preferred Study Days
          </span>
          <div className="flex items-center gap-2 flex-wrap">
            {WEEKDAYS.map((day, idx) => {
              const active = profile.preferredStudyDays.includes(idx);
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => {
                    const next = active
                      ? profile.preferredStudyDays.filter((d) => d !== idx)
                      : [...profile.preferredStudyDays, idx].sort();
                    updateProfile({ preferredStudyDays: next });
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                    active
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Configurable Chapter Weights & Revision Intervals (F04 & F11) */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Chapter Completion Weights &amp; Revision Intervals
          </h3>
          <span className="font-mono text-xs text-slate-500">Weight sum: {weightSum}%</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {WEIGHT_KEYS.map((k) => (
            <div key={k}>
              <label htmlFor={`w-${k}`} className="block text-xs font-medium capitalize mb-1">
                {k} (%)
              </label>
              <input
                id={`w-${k}`}
                type="number"
                min={VIEW_NUMERIC_BOUNDS.chapterWeight.min}
                max={VIEW_NUMERIC_BOUNDS.chapterWeight.max}
                step="any"
                value={weightInputs[k]}
                onChange={(e) => {
                  const val = e.target.value;
                  setWeightInputs((cur) => ({ ...cur, [k]: val }));
                  if (weightError) setWeightError('');
                }}
                onBlur={() => commitWeight(k)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitWeight(k);
                  }
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
          ))}
        </div>
        {weightError && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            {weightError}
          </p>
        )}

        <div className="space-y-1.5 pt-2">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
            <div className="flex-1">
              <label htmlFor="rev-intervals" className="block text-xs font-medium mb-1">
                Spaced Revision Intervals (comma-separated days)
              </label>
              <input
                id="rev-intervals"
                type="text"
                value={intervalsInput}
                onChange={(e) => {
                  setIntervalsInput(e.target.value);
                  if (intervalsError) setIntervalsError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApplyIntervals();
                  }
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
            <button
              type="button"
              onClick={handleApplyIntervals}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Apply Intervals
            </button>
          </div>
          {intervalsError && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {intervalsError}
            </p>
          )}
        </div>
      </section>

      {/* Notification Preferences (F14) */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Notifications &amp; Quiet Hours (Optional)
          </h3>
          <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={profile.notificationPrefs.enabled}
              onChange={(e) =>
                updateProfile({
                  notificationPrefs: { ...profile.notificationPrefs, enabled: e.target.checked },
                })
              }
            />
            Enable Reminders
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="notif-time" className="block text-xs font-medium mb-1">
              Daily Reminder Time
            </label>
            <input
              id="notif-time"
              type="time"
              value={profile.notificationPrefs.dailyReminderTime}
              onChange={(e) =>
                updateProfile({
                  notificationPrefs: {
                    ...profile.notificationPrefs,
                    dailyReminderTime: e.target.value,
                  },
                })
              }
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label htmlFor="quiet-start" className="block text-xs font-medium mb-1">
              Quiet Hours Start
            </label>
            <input
              id="quiet-start"
              type="time"
              value={profile.notificationPrefs.quietHoursStart}
              onChange={(e) =>
                updateProfile({
                  notificationPrefs: { ...profile.notificationPrefs, quietHoursStart: e.target.value },
                })
              }
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label htmlFor="quiet-end" className="block text-xs font-medium mb-1">
              Quiet Hours End
            </label>
            <input
              id="quiet-end"
              type="time"
              value={profile.notificationPrefs.quietHoursEnd}
              onChange={(e) =>
                updateProfile({
                  notificationPrefs: { ...profile.notificationPrefs, quietHoursEnd: e.target.value },
                })
              }
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
          {(
            [
              ['dailyPlanReminder', 'Daily plan reminder'],
              ['upcomingTestAlert', 'Upcoming test alert'],
              ['pendingTaskAlert', 'Pending task reminder'],
              ['revisionReminder', 'Revision due reminder'],
              ['examDeadlineAlert', 'Exam deadline alert'],
              ['backlogWarning', 'Backlog warning'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={profile.notificationPrefs[key]}
                onChange={(e) =>
                  updateProfile({
                    notificationPrefs: { ...profile.notificationPrefs, [key]: e.target.checked },
                  })
                }
              />
              {label}
            </label>
          ))}
        </div>
      </section>

      {/* Data Backup, Restore & Reset (F18) */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">
          Backup, Restore &amp; Data Reset
        </h3>
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
            Export Full JSON Backup
          </button>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Upload className="w-3.5 h-3.5" />
            Restore from JSON
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json"
            onChange={handleImportFile}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => setConfirmAction('reset_progress')}
            className="rounded-lg border border-amber-300 dark:border-amber-800 px-3.5 py-2 text-xs font-medium text-amber-700 dark:text-amber-400"
          >
            Reset Progress Only
          </button>

          <button
            type="button"
            onClick={() => setConfirmAction('reset_demo')}
            className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
          >
            Restore Sample Data
          </button>

          <button
            type="button"
            onClick={() => setConfirmAction('delete_all')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-800 px-3.5 py-2 text-xs font-medium text-red-600 dark:text-red-400 ml-auto"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete Account &amp; Data
          </button>
        </div>
      </section>

      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Confirm Action
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {confirmAction === 'reset_progress'
                ? 'This resets task, lecture, chapter, practice, and revision completion percentages to 0% while keeping your subjects and planners.'
                : confirmAction === 'reset_demo'
                ? 'This replaces current data with the initial sample dataset.'
                : 'This permanently deletes your local and cloud study records and signs you out.'}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirmAction === 'reset_progress') {
                    resetProgressKeepStructure();
                    showFeedback('Progress reset to 0% across all chapters and tasks.', 'success');
                  } else if (confirmAction === 'reset_demo') {
                    resetAllToDemo();
                    showFeedback('Restored initial sample data.', 'success');
                  } else {
                    void deleteAccountAndData()
                      .then(() => showFeedback('Account and study data deleted.', 'success'))
                      .catch((err) =>
                        showFeedback(formatAccountDeletionErrorMessage(err), 'error')
                      );
                  }
                  setConfirmAction(null);
                }}
                className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
