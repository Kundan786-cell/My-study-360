import React from 'react';
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileDown,
  RotateCcw,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useStudy } from '../../context/StudyContext';
import {
  calculateChapterCompletion,
  computeDashboardMetrics,
  formatMinutes,
} from '../../engine/calculations';
import { addDays, diffDays } from '../../engine/scheduler';
import { exportStudyPdf } from '../../engine/pdfExport';
import type { NavSection } from '../../types/study';

interface DashboardViewProps {
  onNavigate: (section: NavSection) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({ onNavigate }) => {
  const { state, activePlanner, todayStr, transitionTaskStatus } = useStudy();
  const plannerId = activePlanner.id;

  const metrics = computeDashboardMetrics(state, plannerId, todayStr);
  const todayTasks = state.tasks
    .filter((t) => t.plannerId === plannerId && t.date === todayStr)
    .sort((a, b) => a.sequence - b.sequence);
  const subjectsById = Object.fromEntries(state.subjects.map((s) => [s.id, s]));

  const upcomingExams = state.examProfiles
    .filter((e) => e.plannerId === plannerId && e.status === 'active')
    .sort((a, b) => a.targetDate.localeCompare(b.targetDate));

  const plannerSubjects = state.subjects.filter((s) => s.plannerId === plannerId);

  const weeklyData = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(todayStr, i - 3);
    const dayTasks = state.tasks.filter((t) => t.plannerId === plannerId && t.date === d);
    const plannedH = Math.round((dayTasks.reduce((s, t) => s + t.estimatedMinutes, 0) / 60) * 10) / 10;
    const actualH =
      Math.round(
        (dayTasks
          .filter((t) => t.status === 'completed')
          .reduce((s, t) => s + (t.actualMinutes || t.estimatedMinutes), 0) /
          60) *
          10
      ) / 10;
    return {
      day: d.slice(5),
      Planned: plannedH,
      Actual: actualH,
    };
  });

  const dueRevisions = state.revisionRecords.filter(
    (r) => r.plannerId === plannerId && r.status !== 'completed' && r.dueDate <= todayStr
  );

  return (
    <div className="space-y-6">
      {/* Context Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            {activePlanner.name}
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            {todayStr} · Daily capacity {formatMinutes(activePlanner.dailyCapacityMinutes)} · Mode:{' '}
            {activePlanner.schedulingMode.replace('_', ' ')}
            {activePlanner.status === 'paused' ? ' · Planner Paused' : ''}
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => exportStudyPdf('daily_plan', state, plannerId, todayStr)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <FileDown className="w-3.5 h-3.5" />
            Export Today PDF
          </button>
          <button
            type="button"
            onClick={() => onNavigate('today')}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 transition-colors"
          >
            Open Today&apos;s Plan
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Four Distinct Metric Dimensions (F13 Analytics Rule) */}
      <section aria-label="Distinct preparation metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 space-y-1">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Tasks Completed</p>
          <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {metrics.tasksCompletedCount} / {metrics.tasksTotalCount}
          </p>
          <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {metrics.tasksCompletionRate}% completion rate
          </p>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 space-y-1">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Actual Study Time</p>
          <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {formatMinutes(metrics.actualStudyMinutes)}
          </p>
          <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            vs {formatMinutes(metrics.plannedStudyMinutes)} planned
          </p>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 space-y-1">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Syllabus Progress</p>
          <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {metrics.estimatedSyllabusCompletion}%
          </p>
          <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
            Weighted: lectures, DPP, PYQ &amp; rev
          </p>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 space-y-1">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Exam Performance</p>
          <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {metrics.averageTestScorePercent !== null ? `${metrics.averageTestScorePercent}%` : 'No tests yet'}
          </p>
          <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {metrics.practiceAccuracyPercent !== null
              ? `Practice accuracy ${metrics.practiceAccuracyPercent}%`
              : 'Log a DPP/PYQ session'}
          </p>
        </div>
      </section>

      {/* Main Split: Today's Tasks + Deadlines & Backlog */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Today's Execution List */}
        <section className="lg:col-span-7 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Today&apos;s Scheduled Tasks
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {todayTasks.filter((t) => t.status === 'completed').length} of {todayTasks.length} done ·{' '}
                {formatMinutes(todayTasks.reduce((s, t) => s + t.estimatedMinutes, 0))} planned
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('today')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              Manage all
            </button>
          </div>

          {todayTasks.length === 0 ? (
            <div className="py-8 text-center space-y-3 border-t border-slate-100 dark:border-slate-800">
              <p className="text-sm text-slate-500 dark:text-slate-400">
                No tasks scheduled for {todayStr} in {activePlanner.name}.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('planners')}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Generate Study Plan
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {todayTasks.map((task) => {
                const sub = task.subjectId ? subjectsById[task.subjectId] : undefined;
                const isDone = task.status === 'completed';
                return (
                  <div key={task.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          transitionTaskStatus(task.id, isDone ? 'pending' : 'completed')
                        }
                        aria-label={isDone ? `Mark "${task.title}" pending` : `Mark "${task.title}" complete`}
                        className={`mt-0.5 w-5 h-5 rounded border flex items-center justify-center shrink-0 transition-colors ${
                          isDone
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'border-slate-300 dark:border-slate-600 hover:border-blue-600'
                        }`}
                      >
                        {isDone && <CheckCircle2 className="w-3.5 h-3.5" />}
                      </button>
                      <div className="min-w-0">
                        <p
                          className={`text-sm font-medium truncate ${
                            isDone
                              ? 'line-through text-slate-400 dark:text-slate-500'
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {task.title}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {sub?.name || 'General'} · {task.taskType} · {task.priority} · {task.status.replace('_', ' ')}
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                      {formatMinutes(task.estimatedMinutes)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right Column: Backlog, Revisions & Upcoming Exams */}
        <div className="lg:col-span-5 space-y-6">
          {/* Backlog & Revision Alerts */}
          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Recovery &amp; Revision Queue
            </h3>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              <div className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <RotateCcw className={`w-4 h-4 ${metrics.backlogCount > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600'}`} />
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Backlog Workload
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      {metrics.backlogCount} overdue {metrics.backlogCount === 1 ? 'task' : 'tasks'} · {formatMinutes(metrics.backlogMinutes)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('backlog')}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                >
                  Recover
                </button>
              </div>

              <div className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Revisions Due Today or Overdue
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      {dueRevisions.length} chapter revision {dueRevisions.length === 1 ? 'cycle' : 'cycles'} waiting
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('revision')}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                >
                  Review
                </button>
              </div>
            </div>
          </section>

          {/* Upcoming Exam Deadlines */}
          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Upcoming Examinations
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('planners')}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                Edit targets
              </button>
            </div>
            {upcomingExams.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                No exam deadlines configured for this planner yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {upcomingExams.map((exam) => {
                  const daysLeft = diffDays(todayStr, exam.targetDate);
                  return (
                    <div key={exam.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <CalendarClock className="w-4 h-4 text-slate-400 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                            {exam.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {exam.category} · {exam.targetDate} {exam.targetScore ? `· Target ${exam.targetScore}` : ''}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`font-mono text-xs tabular-nums font-semibold shrink-0 ${
                          daysLeft <= 14
                            ? 'text-red-600 dark:text-red-400'
                            : daysLeft <= 45
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {daysLeft >= 0 ? `${daysLeft}d left` : 'Passed'}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Bottom Row: Weekly Study Hours Chart + Subject Syllabus Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Planned vs Actual Study Hours (7-Day Window)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Hours scheduled compared to completed task duration
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('analytics')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Full analytics
            </button>
          </div>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={weeklyData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} unit="h" />
                <Tooltip />
                <Bar dataKey="Planned" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Actual" fill="#2563eb" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="lg:col-span-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Subject Syllabus Progress
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('subjects')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              All subjects
            </button>
          </div>

          {plannerSubjects.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">No subjects added yet.</p>
          ) : (
            <div className="space-y-3.5">
              {plannerSubjects.map((sub) => {
                const subChapters = state.chapters.filter((c) => c.subjectId === sub.id);
                const pct =
                  subChapters.length > 0
                    ? Math.round(
                        subChapters.reduce(
                          (acc, ch) => acc + calculateChapterCompletion(ch, state.profile.chapterWeights),
                          0
                        ) / subChapters.length
                      )
                    : 0;
                return (
                  <div key={sub.id} className="space-y-1.5">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {sub.name}
                      </span>
                      <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        {pct}% · {subChapters.length} {subChapters.length === 1 ? 'chapter' : 'chapters'}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${pct}%`, backgroundColor: sub.color || '#2563EB' }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
