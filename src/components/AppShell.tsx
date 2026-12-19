import React, { useState } from 'react';
import {
  BarChart3,
  Bell,
  BookOpen,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  Cloud,
  FileCheck2,
  FolderKanban,
  Layers,
  LayoutDashboard,
  Menu,
  Moon,
  PlaySquare,
  RefreshCw,
  RotateCcw,
  Settings,
  Sun,
  Target,
  X,
} from 'lucide-react';
import type { NavSection } from '../types/study';
import { useStudy } from '../context/StudyContext';
import { getBacklogTasks } from '../engine/calculations';
import { PWAInstallButton } from './PWAComponents';

interface NavItem {
  id: NavSection;
  label: string;
  hiLabel: string;
  group: 'Workspace' | 'Curriculum' | 'Practice' | 'Insights';
  icon: React.FC<{ className?: string }>;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', hiLabel: 'डैशबोर्ड', group: 'Workspace', icon: LayoutDashboard },
  { id: 'today', label: "Today's Plan", hiLabel: 'आज की योजना', group: 'Workspace', icon: CheckSquare },
  { id: 'planners', label: 'My Planners', hiLabel: 'मेरे प्लानर', group: 'Workspace', icon: FolderKanban },
  { id: 'calendar', label: 'Calendar', hiLabel: 'कैलेंडर', group: 'Workspace', icon: CalendarDays },

  { id: 'subjects', label: 'Subjects', hiLabel: 'विषय', group: 'Curriculum', icon: BookOpen },
  { id: 'chapters', label: 'Chapters', hiLabel: 'अध्याय', group: 'Curriculum', icon: Layers },
  { id: 'lectures', label: 'Lectures', hiLabel: 'लेक्चर', group: 'Curriculum', icon: PlaySquare },

  { id: 'practice', label: 'Practice / PYQ', hiLabel: 'अभ्यास / PYQ', group: 'Practice', icon: Target },
  { id: 'tests', label: 'Tests', hiLabel: 'टेस्ट', group: 'Practice', icon: FileCheck2 },
  { id: 'revision', label: 'Revision', hiLabel: 'दोहराव', group: 'Practice', icon: RefreshCw },
  { id: 'backlog', label: 'Backlog', hiLabel: 'बैकलॉग', group: 'Practice', icon: RotateCcw },

  { id: 'analytics', label: 'Analytics', hiLabel: 'विश्लेषण', group: 'Insights', icon: BarChart3 },
  { id: 'exam_updates', label: 'Exam Updates', hiLabel: 'परीक्षा अपडेट', group: 'Insights', icon: Bell },
  { id: 'settings', label: 'Settings', hiLabel: 'सेटिंग्स', group: 'Insights', icon: Settings },
];

interface AppShellProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({ activeSection, onNavigate, children }) => {
  const {
    state,
    activePlanner,
    todayStr,
    switchPlanner,
    toggleTheme,
    firebaseUser,
    syncStatus,
    signInWithGoogle,
  } = useStudy();
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);

  const isHindi = state.profile.preferredLanguage === 'hi';
  const backlogCount = getBacklogTasks(
    state.tasks.filter((t) => t.plannerId === activePlanner?.id),
    todayStr
  ).length;

  const currentItem = NAV_ITEMS.find((i) => i.id === activeSection) || NAV_ITEMS[0];
  const groups: NavItem['group'][] = ['Workspace', 'Curriculum', 'Practice', 'Insights'];

  const handleNav = (id: NavSection) => {
    onNavigate(id);
    setMobileMoreOpen(false);
  };

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 z-30">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between gap-2">
            <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
              MyStudy 360
            </span>
          </div>
          <div className="mt-3">
            <label htmlFor="desktop-planner-select" className="sr-only">
              Active Planner
            </label>
            <div className="relative">
              <select
                id="desktop-planner-select"
                value={activePlanner?.id || ''}
                onChange={(e) => switchPlanner(e.target.value)}
                className="w-full appearance-none rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 pr-8 text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {state.planners.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.status === 'paused' ? '(Paused)' : p.status === 'archived' ? '(Archived)' : ''}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2" />
            </div>
          </div>
        </div>

        <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {groups.map((group) => (
            <div key={group} className="space-y-1">
              <div className="px-2.5 text-[11px] font-medium text-slate-400 dark:text-slate-500">
                {group}
              </div>
              {NAV_ITEMS.filter((i) => i.group === group).map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                const showBacklogCount = item.id === 'backlog' && backlogCount > 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNav(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'}`} />
                      <span className="truncate">{isHindi ? item.hiLabel : item.label}</span>
                    </span>
                    {showBacklogCount && (
                      <span className="font-mono text-xs tabular-nums text-red-600 dark:text-red-400 font-semibold">
                        {backlogCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <button
            type="button"
            onClick={() => handleNav('settings')}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <span className="truncate font-medium">{state.profile.displayName}</span>
            <span className="text-slate-400 dark:text-slate-500 whitespace-nowrap">
              {firebaseUser ? (syncStatus === 'synced' ? 'Cloud synced' : syncStatus === 'syncing' ? 'Syncing' : 'Sync issue') : 'Local mode'}
            </span>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="sticky top-0 z-20 h-14 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 px-4 lg:px-8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="hidden sm:inline lg:hidden font-display text-base font-bold text-slate-900 dark:text-white whitespace-nowrap shrink-0">
              MyStudy 360
            </span>
            <span className="hidden sm:inline lg:hidden text-slate-300 dark:text-slate-700">/</span>
            <span className="hidden lg:inline text-xs text-slate-400 dark:text-slate-500 whitespace-nowrap">
              {activePlanner?.name}
            </span>
            <span className="hidden lg:inline text-slate-300 dark:text-slate-700">/</span>
            <h1 className="text-base font-semibold text-slate-900 dark:text-white truncate">
              {isHindi ? currentItem.hiLabel : currentItem.label}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton compact />

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={state.profile.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {state.profile.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {!firebaseUser ? (
              <button
                type="button"
                onClick={() => {
                  void signInWithGoogle();
                }}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 min-h-[36px]"
              >
                <Cloud className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                Cloud Sign In
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => handleNav('planners')}
              aria-label="Generate Plan"
              className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-3 sm:px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 min-h-[36px]"
            >
              <span className="sm:hidden">New Plan</span>
              <span className="hidden sm:inline">Generate Plan</span>
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 px-4 py-5 lg:px-8 lg:py-6 pb-24 lg:pb-10 max-w-7xl w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Mobile Compact Bottom Tab Bar (<= 60px, under 15% cap) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 h-15 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 items-center"
      >
        {(
          [
            { id: 'dashboard', label: 'Home', icon: LayoutDashboard },
            { id: 'today', label: 'Today', icon: CheckSquare },
            { id: 'calendar', label: 'Calendar', icon: CalendarDays },
            { id: 'backlog', label: 'Backlog', icon: RotateCcw },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleNav(tab.id)}
              className={`flex flex-col items-center justify-center h-full min-h-[44px] gap-0.5 text-[11px] font-medium transition-colors ${
                active
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{tab.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMobileMoreOpen(true)}
          className={`flex flex-col items-center justify-center h-full min-h-[44px] gap-0.5 text-[11px] font-medium transition-colors ${
            mobileMoreOpen ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Menu className="w-5 h-5" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile More Bottom Sheet */}
      {mobileMoreOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex items-end bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-h-[82vh] overflow-y-auto rounded-t-2xl bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">All Sections</h2>
              <button
                type="button"
                onClick={() => setMobileMoreOpen(false)}
                aria-label="Close navigation menu"
                className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label htmlFor="mobile-planner-select" className="block text-xs font-medium text-slate-500 mb-1">
                Active Planner
              </label>
              <select
                id="mobile-planner-select"
                value={activePlanner?.id || ''}
                onChange={(e) => switchPlanner(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2.5 text-sm font-medium text-slate-900 dark:text-white"
              >
                {state.planners.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNav(item.id)}
                    className={`flex items-center gap-2.5 px-3 py-3 rounded-xl border text-left text-sm font-medium min-h-[44px] ${
                      active
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{isHindi ? item.hiLabel : item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
