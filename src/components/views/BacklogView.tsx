import React, { useState } from 'react';
import { CalendarPlus, FileDown, RotateCcw, SkipForward } from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import { formatMinutes, getBacklogTasks } from '../../engine/calculations';
import { parseFiniteNumberInput } from '../../engine/numericValidation';
import { addDays, planBacklogRecovery } from '../../engine/scheduler';
import { exportStudyPdf } from '../../engine/pdfExport';
import type { OwnedRecoveryPreview } from '../../services/workspaceSession';
import type { RecoveryMode, StudyTask } from '../../types/study';

export const BacklogView: React.FC = () => {
  const {
    state,
    activePlanner,
    todayStr,
    transitionTaskStatus,
    rescheduleTask,
    applyBacklogRecovery,
  } = useStudy();

  const plannerId = activePlanner.id;
  const plannerTasks = state.tasks.filter((t) => t.plannerId === plannerId);
  const backlog = getBacklogTasks(plannerTasks, todayStr);
  const subjectsById = Object.fromEntries(state.subjects.map((s) => [s.id, s]));

  const [groupBy, setGroupBy] = useState<'subject' | 'priority'>('subject');
  const [recoveryMode, setRecoveryMode] = useState<RecoveryMode>('balanced');
  const [windowDaysInput, setWindowDaysInput] = useState<string>('14');
  const [windowError, setWindowError] = useState('');
  const [preview, setPreview] = useState<OwnedRecoveryPreview | null>(null);
  const [feedback, setFeedback] = useState('');

  // Skip / Reschedule controls
  const [skipTask, setSkipTask] = useState<StudyTask | null>(null);
  const [skipReason, setSkipReason] = useState('');
  const [moveTask, setMoveTask] = useState<StudyTask | null>(null);
  const [moveDate, setMoveDate] = useState(todayStr);

  const totalBacklogMinutes = backlog.reduce((s, t) => s + t.estimatedMinutes, 0);

  // Group backlog
  const groups = backlog.reduce<Record<string, StudyTask[]>>((acc, task) => {
    const key =
      groupBy === 'subject'
        ? subjectsById[task.subjectId || '']?.name || 'General'
        : task.priority.toUpperCase();
    if (!acc[key]) acc[key] = [];
    acc[key].push(task);
    return acc;
  }, {});

  const handleRunPreview = () => {
    setFeedback('');
    const windowRes = parseFiniteNumberInput(windowDaysInput, {
      label: 'Recovery window',
      min: 3,
      max: 60,
      integer: true,
    });
    if (!windowRes.ok) {
      setWindowError(windowRes.error);
      setPreview(null);
      return;
    }
    setWindowError('');
    const result = planBacklogRecovery({
      planner: activePlanner,
      tasks: state.tasks,
      todayStr,
      mode: recoveryMode,
      windowDays: windowRes.value,
    });
    setPreview({ plannerId, preview: result });
  };

  const visiblePreview = preview && preview.plannerId === plannerId ? preview : null;

  const handleApplyRecovery = () => {
    if (!visiblePreview) return;
    const applied = applyBacklogRecovery(visiblePreview, plannerId);
    if (!applied) {
      setFeedback('Could not apply recovery preview because one or more tasks no longer belong to this planner.');
      setPreview(null);
      return;
    }
    setFeedback(
      `Recovered ${visiblePreview.preview.recoveredTasks.length} task(s) into upcoming days without overloading capacity.`
    );
    setPreview(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Backlog &amp; Controlled Recovery
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Missed tasks are never silently deleted. Distribute overdue hours safely into spare future capacity.
          </p>
        </div>
        <button
          type="button"
          onClick={() => exportStudyPdf('backlog_report', state, plannerId, todayStr)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium self-start sm:self-auto"
        >
          <FileDown className="w-3.5 h-3.5" />
          Export Backlog PDF
        </button>
      </div>

      {/* Summary & Recovery Engine Controls */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Backlog Workload</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-red-600 dark:text-red-400 mt-0.5">
              {backlog.length} tasks · {formatMinutes(totalBacklogMinutes)}
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <select
              aria-label="Recovery mode"
              value={recoveryMode}
              onChange={(e) => setRecoveryMode(e.target.value as RecoveryMode)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium"
            >
              <option value="gentle">Gentle Recovery (30% spare cap)</option>
              <option value="balanced">Balanced Recovery (65% spare cap)</option>
              <option value="intensive">Intensive Recovery (95% spare cap)</option>
            </select>

            <input
              type="number"
              aria-label="Recovery window days"
              min={3}
              max={60}
              value={windowDaysInput}
              onChange={(e) => {
                setWindowDaysInput(e.target.value);
                if (windowError) setWindowError('');
              }}
              className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs font-mono"
            />
            <span className="text-xs text-slate-500">days</span>

            <button
              type="button"
              onClick={handleRunPreview}
              disabled={backlog.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Plan Recovery
            </button>
          </div>
        </div>

        {windowError && <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">{windowError}</p>}
        {feedback && <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">{feedback}</p>}

        {visiblePreview && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Recovery Plan Preview ({visiblePreview.preview.mode})
                </h3>
                <p className="text-xs text-slate-500">
                  Fits {visiblePreview.preview.recoveredTasks.length} task(s) · {visiblePreview.preview.unfitTasks.length} could not fit without exceeding capacity.
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPreview(null)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleApplyRecovery}
                  className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                >
                  Apply Recovery Dates
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {visiblePreview.preview.recoveredTasks.map((rec) => (
                <div key={rec.taskId} className="py-1.5 flex justify-between gap-2">
                  <span className="text-slate-800 dark:text-slate-200">{rec.title}</span>
                  <span className="font-mono text-slate-500 shrink-0">
                    {rec.fromDate} → {rec.toDate} ({formatMinutes(rec.estimatedMinutes)})
                  </span>
                </div>
              ))}
              {visiblePreview.preview.unfitTasks.map((t) => (
                <div key={t.id} className="py-1.5 flex justify-between gap-2 text-amber-700 dark:text-amber-400">
                  <span>Could not fit: {t.title}</span>
                  <span className="font-mono shrink-0">{formatMinutes(t.estimatedMinutes)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Group Toggle */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-slate-500">Group by:</span>
        <button
          type="button"
          onClick={() => setGroupBy('subject')}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium ${
            groupBy === 'subject'
              ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          Subject
        </button>
        <button
          type="button"
          onClick={() => setGroupBy('priority')}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium ${
            groupBy === 'priority'
              ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          Priority
        </button>
      </div>

      {/* Backlog Groups */}
      {backlog.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">
          Zero overdue backlog tasks for {activePlanner.name}.
        </div>
      ) : (
        <div className="space-y-4">
          {Object.entries(groups).map(([groupName, items]) => (
            <section
              key={groupName}
              className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden"
            >
              <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{groupName}</h3>
                <span className="font-mono text-xs tabular-nums text-slate-500">
                  {items.length} tasks · {formatMinutes(items.reduce((s, i) => s + i.estimatedMinutes, 0))}
                </span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((t) => (
                  <div key={t.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-slate-900 dark:text-white">{t.title}</p>
                      <p className="text-xs text-slate-500">
                        Missed on {t.date} · {t.priority} · {t.status} · {formatMinutes(t.estimatedMinutes)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setMoveTask(t);
                          setMoveDate(addDays(todayStr, 1));
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium"
                      >
                        <CalendarPlus className="w-3.5 h-3.5" />
                        Reschedule
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSkipTask(t);
                          setSkipReason('');
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-400"
                      >
                        <SkipForward className="w-3.5 h-3.5" />
                        Skip with Reason
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* History Log */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
          Task Audit &amp; Status History
        </h3>
        <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
          {state.taskHistory
            .filter((h) => h.plannerId === plannerId)
            .slice(0, 15)
            .map((h) => (
              <div key={h.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                <div>
                  <span className="font-medium text-slate-800 dark:text-slate-200">{h.taskTitle}</span>
                  <span className="text-slate-500 ml-2">
                    · {h.action} ({h.toStatus}) {h.reason ? `— ${h.reason}` : ''}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-slate-400 shrink-0">
                  {h.timestamp.slice(0, 16).replace('T', ' ')}
                </span>
              </div>
            ))}
        </div>
      </section>

      {/* Skip Reason Modal */}
      {skipTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">Skip Task with Reason</h3>
            <p className="text-xs text-slate-500">{skipTask.title}</p>
            <input
              type="text"
              value={skipReason}
              onChange={(e) => setSkipReason(e.target.value)}
              placeholder="Reason for skipping (preserved in history)"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSkipTask(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  transitionTaskStatus(skipTask.id, 'skipped', skipReason.trim() || 'Skipped from backlog');
                  setSkipTask(null);
                }}
                className="rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-amber-700"
              >
                Confirm Skip
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reschedule Modal */}
      {moveTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">Reschedule Backlog Task</h3>
            <p className="text-xs text-slate-500">{moveTask.title}</p>
            <input
              type="date"
              value={moveDate}
              onChange={(e) => setMoveDate(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveTask(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (moveDate) rescheduleTask(moveTask.id, moveDate, 'Manual backlog reschedule');
                  setMoveTask(null);
                }}
                className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Move Task
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
