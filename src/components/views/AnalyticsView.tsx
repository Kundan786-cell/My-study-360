import React from 'react';
import { FileDown } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useStudy } from '../../context/StudyContext';
import {
  calculateChapterCompletion,
  calculateTestAnalytics,
  computeDashboardMetrics,
  formatMinutes,
} from '../../engine/calculations';
import { addDays } from '../../engine/scheduler';
import { exportStudyPdf, type ReportType } from '../../engine/pdfExport';

const PDF_OPTIONS: Array<{ type: ReportType; label: string }> = [
  { type: 'daily_plan', label: 'Daily Study Plan' },
  { type: 'weekly_timetable', label: 'Weekly Timetable' },
  { type: 'monthly_timetable', label: 'Monthly Timetable' },
  { type: 'subject_syllabus', label: 'Subject-Wise Syllabus' },
  { type: 'chapter_progress', label: 'Chapter Progress' },
  { type: 'backlog_report', label: 'Backlog Report' },
  { type: 'test_performance', label: 'Test Performance Report' },
];

export const AnalyticsView: React.FC = () => {
  const { state, activePlanner, todayStr } = useStudy();
  const plannerId = activePlanner.id;
  const metrics = computeDashboardMetrics(state, plannerId, todayStr);

  const subjects = state.subjects.filter((s) => s.plannerId === plannerId);
  const chapters = state.chapters.filter((c) => c.plannerId === plannerId);
  const lectures = state.lectures.filter((l) => l.plannerId === plannerId);
  const practice = state.practiceRecords.filter((p) => p.plannerId === plannerId);
  const revisions = state.revisionRecords.filter((r) => r.plannerId === plannerId);
  const tests = state.tests
    .filter((t) => t.plannerId === plannerId)
    .sort((a, b) => a.testDate.localeCompare(b.testDate));

  const lecturePct =
    lectures.length > 0
      ? Math.round((lectures.filter((l) => l.status === 'completed').length / lectures.length) * 100)
      : 0;
  const practicePct =
    practice.length > 0
      ? Math.round((practice.filter((p) => p.status === 'completed').length / practice.length) * 100)
      : 0;
  const revisionPct =
    revisions.length > 0
      ? Math.round((revisions.filter((r) => r.status === 'completed').length / revisions.length) * 100)
      : 0;

  const subjectChartData = subjects.map((s) => {
    const chs = chapters.filter((c) => c.subjectId === s.id);
    const avg =
      chs.length > 0
        ? Math.round(
            chs.reduce((acc, c) => acc + calculateChapterCompletion(c, state.profile.chapterWeights), 0) /
              chs.length
          )
        : 0;
    return { name: s.name, Completion: avg };
  });

  const workloadChartData = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(todayStr, i - 3);
    const dayTasks = state.tasks.filter((t) => t.plannerId === plannerId && t.date === d);
    return {
      date: d.slice(5),
      Planned: Math.round((dayTasks.reduce((s, t) => s + t.estimatedMinutes, 0) / 60) * 10) / 10,
      Actual:
        Math.round(
          (dayTasks
            .filter((t) => t.status === 'completed')
            .reduce((s, t) => s + (t.actualMinutes || t.estimatedMinutes), 0) /
            60) *
            10
        ) / 10,
    };
  });

  const testChartData = tests
    .filter((t) => t.status === 'completed')
    .map((t) => {
      const stats = calculateTestAnalytics(t, tests);
      return {
        name: t.testDate.slice(5),
        Score: stats.scorePercent,
        Accuracy: stats.accuracyPercent,
      };
    });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
          Preparation Analytics &amp; PDF Reports
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Tasks completed, actual study time, weighted syllabus completion, and exam performance are tracked independently.
        </p>
      </div>

      {/* Distinct Dimensions Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500">1. Tasks Completed</p>
          <p className="text-2xl font-bold font-mono tabular-nums mt-1">
            {metrics.tasksCompletedCount} / {metrics.tasksTotalCount}
          </p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">{metrics.tasksCompletionRate}% rate</p>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500">2. Actual Study Time</p>
          <p className="text-2xl font-bold font-mono tabular-nums mt-1">
            {formatMinutes(metrics.actualStudyMinutes)}
          </p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">
            Planned: {formatMinutes(metrics.plannedStudyMinutes)}
          </p>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500">3. Estimated Syllabus Completion</p>
          <p className="text-2xl font-bold font-mono tabular-nums mt-1">
            {metrics.estimatedSyllabusCompletion}%
          </p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">
            Lectures {lecturePct}% · Practice {practicePct}% · Rev {revisionPct}%
          </p>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500">4. Exam Performance</p>
          <p className="text-2xl font-bold font-mono tabular-nums mt-1">
            {metrics.averageTestScorePercent !== null ? `${metrics.averageTestScorePercent}%` : '—'}
          </p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">
            Practice Accuracy: {metrics.practiceAccuracyPercent !== null ? `${metrics.practiceAccuracyPercent}%` : '—'}
          </p>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Planned vs Actual Study Workload (Hours)
          </h3>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={workloadChartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} unit="h" />
                <Tooltip />
                <Bar dataKey="Planned" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Actual" fill="#2563eb" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Subject Syllabus Completion (%)
          </h3>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={subjectChartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} unit="%" />
                <Tooltip />
                <Bar dataKey="Completion" fill="#0d9488" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      {/* Test Trend + Chapter Progress Table */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Test Score &amp; Accuracy Trend (%)
          </h3>
          {testChartData.length === 0 ? (
            <p className="text-sm text-slate-500 py-10 text-center">Complete at least one test to visualize performance trend.</p>
          ) : (
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={testChartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} unit="%" />
                  <Tooltip />
                  <Line type="monotone" dataKey="Score" stroke="#2563eb" strokeWidth={2.5} dot={{ r: 4 }} />
                  <Line type="monotone" dataKey="Accuracy" stroke="#16a34a" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        {/* A4 PDF Export Center (F15) */}
        <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              A4 PDF Export Center
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Generate printable A4 PDF reports for {activePlanner.name}.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {PDF_OPTIONS.map((opt) => (
              <button
                key={opt.type}
                type="button"
                onClick={() => exportStudyPdf(opt.type, state, plannerId, todayStr)}
                className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                <span>{opt.label}</span>
                <FileDown className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
