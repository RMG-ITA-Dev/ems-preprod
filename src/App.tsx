import { Suspense, lazy } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryCache, QueryClient, QueryClientProvider, MutationCache } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider, Outlet } from "react-router-dom";
import { useNotificationRefreshKey } from "@/hooks/useNotificationRefresh";
import { AuthProvider } from "@/hooks/useAuth";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { PermissionRoute } from "@/components/authz/PermissionRoute";
import { HoursApproverDetailRoute } from "@/components/authz/HoursApproverDetailRoute";
import { BootstrapRoute } from "@/components/BootstrapRoute";
import { LanguageSync } from "@/components/LanguageSync";
import RouteError from "@/components/RouteError";
import { SessionCacheGuard } from "@/components/SessionCacheGuard";
import ErrorBoundary from "@/components/ErrorBoundary";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import { maybeStartSessionRecovery } from "@/lib/sessionRecovery";
import { isSchedulerEnabled } from "@/lib/schedulerFeature";
import { useTranslation } from "react-i18next";

// Eagerly loaded - critical for initial render
import Auth from "./pages/Auth";
import ResetPassword from "./pages/ResetPassword";
import NotFound from "./pages/NotFound";

// Lazy loaded - deferred until route is accessed
const Index = lazy(() => import("./pages/Index"));
const Clients = lazy(() => import("./pages/Clients"));
const ClientNew = lazy(() => import("./pages/ClientNew"));
const ClientEdit = lazy(() => import("./pages/ClientEdit"));
const Engagements = lazy(() => import("./pages/Engagements"));
const AdministrativeEngagements = lazy(() => import("./pages/AdministrativeEngagements"));
const EngagementNew = lazy(() => import("./pages/EngagementNew"));
const EngagementEdit = lazy(() => import("./pages/EngagementEdit"));
const WorkOrders = lazy(() => import("./pages/WorkOrders"));
const Collections = lazy(() => import("./pages/Collections"));
const WorkOrderNew = lazy(() => import("./pages/WorkOrderNew"));
const WorkOrderEdit = lazy(() => import("./pages/WorkOrderEdit"));
const Risks = lazy(() => import("./pages/Risks"));
const RiskDetail = lazy(() => import("./pages/RiskDetail"));
const TimeSheet = lazy(() => import("./pages/TimeSheet"));
const MyAssignments = lazy(() => import("./pages/MyAssignments"));
const FundRequests = lazy(() => import("./pages/FundRequests"));
const FundRequestNew = lazy(() => import("./pages/FundRequestNew"));
const FundRequestEdit = lazy(() => import("./pages/FundRequestEdit"));
const FundRequestApprovals = lazy(() => import("./pages/FundRequestApprovals"));
const FundRequestDisbursements = lazy(() => import("./pages/FundRequestDisbursements"));
const FundRequestWorkOrders = lazy(() => import("./pages/FundRequestWorkOrders"));
const FundRequestWorkOrderExpenses = lazy(() => import("./pages/FundRequestWorkOrderExpenses"));
const FundRequestExpenses = lazy(() => import("./pages/FundRequestExpenses"));
const Staff = lazy(() => import("./pages/Staff"));
const StaffNew = lazy(() => import("./pages/StaffNew"));
const StaffEdit = lazy(() => import("./pages/StaffEdit"));
const Settings = lazy(() => import("./pages/Settings"));
const TimesheetApprovals = lazy(() => import("./pages/TimesheetApprovals"));
const TimesheetApprovalDetail = lazy(() => import("./pages/TimesheetApprovalDetail"));
const TrackerList = lazy(() => import("./pages/TrackerList"));
const TrackerRecord = lazy(() => import("./pages/TrackerRecord"));
const TrackerEdit = lazy(() => import("./pages/TrackerEdit"));
const WorksheetList = lazy(() => import("./pages/WorksheetList"));
const WorksheetNew = lazy(() => import("./pages/WorksheetNew"));
const WorksheetEdit = lazy(() => import("./pages/WorksheetEdit"));
const Bootstrap = lazy(() => import("./pages/Bootstrap"));

// Fase 3 — Scheduler (consultivo). Cada página queda en su propio chunk
// lazy; el bundle SVAR vendorizado solo se descarga cuando se entra a
// estas rutas (nunca en el chunk inicial de la app).
const SchedulerL1 = lazy(() => import("./pages/SchedulerL1"));
const SchedulerL2 = lazy(() => import("./pages/SchedulerL2"));
const SchedulerStaff = lazy(() => import("./pages/SchedulerStaff"));
const SchedulerGaps = lazy(() => import("./pages/SchedulerGaps"));

// Fase 7 (plan v2 §A.2): a Scheduler session-revocation 401 can surface from
// any query or mutation, so both caches route their errors through the same
// one-shot coordinator. `maybeStartSessionRecovery` is a no-op for anything
// that isn't a confirmed revoked-session failure (src/lib/sessionRecovery.ts).
const onCacheError = (error: unknown) => {
  maybeStartSessionRecovery(error);
};

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: onCacheError }),
  mutationCache: new MutationCache({ onError: onCacheError }),
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 300_000,
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  },
});

// Minimal loading fallback - matches app background
const PageLoader = () => {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="animate-pulse text-muted-foreground">{t("common.loading")}</div>
    </div>
  );
};

// Root layout rendered inside the data router
function RootLayout() {
  // O6 (notif): un clic de aviso hacia la pantalla actual invalida la cache y remonta el Outlet.
  const refreshKey = useNotificationRefreshKey();
  return (
    <>
      <Suspense fallback={<PageLoader />}>
        <Outlet key={refreshKey} />
      </Suspense>
    </>
  );
}

const router = createBrowserRouter([
  {
    element: <RootLayout />,
    // Import estático: la pantalla de recuperación debe existir desde la carga inicial, aunque
    // falle el chunk diferido de la página pedida (p. ej. pestaña abierta antes de un despliegue).
    errorElement: <RouteError />,
    children: [
      { path: "/auth", element: <Auth /> },
      // Ingreso con contraseña aunque AUTH_MODE sea `entra` (admin de bootstrap, TI, salida si
      // Microsoft falla). Sin enlaces desde la app; no es secreta, el bundle la contiene.
      { path: "/login-rm", element: <Auth forcePasswordLogin /> },
      { path: "/reset-password", element: <ResetPassword /> },
      { path: "/bootstrap", element: <BootstrapRoute><Bootstrap /></BootstrapRoute> },
      { path: "/", element: <ProtectedRoute><Index /></ProtectedRoute> },
      { path: "/clients", element: <ProtectedRoute><PermissionRoute permission="client.read"><Clients /></PermissionRoute></ProtectedRoute> },
      { path: "/clients/new", element: <ProtectedRoute><PermissionRoute permission="client.create"><ClientNew /></PermissionRoute></ProtectedRoute> },
      { path: "/clients/:id", element: <ProtectedRoute><PermissionRoute permission="client.read"><ClientEdit /></PermissionRoute></ProtectedRoute> },
      { path: "/engagements", element: <ProtectedRoute><PermissionRoute permission="engagement.read"><Engagements /></PermissionRoute></ProtectedRoute> },
      { path: "/administrative-engagements", element: <ProtectedRoute><AdministrativeEngagements /></ProtectedRoute> },
      { path: "/engagements/new", element: <ProtectedRoute><PermissionRoute permission="engagement.create"><EngagementNew /></PermissionRoute></ProtectedRoute> },
      { path: "/engagements/:id", element: <ProtectedRoute><HoursApproverDetailRoute permission="engagement.read" kind="engagement"><EngagementEdit /></HoursApproverDetailRoute></ProtectedRoute> },
      { path: "/worksheets", element: <ProtectedRoute><PermissionRoute permission="worksheet.read"><WorksheetList /></PermissionRoute></ProtectedRoute> },
      { path: "/worksheets/new", element: <ProtectedRoute><PermissionRoute permission="worksheet.create"><WorksheetNew /></PermissionRoute></ProtectedRoute> },
      { path: "/worksheets/:id", element: <ProtectedRoute><PermissionRoute permission="worksheet.read"><WorksheetEdit /></PermissionRoute></ProtectedRoute> },
      { path: "/work-orders", element: <ProtectedRoute><PermissionRoute permission="work_order.read"><WorkOrders /></PermissionRoute></ProtectedRoute> },
      { path: "/work-orders/new", element: <ProtectedRoute><PermissionRoute permission="work_order.create"><WorkOrderNew /></PermissionRoute></ProtectedRoute> },
      { path: "/work-orders/:id", element: <ProtectedRoute><HoursApproverDetailRoute permission="work_order.read" kind="work_order"><WorkOrderEdit /></HoursApproverDetailRoute></ProtectedRoute> },
      // 1028-213: módulo de Riesgos (lista + detalle). Permiso propio: solo admin, risk_partner y
      // risk_supervisor; sin él, PermissionRoute muestra "Sin acceso" (D-34).
      { path: "/risks", element: <ProtectedRoute><PermissionRoute permission="work_order.risk.read"><Risks /></PermissionRoute></ProtectedRoute> },
      { path: "/risks/:woId", element: <ProtectedRoute><PermissionRoute permission="work_order.risk.read"><RiskDetail /></PermissionRoute></ProtectedRoute> },
      // Cobranzas Fase 8: la puerta es por ROL (Contabilidad), no por permiso de la matriz, asi
      // que el gate vive dentro de la pagina -- mismo patron que las pantallas del Scheduler.
      // La autoridad real es la RPC, que rechaza a cualquier otro rol.
      { path: "/collections", element: <ProtectedRoute><Collections /></ProtectedRoute> },
      { path: "/tracker", element: <ProtectedRoute><PermissionRoute permission="time_entry.read"><TrackerList /></PermissionRoute></ProtectedRoute> },
      { path: "/tracker/new", element: <ProtectedRoute><PermissionRoute permission="time_entry.create"><TrackerRecord /></PermissionRoute></ProtectedRoute> },
      { path: "/tracker/:id", element: <ProtectedRoute><PermissionRoute permission="time_entry.read"><TrackerEdit /></PermissionRoute></ProtectedRoute> },
      { path: "/timesheet", element: <ProtectedRoute><PermissionRoute permission="timesheet.read"><TimeSheet /></PermissionRoute></ProtectedRoute> },
      // 0922-190: sin PermissionRoute — accesible a los 23 roles, la RLS ea_select_own
      // acota los datos a la propia fila, no la pantalla a un permiso.
      { path: "/timesheet/assignments", element: <ProtectedRoute><MyAssignments /></ProtectedRoute> },
      { path: "/timesheet/approvals", element: <ProtectedRoute><PermissionRoute permission="timesheet_approval.read"><TimesheetApprovals /></PermissionRoute></ProtectedRoute> },
      { path: "/timesheet/approvals/:periodId", element: <ProtectedRoute><PermissionRoute permission="timesheet_approval.read"><TimesheetApprovalDetail /></PermissionRoute></ProtectedRoute> },
      { path: "/fund-requests", element: <ProtectedRoute><PermissionRoute permission="fund_request.read"><FundRequests /></PermissionRoute></ProtectedRoute> },
      { path: "/fund-requests/new", element: <ProtectedRoute><PermissionRoute permission="fund_request.create"><FundRequestNew /></PermissionRoute></ProtectedRoute> },
      { path: "/fund-requests/approvals", element: <ProtectedRoute><FundRequestApprovals /></ProtectedRoute> },
      { path: "/fund-requests/disbursements", element: <ProtectedRoute><PermissionRoute permission="fund_disbursement.read"><FundRequestDisbursements /></PermissionRoute></ProtectedRoute> },
      // Gastos por OT (plan-contabilidad-gastos Fase 5): solo Contabilidad. Las RPC exigen el mismo permiso.
      { path: "/fund-requests/work-orders", element: <ProtectedRoute><PermissionRoute permission="expense_settlement.read"><FundRequestWorkOrders /></PermissionRoute></ProtectedRoute> },
      { path: "/fund-requests/work-orders/:woId", element: <ProtectedRoute><PermissionRoute permission="expense_settlement.read"><FundRequestWorkOrderExpenses /></PermissionRoute></ProtectedRoute> },
      { path: "/fund-requests/:id", element: <ProtectedRoute><PermissionRoute permission="fund_request.read"><FundRequestEdit /></PermissionRoute></ProtectedRoute> },
      { path: "/fund-requests/:id/expenses", element: <ProtectedRoute><PermissionRoute permission="fund_expense.read"><FundRequestExpenses /></PermissionRoute></ProtectedRoute> },
      { path: "/staff", element: <ProtectedRoute><PermissionRoute permission="staff.read"><Staff /></PermissionRoute></ProtectedRoute> },
      { path: "/staff/new", element: <ProtectedRoute><PermissionRoute permission="staff.create"><StaffNew /></PermissionRoute></ProtectedRoute> },
      { path: "/staff/:id", element: <ProtectedRoute><PermissionRoute permission="staff.read"><StaffEdit /></PermissionRoute></ProtectedRoute> },
      { path: "/settings", element: <ProtectedRoute><Settings /></ProtectedRoute> },
      // Fase 3 — Scheduler (consultivo). El gate de rol es en componente
      // (canSeePlanning/canSeeGaps) + el 403 del servidor; no hay guard de
      // rol a nivel de ruta en development.
      // Fase 7 (plan v2 §B.4#1): con el flag apagado estas rutas no se
      // registran — caen en el catch-all "*" -> NotFound, cubriendo deep
      // links y bookmarks sin un componente ni una clave i18n nuevos. Los
      // lazy() de arriba siguen incondicionales: lazy no descarga nada hasta
      // que la ruta se renderiza, así que la evidencia de chunks no cambia.
      ...(isSchedulerEnabled()
        ? [
            { path: "/scheduler", element: <ProtectedRoute><SchedulerL1 /></ProtectedRoute> },
            { path: "/scheduler/engagement/:id", element: <ProtectedRoute><SchedulerL2 /></ProtectedRoute> },
            { path: "/scheduler/gaps", element: <ProtectedRoute><SchedulerGaps /></ProtectedRoute> },
            { path: "/scheduler/staff/:id", element: <ProtectedRoute><SchedulerStaff /></ProtectedRoute> },
          ]
        : []),
      { path: "*", element: <NotFound /> },
    ],
  },
]);

const App = () => (
  <ThemeProvider>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <AuthProvider>
            <SessionCacheGuard />
            <Toaster />
            {/* Fuera del router a propósito: sigue montado cuando RouteError reemplaza RootLayout. */}
            <LanguageSync />
            <RouterProvider router={router} />
          </AuthProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  </ThemeProvider>
);

export default App;
