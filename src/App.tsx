import React, { useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  Box,
  CheckSquare,
  Cpu,
  FileCode2,
  FileText,
  FlaskConical,
  FolderGit2,
  FolderKanban,
  LayoutDashboard,
  Play,
  ScrollText,
  Settings,
  ShieldCheck,
} from "lucide-react";
import {
  SolutionViewerView,
  TaskDetailView,
  TaskExplorerView,
  TestManagementView,
} from "./components/TaskViews";
import {
  ExecutionLogsView,
  HarborValidationView,
  MutationCenterView,
  ReportsAnalyticsView,
  SettingsView,
} from "./components/ValidationViews";
import {
  AnalysisView,
  DashboardView,
  GenerationStudioView,
  ProjectsView,
  RepositoriesView,
} from "./components/WorkspaceViews";
import type { DashboardData, PageId } from "./types";

const NAV_ITEMS: Array<{ id: PageId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "projects", label: "Project Manager", icon: FolderKanban },
  { id: "repositories", label: "Repository Manager", icon: FolderGit2 },
  { id: "analysis", label: "Repository Analysis", icon: Cpu },
  { id: "studio", label: "Task Generation Studio", icon: Play },
  { id: "explorer", label: "Generated Tasks Explorer", icon: Box },
  { id: "task-detail", label: "Task Detail View", icon: FileText },
  { id: "solutions", label: "Reference Solution Viewer", icon: FileCode2 },
  { id: "tests", label: "Test Management", icon: CheckSquare },
  { id: "harbor", label: "Harbor Validation Center", icon: ShieldCheck },
  { id: "mutation", label: "Mutation Testing Center", icon: FlaskConical },
  { id: "logs", label: "Execution Logs", icon: ScrollText },
  { id: "reports", label: "Analytics & Reports", icon: BarChart3 },
  { id: "settings", label: "Settings", icon: Settings },
];

export default function App() {
  const [activePage, setActivePage] = useState<PageId>("dashboard");
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(true);

  const loadDashboard = async () => {
    setLoadingDashboard(true);
    try {
      const res = await fetch("/api/dashboard");
      if (res.ok) {
        setDashboard(await res.json());
      }
    } finally {
      setLoadingDashboard(false);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, []);

  const handleSelectTask = (taskId: number, page: PageId) => {
    setSelectedTaskId(taskId);
    setActivePage(page);
  };

  const currentNav = NAV_ITEMS.find((n) => n.id === activePage) ?? NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#080D1A] text-slate-100 flex">
      {/* Sidebar */}
      <aside className="w-64 shrink-0 border-r border-slate-800/80 bg-[#0B1120] flex flex-col">
        <div className="h-14 px-5 flex items-center border-b border-slate-800/80">
          <span className="text-base font-bold tracking-tight text-slate-100 whitespace-nowrap">
            InnoTask AI
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActivePage(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors text-left whitespace-nowrap ${
                  active
                    ? "bg-blue-600/15 text-blue-300"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? "text-blue-400" : "text-slate-500"}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800/80 text-[11px] text-slate-500">
          Harbor 0.25.x Task Factory
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-6 border-b border-slate-800/80 bg-[#080D1A] flex items-center justify-between gap-6">
          <div className="flex items-center gap-2 text-xs text-slate-400 whitespace-nowrap">
            <span>Workspace</span>
            <span aria-hidden="true">/</span>
            <span className="text-slate-100 font-medium">{currentNav.label}</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={loadDashboard}
              className="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
            >
              <Activity className="w-3.5 h-3.5 text-blue-400" />
              Refresh
            </button>
            <button
              onClick={() => setActivePage("studio")}
              className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0"
            >
              New Task Run
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1400px] w-full mx-auto">
          {activePage === "dashboard" && (
            <DashboardView
              data={dashboard}
              loading={loadingDashboard}
              onNavigate={setActivePage}
              onSelectTask={handleSelectTask}
            />
          )}
          {activePage === "projects" && <ProjectsView />}
          {activePage === "repositories" && (
            <RepositoriesView onRefreshDashboard={loadDashboard} onNavigate={setActivePage} />
          )}
          {activePage === "analysis" && <AnalysisView />}
          {activePage === "studio" && (
            <GenerationStudioView onSelectTask={handleSelectTask} onRefreshDashboard={loadDashboard} />
          )}
          {activePage === "explorer" && <TaskExplorerView onSelectTask={handleSelectTask} />}
          {activePage === "task-detail" && (
            <TaskDetailView
              selectedTaskId={selectedTaskId}
              onSelectTaskId={setSelectedTaskId}
              onNavigate={setActivePage}
            />
          )}
          {activePage === "solutions" && (
            <SolutionViewerView selectedTaskId={selectedTaskId} onSelectTaskId={setSelectedTaskId} />
          )}
          {activePage === "tests" && (
            <TestManagementView selectedTaskId={selectedTaskId} onSelectTaskId={setSelectedTaskId} />
          )}
          {activePage === "harbor" && <HarborValidationView onRefreshDashboard={loadDashboard} />}
          {activePage === "mutation" && <MutationCenterView onRefreshDashboard={loadDashboard} />}
          {activePage === "logs" && <ExecutionLogsView />}
          {activePage === "reports" && <ReportsAnalyticsView />}
          {activePage === "settings" && <SettingsView />}
        </main>
      </div>
    </div>
  );
}
