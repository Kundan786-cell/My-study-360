import React, { useState } from 'react';
import {
  CalendarPlus,
  Check,
  FileDown,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  Trash2,
} from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import { formatMinutes } from '../../engine/calculations';
import {
  parseFiniteNumberInput,
  sanitizeFiniteNonNegative,
  VIEW_NUMERIC_BOUNDS,
} from '../../engine/numericValidation';
import { addDays } from '../../engine/scheduler';
import { exportStudyPdf } from '../../engine/pdfExport';
import type { StudyTask, TaskPriorityLevel, TaskType } from '../../types/study';

export const TodayPlanView: React.FC = () => {
  // Strict F07 Rule: Opening Today's Plan NEVER mutates or auto-generates tasks!
  const {
    state,
    activePlanner,
    todayStr,
    addTask,
    updateTask,
    transitionTaskStatus,
    rescheduleTask,
    deleteTask,
  } = useStudy();

  const plannerId = activePlanner.id;
  const subjects = state.subjects.filter((s) => s.plannerId === plannerId);
  const chapters = state.chapters.filter((c) => c.plannerId === plannerId);
  const subjectsById = Object.fromEntries(subjects.map((s) => [s.id, s]));
  const chaptersById = Object.fromEntries(chapters.map((c) => [c.id, c]));

  const todayTasks = state.tasks
    .filter((t) => t.plannerId === plannerId && t.date === todayStr)
    .sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));

  const totalPlannedMin = todayTasks
    .filter((t) => t.status !== 'skipped')
    .reduce((s, t) => s + sanitizeFiniteNonNegative(t.estimatedMinutes, 0), 0);
  const completedMin = todayTasks
    .filter((t) => t.status === 'completed')
    .reduce(
      (s, t) =>
        s +
        (sanitizeFiniteNonNegative(t.actualMinutes, 0) ||
          sanitizeFiniteNonNegative(t.estimatedMinutes, 0)),
      0
    );
  const remainingMin = todayTasks
    .filter((t) => t.status === 'pending' || t.status === 'in_progress')
    .reduce((s, t) => s + sanitizeFiniteNonNegative(t.estimatedMinutes, 0), 0);
  const pendingCount = todayTasks.filter(
    (t) => t.status === 'pending' || t.status === 'in_progress'
  ).length;
  const completionPct =
    totalPlannedMin > 0 ? Math.min(100, Math.round((completedMin / totalPlannedMin) * 100)) : 0;

  // Manual Task Form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [title, setTitle] = useState('');
  const [taskType, setTaskType] = useState<TaskType>('custom');
  const [subjectId, setSubjectId] = useState(subjects[0]?.id || '');
  const [chapterId, setChapterId] = useState('');
  const [estimatedMinutesInput, setEstimatedMinutesInput] = useState('45');
  const [priority, setPriority] = useState<TaskPriorityLevel>('medium');
  const [formError, setFormError] = useState('');

  // Skip / Reschedule / Edit modal state
  const [skippingTask, setSkippingTask] = useState<StudyTask | null>(null);
  const [skipReason, setSkipReason] = useState('');
  const [rescheduleTarget, setRescheduleTarget] = useState<StudyTask | null>(null);
  const [newDate, setNewDate] = useState(addDays(todayStr, 1));
  const [editingTask, setEditingTask] = useState<StudyTask | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editMinutesInput, setEditMinutesInput] = useState('45');
  const [editError, setEditError] = useState('');

  const handleAddManualTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError('Please enter a task title.');
      return;
    }
    const minsRes = parseFiniteNumberInput(
      estimatedMinutesInput,
      VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes
    );
    if (!minsRes.ok) {
      setFormError(minsRes.error);
      return;
    }
    setFormError('');
    addTask({
      plannerId,
      subjectId: subjectId || undefined,
      chapterId: chapterId || undefined,
      date: todayStr,
      originalDate: todayStr,
      taskType,
      title: title.trim(),
      estimatedMinutes: minsRes.value,
      actualMinutes: 0,
      priority,
      sequence: todayTasks.length + 1,
      status: 'pending',
      isFixed: false,
      isManual: true,
    });
    setTitle('');
    setEstimatedMinutesInput('45');
    setShowAddForm(false);
  };

  const upcomingExams = state.examProfiles
    .filter((e) => e.plannerId === plannerId && e.status === 'active')
    .sort((a, b) => a.targetDate.localeCompare(b.targetDate));

  return (
    <div className="space-y-6">
      {/* Header & Primary Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Today&apos;s Study Plan — {todayStr}
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Daily target {formatMinutes(activePlanner.dailyCapacityMinutes)}
            {upcomingExams[0] ? ` · Next exam: ${upcomingExams[0].name} (${upcomingExams[0].targetDate})` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => exportStudyPdf('daily_plan', state, plannerId, todayStr)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <FileDown className="w-3.5 h-3.5" />
            Export PDF
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Manual Task
          </button>
        </div>
      </div>

      {/* Daily Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Total Planned</p>
          <p className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {formatMinutes(totalPlannedMin)}
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Completed</p>
          <p className="text-xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
            {formatMinutes(completedMin)}
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Remaining Workload</p>
          <p className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {formatMinutes(remainingMin)}
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Pending Tasks</p>
          <p className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {pendingCount}
          </p>
        </div>
        <div className="col-span-2 lg:col-span-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Completion</p>
          <p className="text-xl font-bold font-mono tabular-nums text-blue-600 dark:text-blue-400 mt-1">
            {completionPct}%
          </p>
        </div>
      </div>

      {/* Add Manual Task Form */}
      {showAddForm && (
        <form
          noValidate
          onSubmit={handleAddManualTask}
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Add Manual Study Task for Today
            </h3>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="text-xs text-slate-500 hover:text-slate-700"
            >
              Cancel
            </button>
          </div>
          {formError && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{formError}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="manual-task-title" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Task Title
              </label>
              <input
                id="manual-task-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., NCERT Solved Examples Review"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="manual-task-subject" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Subject
              </label>
              <select
                id="manual-task-subject"
                value={subjectId}
                onChange={(e) => {
                  setSubjectId(e.target.value);
                  setChapterId('');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="">General</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="manual-task-type" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Task Type
              </label>
              <select
                id="manual-task-type"
                value={taskType}
                onChange={(e) => setTaskType(e.target.value as TaskType)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="custom">Custom</option>
                <option value="lecture">Lecture</option>
                <option value="notes">Notes</option>
                <option value="practice">Practice / DPP</option>
                <option value="pyq">PYQ</option>
                <option value="revision">Revision</option>
                <option value="review">Daily Review</option>
              </select>
            </div>
            <div>
              <label htmlFor="manual-task-mins" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Minutes
              </label>
              <input
                id="manual-task-mins"
                type="number"
                min={VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes.min}
                max={VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes.max}
                value={estimatedMinutesInput}
                onChange={(e) => {
                  setEstimatedMinutesInput(e.target.value);
                  if (formError) setFormError('');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label htmlFor="manual-task-chapter" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Chapter (Optional)
              </label>
              <select
                id="manual-task-chapter"
                value={chapterId}
                onChange={(e) => setChapterId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="">None</option>
                {chapters
                  .filter((c) => !subjectId || c.subjectId === subjectId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label htmlFor="manual-task-priority" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Priority
              </label>
              <select
                id="manual-task-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriorityLevel)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="urgent">Urgent</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Save Task
            </button>
          </div>
        </form>
      )}

      {/* Task Queue */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Scheduled Sequence ({todayTasks.length})
          </h3>
          {totalPlannedMin > activePlanner.dailyCapacityMinutes && (
            <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
              Exceeds daily capacity by {formatMinutes(totalPlannedMin - activePlanner.dailyCapacityMinutes)}
            </span>
          )}
        </div>

        {todayTasks.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No tasks scheduled for today. Add a manual task or generate a study plan in My Planners.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {todayTasks.map((task) => {
              const sub = task.subjectId ? subjectsById[task.subjectId] : undefined;
              const ch = task.chapterId ? chaptersById[task.chapterId] : undefined;
              const isDone = task.status === 'completed';
              const isInProgress = task.status === 'in_progress';
              const isSkipped = task.status === 'skipped';

              return (
                <div
                  key={task.id}
                  className="p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs tabular-nums text-slate-400">
                        #{task.sequence}
                      </span>
                      <span
                        className={`text-sm font-medium ${
                          isDone || isSkipped
                            ? 'line-through text-slate-400 dark:text-slate-500'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {task.title}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {sub?.name || 'General'}
                      {ch ? ` · ${ch.title}` : ''} · {task.taskType} · {task.priority} ·{' '}
                      <span
                        className={
                          isDone
                            ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                            : isInProgress
                            ? 'text-blue-600 dark:text-blue-400 font-medium'
                            : isSkipped
                            ? 'text-amber-600 dark:text-amber-400 font-medium'
                            : ''
                        }
                      >
                        {task.status.replace('_', ' ')}
                      </span>
                      {task.skipReason ? ` (${task.skipReason})` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap shrink-0">
                    <span className="font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 mr-1">
                      {formatMinutes(task.estimatedMinutes)}
                    </span>

                    {!isDone && !isSkipped && (
                      <button
                        type="button"
                        onClick={() =>
                          transitionTaskStatus(task.id, isInProgress ? 'pending' : 'in_progress')
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        {isInProgress ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        {isInProgress ? 'Pause' : 'Start'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        transitionTaskStatus(task.id, isDone ? 'pending' : 'completed')
                      }
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                        isDone
                          ? 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                          : 'bg-emerald-600 text-white hover:bg-emerald-700'
                      }`}
                    >
                      {isDone ? <RotateCcw className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
                      {isDone ? 'Undo' : 'Complete'}
                    </button>

                    {!isDone && !isSkipped && (
                      <button
                        type="button"
                        onClick={() => {
                          setSkippingTask(task);
                          setSkipReason('');
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <SkipForward className="w-3.5 h-3.5" />
                        Skip
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setRescheduleTarget(task);
                        setNewDate(addDays(todayStr, 1));
                      }}
                      aria-label={`Reschedule "${task.title}"`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <CalendarPlus className="w-3.5 h-3.5" />
                      Move
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setEditingTask(task);
                        setEditTitle(task.title);
                        setEditMinutesInput(String(task.estimatedMinutes));
                        setEditError('');
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Edit
                    </button>

                    <button
                      type="button"
                      onClick={() => deleteTask(task.id)}
                      aria-label={`Delete "${task.title}"`}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Skip Reason Modal */}
      {skippingTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Skip Task with Reason
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">{skippingTask.title}</p>
            <div>
              <label htmlFor="skip-reason-input" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Reason (preserved in history)
              </label>
              <input
                id="skip-reason-input"
                type="text"
                value={skipReason}
                onChange={(e) => setSkipReason(e.target.value)}
                placeholder="e.g., Covered in coaching class today"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSkippingTask(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  transitionTaskStatus(skippingTask.id, 'skipped', skipReason.trim() || 'Skipped by student');
                  setSkippingTask(null);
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
      {rescheduleTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Reschedule Task
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">{rescheduleTarget.title}</p>
            <div>
              <label htmlFor="reschedule-date-input" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                New Date
              </label>
              <input
                id="reschedule-date-input"
                type="date"
                value={newDate}
                onChange={(e) => setNewDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRescheduleTarget(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (newDate) {
                    rescheduleTask(rescheduleTarget.id, newDate);
                  }
                  setRescheduleTarget(null);
                }}
                className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Move Task
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Task Modal */}
      {editingTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">Edit Task</h3>
            {editError && (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                {editError}
              </p>
            )}
            <div className="space-y-3">
              <div>
                <label htmlFor="edit-task-title" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Title
                </label>
                <input
                  id="edit-task-title"
                  type="text"
                  value={editTitle}
                  onChange={(e) => {
                    setEditTitle(e.target.value);
                    if (editError) setEditError('');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="edit-task-mins" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Estimated Minutes
                </label>
                <input
                  id="edit-task-mins"
                  type="number"
                  min={VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes.min}
                  max={VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes.max}
                  value={editMinutesInput}
                  onChange={(e) => {
                    setEditMinutesInput(e.target.value);
                    if (editError) setEditError('');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingTask(null);
                  setEditError('');
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!editTitle.trim()) {
                    setEditError('Please enter a task title.');
                    return;
                  }
                  const minsRes = parseFiniteNumberInput(
                    editMinutesInput,
                    VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes
                  );
                  if (!minsRes.ok) {
                    setEditError(minsRes.error);
                    return;
                  }
                  updateTask(editingTask.id, {
                    title: editTitle.trim(),
                    estimatedMinutes: minsRes.value,
                    isManual: true,
                  });
                  setEditError('');
                  setEditingTask(null);
                }}
                className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
