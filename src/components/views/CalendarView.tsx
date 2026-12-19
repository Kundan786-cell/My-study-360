import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, FileDown } from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import { formatMinutes } from '../../engine/calculations';
import { addDays } from '../../engine/scheduler';
import { exportStudyPdf } from '../../engine/pdfExport';
import { reconcileCalendarFilterState } from '../../services/workspaceSession';
import type { StudyTask } from '../../types/study';

type CalendarMode = 'daily' | 'weekly' | 'monthly';

export const CalendarView: React.FC = () => {
  const { state, activePlanner, todayStr, rescheduleTask } = useStudy();
  const [viewMode, setViewMode] = useState<CalendarMode>('weekly');
  const [focusDate, setFocusDate] = useState<string>(todayStr);
  const [plannerFilter, setPlannerFilter] = useState<string>(activePlanner.id);
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [selectedTask, setSelectedTask] = useState<StudyTask | null>(null);
  const [moveDate, setMoveDate] = useState<string>(todayStr);
  const prevActivePlannerIdRef = useRef<string>(activePlanner.id);

  useEffect(() => {
    const current = {
      activePlannerId: prevActivePlannerIdRef.current,
      plannerFilter,
      subjectFilter,
      selectedTask,
      viewMode,
      focusDate,
    };
    const next = reconcileCalendarFilterState(current, {
      nextActivePlannerId: activePlanner.id,
      planners: state.planners,
      subjects: state.subjects,
    });
    prevActivePlannerIdRef.current = next.activePlannerId;
    if (next === current) return;
    if (next.plannerFilter !== plannerFilter) {
      setPlannerFilter(next.plannerFilter);
    }
    if (next.subjectFilter !== subjectFilter) {
      setSubjectFilter(next.subjectFilter);
    }
    if (next.selectedTask !== selectedTask) {
      setSelectedTask(next.selectedTask);
    }
  }, [
    activePlanner.id,
    plannerFilter,
    subjectFilter,
    selectedTask,
    viewMode,
    focusDate,
    state.planners,
    state.subjects,
  ]);

  const selectedPlannerObj =
    state.planners.find((p) => p.id === plannerFilter) || activePlanner;
  const dailyCapacity = selectedPlannerObj.dailyCapacityMinutes;
  const holidaySet = new Set(selectedPlannerObj.holidays || []);

  const subjects = state.subjects.filter((s) =>
    plannerFilter === 'all' ? true : s.plannerId === plannerFilter
  );
  const subjectsById = Object.fromEntries(state.subjects.map((s) => [s.id, s]));

  const filteredTasks = useMemo(() => {
    return state.tasks.filter((t) => {
      if (plannerFilter !== 'all' && t.plannerId !== plannerFilter) return false;
      if (subjectFilter !== 'all' && t.subjectId !== subjectFilter) return false;
      return true;
    });
  }, [state.tasks, plannerFilter, subjectFilter]);

  const examDateMap = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const ex of state.examProfiles) {
      if (plannerFilter !== 'all' && ex.plannerId !== plannerFilter) continue;
      if (!map[ex.targetDate]) map[ex.targetDate] = [];
      map[ex.targetDate].push(ex.name);
    }
    return map;
  }, [state.examProfiles, plannerFilter]);

  const dateRange = useMemo(() => {
    if (viewMode === 'daily') return [focusDate];
    if (viewMode === 'weekly') {
      return Array.from({ length: 7 }, (_, i) => addDays(focusDate, i));
    }
    const [y, m] = focusDate.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const prefix = `${y}-${String(m).padStart(2, '0')}`;
    return Array.from({ length: daysInMonth }, (_, i) => `${prefix}-${String(i + 1).padStart(2, '0')}`);
  }, [viewMode, focusDate]);

  const shiftFocus = (dir: -1 | 1) => {
    if (viewMode === 'daily') setFocusDate((d) => addDays(d, dir));
    else if (viewMode === 'weekly') setFocusDate((d) => addDays(d, dir * 7));
    else {
      const [y, m] = focusDate.split('-').map(Number);
      const next = new Date(Date.UTC(y, m - 1 + dir, 1));
      setFocusDate(next.toISOString().slice(0, 10));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Study Calendar
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Inspect daily, weekly, and monthly workload. Overloaded days are flagged automatically.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
            {(['daily', 'weekly', 'monthly'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors ${
                  viewMode === m
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() =>
              exportStudyPdf(
                viewMode === 'monthly' ? 'monthly_timetable' : 'weekly_timetable',
                state,
                selectedPlannerObj.id,
                focusDate
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium"
          >
            <FileDown className="w-3.5 h-3.5" />
            Export PDF
          </button>
        </div>
      </div>

      {/* Filters & Navigation */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => shiftFocus(-1)}
            aria-label="Previous period"
            className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setFocusDate(todayStr)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => shiftFocus(1)}
            aria-label="Next period"
            className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <span className="ml-2 font-mono text-sm font-medium text-slate-800 dark:text-slate-200">
            {viewMode === 'monthly' ? focusDate.slice(0, 7) : focusDate}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            aria-label="Filter by planner"
            value={plannerFilter}
            onChange={(e) => {
              setPlannerFilter(e.target.value);
              setSubjectFilter('all');
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-medium"
          >
            <option value="all">All Planners</option>
            {state.planners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by subject"
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-medium"
          >
            <option value="all">All Subjects</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Calendar Grid */}
      <div
        className={`grid gap-3 ${
          viewMode === 'daily'
            ? 'grid-cols-1'
            : viewMode === 'weekly'
            ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-7'
            : 'grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7'
        }`}
      >
        {dateRange.map((d) => {
          const dayTasks = filteredTasks
            .filter((t) => t.date === d)
            .sort((a, b) => a.sequence - b.sequence);
          const totalMin = dayTasks
            .filter((t) => t.status !== 'skipped')
            .reduce((s, t) => s + t.estimatedMinutes, 0);
          const isOverloaded = totalMin > dailyCapacity;
          const isHoliday = holidaySet.has(d);
          const examsOnDay = examDateMap[d] || [];
          const isToday = d === todayStr;

          return (
            <div
              key={d}
              className={`rounded-xl bg-white dark:bg-slate-900 border p-3.5 space-y-2.5 min-h-[140px] flex flex-col ${
                isOverloaded
                  ? 'border-red-300 dark:border-red-800'
                  : isToday
                  ? 'border-blue-600 dark:border-blue-500'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                  {viewMode === 'monthly' ? d.slice(8) : d.slice(5)}
                  {isToday ? ' · Today' : ''}
                </span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    isOverloaded
                      ? 'text-red-600 dark:text-red-400 font-semibold'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {formatMinutes(totalMin)}
                </span>
              </div>

              {isOverloaded && (
                <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
                  Overloaded (&gt;{formatMinutes(dailyCapacity)})
                </p>
              )}

              {isHoliday && (
                <p className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  Planned Holiday / Break
                </p>
              )}

              {examsOnDay.map((exName, idx) => (
                <p key={idx} className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                  Exam: {exName}
                </p>
              ))}

              <div className="space-y-1.5 flex-1">
                {dayTasks.length === 0 ? (
                  <p className="text-[11px] text-slate-400 dark:text-slate-600">No items</p>
                ) : (
                  dayTasks.map((t) => {
                    const sub = t.subjectId ? subjectsById[t.subjectId] : undefined;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          setSelectedTask(t);
                          setMoveDate(t.date);
                        }}
                        className="w-full text-left rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2 hover:border-blue-500 transition-colors"
                      >
                        <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {t.title}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {sub?.name || 'General'} · {t.taskType} · {formatMinutes(t.estimatedMinutes)}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Task Detail & Move Modal */}
      {selectedTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-start gap-2.5">
              <CalendarDays className="w-5 h-5 text-blue-600 mt-0.5" />
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  {selectedTask.title}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedTask.taskType} · {selectedTask.priority} · {selectedTask.status} ·{' '}
                  {formatMinutes(selectedTask.estimatedMinutes)}
                </p>
              </div>
            </div>

            <div>
              <label htmlFor="cal-move-date" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Move Task to Another Date
              </label>
              <input
                id="cal-move-date"
                type="date"
                value={moveDate}
                onChange={(e) => setMoveDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSelectedTask(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  if (moveDate) {
                    rescheduleTask(selectedTask.id, moveDate, 'Moved via Calendar');
                  }
                  setSelectedTask(null);
                }}
                className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Save New Date
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
