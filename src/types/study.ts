export type NavSection =
  | 'dashboard'
  | 'planners'
  | 'today'
  | 'calendar'
  | 'subjects'
  | 'chapters'
  | 'lectures'
  | 'practice'
  | 'tests'
  | 'revision'
  | 'backlog'
  | 'analytics'
  | 'exam_updates'
  | 'settings';

export type LanguageCode = 'en' | 'hi';
export type ThemeMode = 'light' | 'dark';

export type PlannerStatus = 'active' | 'paused' | 'archived' | 'completed';
export type SchedulingMode = 'balanced' | 'deadline' | 'backlog_recovery' | 'revision' | 'custom';
export type ExamCategory = 'Entrance' | 'Board' | 'Other';
export type PriorityLevel = 'high' | 'medium' | 'low';
export type TaskPriorityLevel = 'urgent' | 'high' | 'medium' | 'low';

export type ChapterStatus = 'not_started' | 'in_progress' | 'completed' | 'needs_revision' | 'on_hold';
export type DifficultyLevel = 'easy' | 'medium' | 'hard';

export type LectureStatus = 'not_started' | 'in_progress' | 'completed' | 'skipped';
export type TaskType = 'lecture' | 'notes' | 'practice' | 'pyq' | 'test' | 'revision' | 'review' | 'custom';
export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'skipped' | 'deferred';

export type PracticeType = 'dpp' | 'assignment' | 'worksheet' | 'pyq';
export type RecoveryMode = 'gentle' | 'balanced' | 'intensive';

export interface ChapterWeights {
  lectures: number;
  notes: number;
  practice: number;
  pyq: number;
  revision: number;
}

export interface NotificationPrefs {
  enabled: boolean;
  dailyPlanReminder: boolean;
  dailyReminderTime: string; // HH:mm
  upcomingTestAlert: boolean;
  pendingTaskAlert: boolean;
  revisionReminder: boolean;
  examDeadlineAlert: boolean;
  backlogWarning: boolean;
  weeklySummary: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
}

export interface UserProfile {
  userId: string;
  displayName: string;
  educationLevel: string;
  board: string;
  country: string;
  preferredLanguage: LanguageCode;
  timezone: string;
  dailyAvailableMinutes: number;
  preferredStudyDays: number[]; // 0=Sun..6=Sat
  defaultBreakDays: number[];
  theme: ThemeMode;
  activePlannerId: string;
  chapterWeights: ChapterWeights;
  revisionIntervals: number[];
  notificationPrefs: NotificationPrefs;
  createdAt: string;
  updatedAt: string;
}

export interface Planner {
  id: string;
  userId: string;
  name: string;
  description: string;
  status: PlannerStatus;
  isPrimary: boolean;
  schedulingMode: SchedulingMode;
  dailyCapacityMinutes: number;
  studyDays: number[];
  holidays: string[]; // YYYY-MM-DD
  lastGeneratedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExamProfile {
  id: string;
  userId: string;
  plannerId: string;
  name: string;
  category: ExamCategory;
  examType: string;
  targetDate: string; // YYYY-MM-DD
  targetYear: number;
  priority: 'primary' | 'secondary';
  targetScore?: string;
  status: 'active' | 'paused' | 'completed';
  createdAt: string;
  updatedAt: string;
}

export interface Subject {
  id: string;
  userId: string;
  plannerId: string;
  name: string;
  category: string;
  examProfileIds: string[];
  priority: PriorityLevel;
  targetCompletionDate: string;
  estimatedHours: number;
  color: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface Subtopic {
  id: string;
  title: string;
  completed: boolean;
}

export interface ChapterProgress {
  lectures: number; // 0-100
  notes: number; // 0-100
  practice: number; // 0-100
  pyq: number; // 0-100
  revision: number; // 0-100
}

export interface ApplicableComponents {
  lectures: boolean;
  notes: boolean;
  practice: boolean;
  pyq: boolean;
  revision: boolean;
}

export interface Chapter {
  id: string;
  userId: string;
  plannerId: string;
  subjectId: string;
  title: string;
  status: ChapterStatus;
  difficulty: DifficultyLevel;
  priority: PriorityLevel;
  estimatedHours: number;
  prerequisiteIds: string[];
  subtopics: Subtopic[];
  progress: ChapterProgress;
  applicableComponents: ApplicableComponents;
  createdAt: string;
  updatedAt: string;
}

export interface Lecture {
  id: string;
  userId: string;
  plannerId: string;
  subjectId: string;
  chapterId: string;
  title: string;
  teacherName: string;
  url: string;
  durationMinutes: number;
  playbackSpeed: number;
  notesMinutes: number;
  watchedMinutes: number;
  resumePositionMinutes: number;
  scheduledDate: string;
  priority: PriorityLevel;
  status: LectureStatus;
  createdAt: string;
  updatedAt: string;
}

export interface StudyTask {
  id: string;
  userId: string;
  plannerId: string;
  subjectId?: string;
  chapterId?: string;
  lectureId?: string;
  date: string; // YYYY-MM-DD
  originalDate: string;
  taskType: TaskType;
  title: string;
  estimatedMinutes: number;
  actualMinutes: number;
  priority: TaskPriorityLevel;
  sequence: number;
  status: TaskStatus;
  skipReason?: string;
  isFixed?: boolean;
  isManual?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DailyPlan {
  id: string;
  userId: string;
  plannerId: string;
  date: string;
  capacityMinutes: number;
  taskIds: string[];
  removedTaskIds?: string[];
  isLocked: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PracticeRecord {
  id: string;
  userId: string;
  plannerId: string;
  subjectId: string;
  chapterId: string;
  title: string;
  practiceType: PracticeType;
  totalQuestions: number;
  attemptedQuestions: number;
  correctAnswers: number;
  incorrectAnswers: number;
  skippedQuestions: number;
  difficulty: DifficultyLevel;
  resourceLink?: string;
  completionDate?: string;
  status: 'pending' | 'completed';
  createdAt: string;
  updatedAt: string;
}

export interface TestAuditEntry {
  id: string;
  editedAt: string;
  summary: string;
  previousMarks?: number;
  newMarks?: number;
  previousNotes?: string;
}

export interface TestRecord {
  id: string;
  userId: string;
  plannerId: string;
  examProfileId?: string;
  title: string;
  subjectIds: string[];
  chapterIds: string[];
  testDate: string;
  durationMinutes: number;
  maxMarks: number;
  obtainedMarks?: number;
  correctCount: number;
  incorrectCount: number;
  unattemptedCount: number;
  analysisNotes: string;
  retestDate?: string;
  status: 'scheduled' | 'completed';
  auditHistory: TestAuditEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface RevisionRecord {
  id: string;
  userId: string;
  plannerId: string;
  subjectId: string;
  chapterId: string;
  topicTitle: string;
  cycleNumber: number;
  intervalDays: number;
  dueDate: string;
  completedDate?: string;
  status: 'pending' | 'completed' | 'overdue';
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskHistoryEntry {
  id: string;
  userId: string;
  plannerId: string;
  taskId: string;
  taskTitle: string;
  action: 'created' | 'started' | 'paused' | 'completed' | 'undone' | 'skipped' | 'rescheduled' | 'deferred' | 'recovered';
  fromStatus?: TaskStatus;
  toStatus: TaskStatus;
  reason?: string;
  timestamp: string;
  createdAt?: string;
}

export interface ExamUpdateItem {
  id: string;
  userId?: string;
  title: string;
  examName: string;
  category: 'Application' | 'Registration' | 'Admit Card' | 'Exam Date' | 'Answer Key' | 'Result' | 'Syllabus' | 'Official Notice';
  source: string;
  publicationDate: string;
  lastVerifiedDate: string;
  sourceUrl: string;
  isOfficial: boolean;
  summary: string;
  createdAt?: string;
}

export interface PriorityWeights {
  deadlineUrgency: number;
  userImportance: number;
  chapterImportance: number;
  backlogAge: number;
  dependencyReadiness: number;
  revisionDue: number;
}

export type UnscheduledTaskReason =
  | 'capacity'
  | 'invalid_duration'
  | 'no_effective_capacity'
  | 'missing_prerequisite'
  | 'self_dependency'
  | 'circular_prerequisite'
  | 'prerequisite_unscheduled'
  | 'prerequisite_outside_horizon'
  | 'prerequisite_unavailable';

export interface UnscheduledTaskDiagnostic {
  taskId: string;
  title: string;
  chapterId?: string;
  reason: UnscheduledTaskReason;
  blockingChapterIds?: string[];
  message: string;
}

export type DependencyIssueType =
  | 'missing_prerequisite'
  | 'self_dependency'
  | 'circular_prerequisite'
  | 'prerequisite_unscheduled'
  | 'prerequisite_outside_horizon'
  | 'prerequisite_unavailable';

export interface DependencyIssue {
  type: DependencyIssueType;
  chapterId: string;
  chapterTitle: string;
  relatedChapterIds: string[];
  message: string;
}

export interface FeasibilityReport {
  isFeasible: boolean;
  totalEstimatedWorkloadMinutes: number;
  availableTotalCapacityMinutes: number;
  expectedCompletionDate: string | null;
  unscheduledTasks: StudyTask[];
  unscheduledReasons?: UnscheduledTaskDiagnostic[];
  dependencyIssues?: DependencyIssue[];
  overloadedDates: Array<{ date: string; scheduledMinutes: number; capacityMinutes: number }>;
  conflictingDeadlines: Array<{ examName: string; targetDate: string; remainingMinutesAfterDeadline: number }>;
  warnings: string[];
}

export interface RecoveryPreview {
  mode: RecoveryMode;
  totalBacklogMinutes: number;
  recoveredTasks: Array<{ taskId: string; title: string; fromDate: string; toDate: string; estimatedMinutes: number }>;
  unfitTasks: StudyTask[];
  dailyAdditions: Record<string, number>;
}

export interface StudyWorkspaceState {
  schemaVersion: number;
  profile: UserProfile;
  planners: Planner[];
  examProfiles: ExamProfile[];
  subjects: Subject[];
  chapters: Chapter[];
  lectures: Lecture[];
  tasks: StudyTask[];
  dailyPlans: DailyPlan[];
  practiceRecords: PracticeRecord[];
  tests: TestRecord[];
  revisionRecords: RevisionRecord[];
  taskHistory: TaskHistoryEntry[];
  customExamNotices: ExamUpdateItem[];
}
