import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  Plus,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import { formatMinutes } from '../../engine/calculations';
import { parseFiniteNumberInput } from '../../engine/numericValidation';
import { generateStudyPlan } from '../../engine/scheduler';
import {
  reconcilePlannerDraftStateOnPlannerChange,
  validateScheduleDraftAcceptance,
  type PlannerDraftControlState,
} from '../../services/workspaceSession';
import type { ExamCategory, SchedulingMode, UnscheduledTaskReason } from '../../types/study';

function formatUnscheduledReasonLabel(reason: UnscheduledTaskReason): string {
  switch (reason) {
    case 'missing_prerequisite':
      return 'Missing prerequisite chapter';
    case 'self_dependency':
      return 'Self-referencing prerequisite';
    case 'circular_prerequisite':
      return 'Circular dependency cycle';
    case 'prerequisite_outside_horizon':
      return 'Prerequisite scheduled outside horizon';
    case 'prerequisite_unavailable':
      return 'Prerequisite incomplete with no tasks';
    case 'prerequisite_unscheduled':
      return 'Blocked by unscheduled prerequisite';
    case 'invalid_duration':
      return 'Invalid duration (0 min)';
    case 'no_effective_capacity':
      return 'No effective daily capacity';
    case 'capacity':
    default:
      return 'Insufficient capacity in window';
  }
}

export const PlannersView: React.FC = () => {
  const {
    state,
    activePlanner,
    todayStr,
    switchPlanner,
    createPlanner,
    updatePlanner,
    setPrimaryPlanner,
    deletePlanner,
    addExamProfile,
    deleteExamProfile,
    applyGeneratedSchedule,
  } = useStudy();

  // Create Planner Form
  const [showNewPlanner, setShowNewPlanner] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newCapacityHoursInput, setNewCapacityHoursInput] = useState('4');
  const [newMode, setNewMode] = useState<SchedulingMode>('balanced');
  const [plannerErr, setPlannerErr] = useState('');

  // Rename / Delete Confirm
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingPlannerId, setEditingPlannerId] = useState<string | null>(null);
  const [editPlannerName, setEditPlannerName] = useState('');

  // Exam Profile Form
  const [showNewExam, setShowNewExam] = useState(false);
  const [examName, setExamName] = useState('');
  const [examCategory, setExamCategory] = useState<ExamCategory>('Entrance');
  const [examType, setExamType] = useState('JEE Main');
  const [examDate, setExamDate] = useState('2027-01-22');
  const [examTargetScore, setExamTargetScore] = useState('');

  // Study Plan Generator Controls (F06)
  const [draftControls, setDraftControls] = useState<PlannerDraftControlState>(() => ({
    activePlannerId: activePlanner.id,
    genMode: activePlanner.schedulingMode,
    genCapacityMin: activePlanner.dailyCapacityMinutes,
    draftPlan: null,
    planActivatedMsg: '',
    draftError: '',
  }));
  const [genCapacityInput, setGenCapacityInput] = useState<string>(() =>
    String(activePlanner.dailyCapacityMinutes)
  );
  const [genHorizonInput, setGenHorizonInput] = useState<string>('14');
  const prevPlannerIdRef = React.useRef<string>(activePlanner.id);
  const [holidayInput, setHolidayInput] = useState('');
  const [preserveManual, setPreserveManual] = useState(true);
  const [allowPrereqOverride, setAllowPrereqOverride] = useState(false);

  useEffect(() => {
    setDraftControls((prev) => reconcilePlannerDraftStateOnPlannerChange(prev, activePlanner));
    if (prevPlannerIdRef.current !== activePlanner.id) {
      prevPlannerIdRef.current = activePlanner.id;
      setGenCapacityInput(String(activePlanner.dailyCapacityMinutes));
    }
  }, [activePlanner]);

  const handleCreatePlanner = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      setPlannerErr('Planner name is required.');
      return;
    }
    const hoursRes = parseFiniteNumberInput(newCapacityHoursInput, {
      label: 'Daily Capacity (Hours)',
      min: 0.5,
      max: 24,
    });
    if (!hoursRes.ok) {
      setPlannerErr(hoursRes.error);
      return;
    }
    setPlannerErr('');
    createPlanner({
      name: newName.trim(),
      description: newDesc.trim() || 'Custom academic preparation planner.',
      dailyCapacityMinutes: Math.round(hoursRes.value * 60),
      schedulingMode: newMode,
    });
    setNewName('');
    setNewDesc('');
    setNewCapacityHoursInput('4');
    setShowNewPlanner(false);
  };

  const handleGenerateDraft = () => {
    const targetPlanner = activePlanner;
    if (!targetPlanner?.id || !state.planners.some((p) => p.id === targetPlanner.id)) {
      setDraftControls((prev) => ({
        ...prev,
        draftPlan: null,
        planActivatedMsg: '',
        draftError: 'This planner is no longer available. Please select an existing planner and try again.',
      }));
      return;
    }
    const capRes = parseFiniteNumberInput(genCapacityInput, {
      label: 'Daily Capacity (Minutes)',
      min: 30,
      max: 1440,
      integer: true,
    });
    if (!capRes.ok) {
      setDraftControls((prev) => ({
        ...prev,
        draftPlan: null,
        planActivatedMsg: '',
        draftError: capRes.error,
      }));
      return;
    }
    const horizonRes = parseFiniteNumberInput(genHorizonInput, {
      label: 'Planning Window (Days)',
      min: 3,
      max: 90,
      integer: true,
    });
    if (!horizonRes.ok) {
      setDraftControls((prev) => ({
        ...prev,
        draftPlan: null,
        planActivatedMsg: '',
        draftError: horizonRes.error,
      }));
      return;
    }

    const plannerForGen = {
      ...targetPlanner,
      schedulingMode: draftControls.genMode,
      dailyCapacityMinutes: capRes.value,
    };
    const output = generateStudyPlan({
      planner: plannerForGen,
      exams: state.examProfiles,
      subjects: state.subjects.filter((s) => s.plannerId === targetPlanner.id),
      chapters: state.chapters.filter((c) => c.plannerId === targetPlanner.id),
      lectures: state.lectures.filter((l) => l.plannerId === targetPlanner.id),
      existingTasks: state.tasks,
      revisionRecords: state.revisionRecords,
      startDate: todayStr,
      horizonDays: horizonRes.value,
      preserveManual,
      allowPrerequisiteOverride: allowPrereqOverride,
    });
    setDraftControls((prev) => ({
      ...prev,
      genCapacityMin: capRes.value,
      draftPlan: { plannerId: targetPlanner.id, output },
      planActivatedMsg: '',
      draftError: '',
    }));
  };

  const handleAcceptDraft = () => {
    const capRes = parseFiniteNumberInput(genCapacityInput, {
      label: 'Daily Capacity (Minutes)',
      min: 30,
      max: 1440,
      integer: true,
    });
    if (!capRes.ok) {
      setDraftControls((prev) => ({
        ...prev,
        planActivatedMsg: '',
        draftError: capRes.error,
      }));
      return;
    }
    const validation = validateScheduleDraftAcceptance({
      draft: draftControls.draftPlan,
      activePlannerId: activePlanner.id,
      planners: state.planners,
    });
    if (!validation.ok) {
      setDraftControls((prev) => ({
        ...prev,
        draftPlan: null,
        planActivatedMsg: '',
        draftError: validation.error,
      }));
      return;
    }
    const acceptedDraft = draftControls.draftPlan!;
    updatePlanner(validation.plannerId, {
      schedulingMode: draftControls.genMode,
      dailyCapacityMinutes: capRes.value,
    });
    applyGeneratedSchedule(validation.plannerId, acceptedDraft.output.tasks);
    setDraftControls((prev) => ({
      ...prev,
      genCapacityMin: capRes.value,
      draftPlan: null,
      planActivatedMsg: `Plan activated for ${activePlanner.name}. Today's Plan and Calendar updated.`,
      draftError: '',
    }));
  };

  const visibleDraft =
    draftControls.draftPlan && draftControls.draftPlan.plannerId === activePlanner.id
      ? draftControls.draftPlan
      : null;

  const activeExams = state.examProfiles.filter((e) => e.plannerId === activePlanner.id);

  return (
    <div className="space-y-8">
      {/* Section 1: Multi-Planner Manager (F02) */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
              My Planners
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Manage independent study planners. Pausing or modifying one planner never affects another.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowNewPlanner((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" />
            New Planner
          </button>
        </div>

        {showNewPlanner && (
          <form
            onSubmit={handleCreatePlanner}
            className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Create Independent Planner</h3>
            {plannerErr && <p className="text-xs text-red-600 dark:text-red-400">{plannerErr}</p>}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="new-planner-name" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Planner Name
                </label>
                <input
                  id="new-planner-name"
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g., NEET Preparation 2027"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="new-planner-desc" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Description
                </label>
                <input
                  id="new-planner-desc"
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Target subjects or goal"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="new-planner-hours" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Daily Capacity (Hours)
                </label>
                <input
                  id="new-planner-hours"
                  type="number"
                  min={0.5}
                  max={24}
                  step={0.5}
                  value={newCapacityHoursInput}
                  onChange={(e) => setNewCapacityHoursInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label htmlFor="new-planner-mode" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Scheduling Mode
                </label>
                <select
                  id="new-planner-mode"
                  value={newMode}
                  onChange={(e) => setNewMode(e.target.value as SchedulingMode)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="balanced">Balanced Mode</option>
                  <option value="deadline">Deadline Mode</option>
                  <option value="backlog_recovery">Backlog Recovery Mode</option>
                  <option value="revision">Revision Mode</option>
                  <option value="custom">Custom Mode</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewPlanner(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Create Planner
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {state.planners.map((planner) => {
            const isSelected = planner.id === activePlanner.id;
            const subCount = state.subjects.filter((s) => s.plannerId === planner.id).length;
            const taskCount = state.tasks.filter((t) => t.plannerId === planner.id).length;
            return (
              <div
                key={planner.id}
                className={`rounded-xl bg-white dark:bg-slate-900 border p-5 space-y-3 ${
                  isSelected
                    ? 'border-blue-600 dark:border-blue-500'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    {editingPlannerId === planner.id ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={editPlannerName}
                          onChange={(e) => setEditPlannerName(e.target.value)}
                          className="rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-sm bg-white dark:bg-slate-950"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (editPlannerName.trim()) {
                              updatePlanner(planner.id, { name: editPlannerName.trim() });
                            }
                            setEditingPlannerId(null);
                          }}
                          className="text-xs font-medium text-blue-600"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <h3 className="text-base font-semibold text-slate-900 dark:text-white truncate">
                        {planner.name}
                      </h3>
                    )}
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {planner.status} · {planner.isPrimary ? 'Primary' : 'Secondary'} ·{' '}
                      {formatMinutes(planner.dailyCapacityMinutes)}/day · {subCount} subjects · {taskCount} tasks
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (planner.id !== activePlanner.id) {
                        switchPlanner(planner.id);
                      }
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium shrink-0 ${
                      isSelected
                        ? 'bg-blue-600 text-white'
                        : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {isSelected ? 'Active' : 'Switch'}
                  </button>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-400">{planner.description}</p>

                <div className="flex items-center gap-2 flex-wrap pt-2 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPlannerId(planner.id);
                      setEditPlannerName(planner.name);
                    }}
                    className="text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Rename
                  </button>
                  {!planner.isPrimary && (
                    <button
                      type="button"
                      onClick={() => setPrimaryPlanner(planner.id)}
                      className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-blue-600 px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Star className="w-3 h-3" />
                      Set Primary
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      updatePlanner(planner.id, {
                        status: planner.status === 'paused' ? 'active' : 'paused',
                      })
                    }
                    className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-amber-600 px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    {planner.status === 'paused' ? (
                      <>
                        <PlayCircle className="w-3.5 h-3.5" />
                        Resume
                      </>
                    ) : (
                      <>
                        <PauseCircle className="w-3.5 h-3.5" />
                        Pause
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updatePlanner(planner.id, {
                        status: planner.status === 'archived' ? 'active' : 'archived',
                      })
                    }
                    className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    {planner.status === 'archived' ? 'Unarchive' : 'Archive'}
                  </button>
                  {state.planners.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(planner.id)}
                      className="inline-flex items-center gap-1 text-xs text-red-600 dark:text-red-400 px-2 py-1 rounded hover:bg-red-50 dark:hover:bg-red-950/30 ml-auto"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 2: Exam Profiles for Active Planner */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Target Examinations — {activePlanner.name}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Add JEE, NEET, CBSE, ICSE, State Board, CUET, or custom exams with deadlines.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowNewExam((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Exam Profile
          </button>
        </div>

        {showNewExam && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 items-end">
            <div>
              <label htmlFor="exam-name" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Exam Name
              </label>
              <input
                id="exam-name"
                type="text"
                value={examName}
                onChange={(e) => setExamName(e.target.value)}
                placeholder="e.g., JEE Advanced 2027"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="exam-cat" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Category
              </label>
              <select
                id="exam-cat"
                value={examCategory}
                onChange={(e) => setExamCategory(e.target.value as ExamCategory)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="Entrance">Entrance</option>
                <option value="Board">Board</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div>
              <label htmlFor="exam-type" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                System
              </label>
              <select
                id="exam-type"
                value={examType}
                onChange={(e) => setExamType(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="JEE Main">JEE Main</option>
                <option value="JEE Advanced">JEE Advanced</option>
                <option value="NEET UG">NEET UG</option>
                <option value="CBSE">CBSE</option>
                <option value="ICSE">ICSE</option>
                <option value="State Board">State Board</option>
                <option value="CUET">CUET</option>
                <option value="Custom">Custom</option>
              </select>
            </div>
            <div>
              <label htmlFor="exam-date" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Target Date
              </label>
              <input
                id="exam-date"
                type="date"
                value={examDate}
                onChange={(e) => setExamDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="Target score or goal"
                value={examTargetScore}
                onChange={(e) => setExamTargetScore(e.target.value)}
                placeholder="Goal (e.g. 99%ile)"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={() => {
                  if (!examName.trim()) return;
                  addExamProfile({
                    plannerId: activePlanner.id,
                    name: examName.trim(),
                    category: examCategory,
                    examType,
                    targetDate: examDate,
                    targetYear: Number(examDate.slice(0, 4)) || 2027,
                    priority: 'secondary',
                    targetScore: examTargetScore.trim() || undefined,
                    status: 'active',
                  });
                  setExamName('');
                  setExamTargetScore('');
                  setShowNewExam(false);
                }}
                className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 shrink-0"
              >
                Add
              </button>
            </div>
          </div>
        )}

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {activeExams.length === 0 ? (
            <p className="py-3 text-sm text-slate-500">No exam profiles linked yet.</p>
          ) : (
            activeExams.map((ex) => (
              <div key={ex.id} className="py-2.5 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-white">{ex.name}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {ex.examType} · {ex.category} · Target {ex.targetDate} {ex.targetScore ? `· ${ex.targetScore}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => deleteExamProfile(ex.id)}
                  aria-label={`Remove ${ex.name}`}
                  className="text-xs text-slate-400 hover:text-red-600 p-1.5"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Section 3: Personalized Study Plan Generator & Feasibility Report (F06 & Section 8) */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Personalized Study Plan Generator — {activePlanner.name}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Deterministic scheduling engine that respects daily capacity, holidays, subject interleaving, chapter prerequisites, lecture speeds, and fixed test dates.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="gen-mode" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Scheduling Mode
            </label>
            <select
              id="gen-mode"
              value={draftControls.genMode}
              onChange={(e) =>
                setDraftControls((prev) => ({
                  ...prev,
                  genMode: e.target.value as SchedulingMode,
                }))
              }
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              <option value="balanced">Balanced Mode</option>
              <option value="deadline">Deadline Mode</option>
              <option value="backlog_recovery">Backlog Recovery Mode</option>
              <option value="revision">Revision Mode</option>
              <option value="custom">Custom Mode</option>
            </select>
          </div>
          <div>
            <label htmlFor="gen-cap" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Daily Capacity (Minutes)
            </label>
            <input
              id="gen-cap"
              type="number"
              min={30}
              max={1440}
              step={15}
              value={genCapacityInput}
              onChange={(e) => {
                const raw = e.target.value;
                setGenCapacityInput(raw);
                const parsed = parseFiniteNumberInput(raw, {
                  label: 'Daily Capacity (Minutes)',
                  min: 30,
                  max: 1440,
                  integer: true,
                });
                if (parsed.ok) {
                  setDraftControls((prev) => ({
                    ...prev,
                    genCapacityMin: parsed.value,
                    draftError: '',
                  }));
                }
              }}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label htmlFor="gen-horizon" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Planning Window (Days)
            </label>
            <input
              id="gen-horizon"
              type="number"
              min={3}
              max={90}
              value={genHorizonInput}
              onChange={(e) => setGenHorizonInput(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label htmlFor="gen-holiday" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Add Break / Holiday Date
            </label>
            <div className="flex gap-2">
              <input
                id="gen-holiday"
                type="date"
                value={holidayInput}
                onChange={(e) => setHolidayInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={() => {
                  if (holidayInput && !activePlanner.holidays.includes(holidayInput)) {
                    updatePlanner(activePlanner.id, {
                      holidays: [...activePlanner.holidays, holidayInput].sort(),
                    });
                    setHolidayInput('');
                  }
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Add
              </button>
            </div>
          </div>
        </div>

        {activePlanner.holidays.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap text-xs text-slate-600 dark:text-slate-300">
            <span>Planned Holidays:</span>
            {activePlanner.holidays.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() =>
                  updatePlanner(activePlanner.id, {
                    holidays: activePlanner.holidays.filter((d) => d !== h),
                  })
                }
                className="underline hover:text-red-600 font-mono"
              >
                {h} (remove)
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-6 text-xs text-slate-700 dark:text-slate-300">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={preserveManual}
              onChange={(e) => setPreserveManual(e.target.checked)}
              className="rounded border-slate-300"
            />
            Preserve manually edited / added tasks
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={allowPrereqOverride}
              onChange={(e) => setAllowPrereqOverride(e.target.checked)}
              className="rounded border-slate-300"
            />
            Allow scheduling before chapter prerequisites complete
          </label>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <button
            type="button"
            onClick={handleGenerateDraft}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-blue-700"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Generate Draft Plan
          </button>
          {draftControls.planActivatedMsg && (
            <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              {draftControls.planActivatedMsg}
            </span>
          )}
          {draftControls.draftError && (
            <span role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
              {draftControls.draftError}
            </span>
          )}
        </div>

        {/* Draft Plan & Honest Feasibility Report */}
        {visibleDraft && (() => {
          const feasibility = visibleDraft.output.feasibility;
          const depIssues = feasibility.dependencyIssues ?? [];
          const unscheduledReasons = feasibility.unscheduledReasons ?? [];
          const reasonByTaskId = new Map(unscheduledReasons.map((r) => [r.taskId, r]));
          const unscheduledIdSet = new Set(feasibility.unscheduledTasks.map((t) => t.id));
          const hasCapacityOrDeadlineIssue =
            feasibility.availableTotalCapacityMinutes <= 0 ||
            feasibility.overloadedDates.length > 0 ||
            feasibility.conflictingDeadlines.length > 0 ||
            unscheduledReasons.some(
              (r) => r.reason === 'capacity' || r.reason === 'no_effective_capacity'
            );
          const hasInvalidDuration = unscheduledReasons.some(
            (r) => r.reason === 'invalid_duration'
          );

          const reportHeading = feasibility.isFeasible
            ? 'Feasible within configured capacity'
            : depIssues.length > 0 && hasCapacityOrDeadlineIssue
            ? 'Prerequisite & Capacity Warnings Detected'
            : depIssues.length > 0
            ? 'Prerequisite Dependency Issue Detected'
            : hasInvalidDuration && hasCapacityOrDeadlineIssue
            ? 'Task Duration & Capacity Warnings Detected'
            : hasInvalidDuration
            ? 'Invalid Task Duration Detected'
            : 'Capacity / Deadline Warning Detected';

          const completionFallback =
            feasibility.availableTotalCapacityMinutes <= 0
              ? 'Unavailable (no effective capacity)'
              : depIssues.length > 0 ||
                unscheduledReasons.some((r) => r.reason === 'invalid_duration')
              ? 'Unavailable (resolve blocking dependencies or task durations)'
              : 'Unavailable';

          const scheduledPreviewTasks = visibleDraft.output.tasks
            .filter(
              (t) =>
                !unscheduledIdSet.has(t.id) &&
                t.date >= todayStr &&
                t.status !== 'completed'
            )
            .slice(0, 20);

          return (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-2">
                  {feasibility.isFeasible ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                  )}
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Feasibility Report: {reportHeading}
                    </h4>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      Workload {formatMinutes(feasibility.totalEstimatedWorkloadMinutes)} ·
                      Available Capacity {formatMinutes(feasibility.availableTotalCapacityMinutes)} ·
                      Est. Completion {feasibility.expectedCompletionDate ?? completionFallback}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setDraftControls((prev) => ({
                        ...prev,
                        draftPlan: null,
                        draftError: '',
                      }))
                    }
                    className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
                  >
                    Discard Draft
                  </button>
                  <button
                    type="button"
                    onClick={handleAcceptDraft}
                    className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                  >
                    Accept &amp; Activate Plan
                  </button>
                </div>
              </div>

              {feasibility.warnings.length > 0 && (
                <ul className="space-y-1 text-xs text-amber-700 dark:text-amber-300 list-disc pl-5">
                  {feasibility.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}

              {scheduledPreviewTasks.length > 0 && (
                <div className="space-y-1 border-t border-slate-200 dark:border-slate-800 pt-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Scheduled Tasks ({scheduledPreviewTasks.length})
                  </p>
                  <div className="max-h-64 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
                    {scheduledPreviewTasks.map((t) => (
                      <div key={t.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0 flex items-center gap-2.5 flex-wrap">
                          <span className="font-mono text-slate-500 shrink-0">{t.date}</span>
                          <span className="font-medium text-slate-900 dark:text-slate-100">{t.title}</span>
                          <span className="text-slate-500">· {t.taskType} · {t.priority}</span>
                        </div>
                        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                          {formatMinutes(t.estimatedMinutes)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {feasibility.unscheduledTasks.length > 0 && (
                <div className="space-y-1 border-t border-amber-200 dark:border-amber-900/50 pt-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                    Unscheduled Tasks ({feasibility.unscheduledTasks.length})
                  </p>
                  <div className="max-h-56 overflow-y-auto divide-y divide-amber-200/70 dark:divide-amber-900/40">
                    {feasibility.unscheduledTasks.map((t) => {
                      const diag = reasonByTaskId.get(t.id);
                      const reasonLabel = diag
                        ? formatUnscheduledReasonLabel(diag.reason)
                        : 'Could not be scheduled';
                      return (
                        <div key={t.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0 flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-amber-700 dark:text-amber-400 shrink-0">
                              Unscheduled
                            </span>
                            <span className="font-medium text-slate-900 dark:text-slate-100">{t.title}</span>
                            <span className="text-amber-700 dark:text-amber-300">· {reasonLabel}</span>
                          </div>
                          <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                            {formatMinutes(t.estimatedMinutes)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </section>

      {/* Delete Planner Confirmation Modal */}
      {confirmDeleteId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Delete Planner?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              This will permanently remove this planner along with its subjects, chapters, tasks, and test logs.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  deletePlanner(confirmDeleteId);
                  setConfirmDeleteId(null);
                }}
                className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700"
              >
                Delete Planner
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
