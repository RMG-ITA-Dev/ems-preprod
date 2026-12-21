import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';
import { 
  FiscalPeriod, 
  PeriodType, 
  QuarterType,
  getFiscalYearPeriod,
  getCustomPeriod,
  formatDateForApi,
  getFiscalYearForDate,
  getLaPazTodayDate,
} from '@/lib/fiscalCalculations';

export type DashboardTab = 'practica' | 'cartera' | 'encargo' | 'personal' | 'socio' | 'seguimiento';

interface DashboardContextType {
  // Period state
  period: FiscalPeriod;
  periodType: PeriodType;
  selectedYear: number;
  selectedQuarter: QuarterType;
  
  // Period actions
  setYear: (year: number) => void;
  setQuarter: (quarter: QuarterType) => void;
  setCustomRange: (startDate: Date, endDate: Date) => void;
  
  // API-ready date strings
  startDateStr: string;
  endDateStr: string;
  
  // Tab state
  activeTab: DashboardTab;
  setActiveTab: (tab: DashboardTab) => void;
  
  // Engagement selection (for Encargo tab)
  selectedEngagementId: string | null;
  setSelectedEngagementId: (id: string | null) => void;
  // 261215-horas_usadas (review.md it.1 SF-01): «Incluir finalizados» vive junto a la selección,
  // porque la pestaña Encargo se desmonta al cambiar de pestaña y un finalizado seleccionado no
  // puede sobrevivir con el filtro reiniciado (el selector diría «Seleccionar» con un encargo abajo).
  includeFinalizedEngagements: boolean;
  setIncludeFinalizedEngagements: (include: boolean) => void;

  // dash_socio: filtros exclusivos de la pestaña Socio. Viven acá (y no en un
  // estado local de PartnerTab) porque la fila de filtros la renderiza Index.tsx
  // en la fila de pestañas, fuera del árbol que Radix desmonta al cambiar de tab.
  selectedClientId: string | null;
  setSelectedClientId: (id: string | null) => void;
  selectedIndustryId: string | null;
  setSelectedIndustryId: (id: string | null) => void;
  // dash_socio (2026-09-17): filtro de Sociedad, solo visible para admin/senior_partner
  // (los demás roles ya están acotados a su propia sociedad o a sus encargos).
  selectedSocietyId: string | null;
  setSelectedSocietyId: (id: string | null) => void;

  // dash_cartera: filtro Cliente exclusivo de Cartera; estado propio (no el de Socio) para
  // que elegir un cliente en una pestaña no filtre la otra.
  selectedCarteraClientId: string | null;
  setSelectedCarteraClientId: (id: string | null) => void;
  // dash_cartera (2026-09-19): filtro de Práctica, solo visible para admin/senior_partner
  // (scope_kind='firm') -- soluciona nombres de categoría/actividad duplicados al mezclar
  // varias prácticas. Post-alcance (como Cliente), NO es un cambio de autorización.
  selectedCarteraPracticaId: string | null;
  setSelectedCarteraPracticaId: (id: string | null) => void;

  // 1125-242: filtro de Sociedad de la pestaña Seguimiento de horas. `undefined` = aún sin
  // resolver (la pestaña usa la sociedad del usuario); `null` = "Toda la firma".
  selectedTrackingSocietyId: string | null | undefined;
  setSelectedTrackingSocietyId: (id: string | null | undefined) => void;
}

const DashboardContext = createContext<DashboardContextType | undefined>(undefined);

interface DashboardProviderProps {
  children: React.ReactNode;
  defaultTab?: DashboardTab;
}

export function DashboardProvider({ children, defaultTab = 'personal' }: DashboardProviderProps) {
  // 261215-horas_usadas (D30): el Dashboard abre en el FY vigente (hora de La Paz) con su
  // acumulado a semana actual, no en el año calendario.
  const [periodType, setPeriodType] = useState<PeriodType>('tax_bolivia');
  const [selectedYear, setSelectedYear] = useState(() => getFiscalYearForDate(getLaPazTodayDate()));
  const [selectedQuarter, setSelectedQuarter] = useState<QuarterType>('ytd');
  const [customStart, setCustomStart] = useState<Date | null>(null);
  const [customEnd, setCustomEnd] = useState<Date | null>(null);
  
  // Tab state
  const [activeTab, setActiveTab] = useState<DashboardTab>(defaultTab);
  
  // Engagement selection
  const [selectedEngagementId, setSelectedEngagementId] = useState<string | null>(null);
  const [includeFinalizedEngagements, setIncludeFinalizedEngagements] = useState(false);

  // dash_socio: filtros Cliente/Sector, exclusivos de la pestaña Socio. El filtro de
  // Gerente se retiró de la UI (2026-09-16/17, review.md iteración 1 NH-01 lo terminó de
  // limpiar): quedaba redundante con el clic-para-navegar del Bloque E. `p_manager_id`
  // sigue declarado en el contrato del RPC (plan_v2.md §7.1), pero PartnerTab.tsx ya no
  // lee este estado -- le pasa `null` directo.
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [selectedIndustryId, setSelectedIndustryId] = useState<string | null>(null);
  const [selectedSocietyId, setSelectedSocietyId] = useState<string | null>(null);

  // dash_cartera: filtro Cliente exclusivo de Cartera -- estado propio (no el de Socio) para
  // que elegir un cliente en una pestaña no filtre la otra.
  const [selectedCarteraClientId, setSelectedCarteraClientId] = useState<string | null>(null);
  const [selectedCarteraPracticaId, setSelectedCarteraPracticaId] = useState<string | null>(null);

  // 1125-242: sociedad de Seguimiento de horas (undefined = usar la del usuario; null = firma).
  const [selectedTrackingSocietyId, setSelectedTrackingSocietyId] = useState<string | null | undefined>(undefined);

  // Calculate current period based on selections
  const period = useMemo<FiscalPeriod>(() => {
    if (periodType === 'custom' && customStart && customEnd) {
      return getCustomPeriod(customStart, customEnd);
    }
    
    return getFiscalYearPeriod(selectedYear, selectedQuarter);
  }, [periodType, selectedYear, selectedQuarter, customStart, customEnd]);
  
  // API-ready date strings
  const startDateStr = useMemo(() => formatDateForApi(period.startDate), [period.startDate]);
  const endDateStr = useMemo(() => formatDateForApi(period.endDate), [period.endDate]);
  
  // Actions
  const setYear = useCallback((year: number) => {
    setSelectedYear(year);
    if (periodType === 'custom') {
      setPeriodType('tax_bolivia');
    }
  }, [periodType]);
  
  const setQuarter = useCallback((quarter: QuarterType) => {
    setSelectedQuarter(quarter);
    if (periodType === 'custom') {
      setPeriodType('tax_bolivia');
    }
  }, [periodType]);
  
  const setCustomRange = useCallback((startDate: Date, endDate: Date) => {
    setCustomStart(startDate);
    setCustomEnd(endDate);
    setPeriodType('custom');
  }, []);
  
  const value = useMemo<DashboardContextType>(() => ({
    period,
    periodType,
    selectedYear,
    selectedQuarter,
    setYear,
    setQuarter,
    setCustomRange,
    startDateStr,
    endDateStr,
    activeTab,
    setActiveTab,
    selectedEngagementId,
    setSelectedEngagementId,
    includeFinalizedEngagements,
    setIncludeFinalizedEngagements,
    selectedClientId,
    setSelectedClientId,
    selectedIndustryId,
    setSelectedIndustryId,
    selectedSocietyId,
    setSelectedSocietyId,
    selectedCarteraClientId,
    setSelectedCarteraClientId,
    selectedCarteraPracticaId,
    setSelectedCarteraPracticaId,
    selectedTrackingSocietyId,
    setSelectedTrackingSocietyId,
  }), [
    period,
    periodType,
    selectedYear,
    selectedQuarter,
    setYear,
    setQuarter,
    setCustomRange,
    startDateStr,
    endDateStr,
    activeTab,
    selectedEngagementId,
    includeFinalizedEngagements,
    selectedClientId,
    selectedIndustryId,
    selectedSocietyId,
    selectedCarteraClientId,
    selectedCarteraPracticaId,
    selectedTrackingSocietyId,
  ]);
  
  return (
    <DashboardContext.Provider value={value}>
      {children}
    </DashboardContext.Provider>
  );
}

export function useDashboard() {
  const context = useContext(DashboardContext);
  if (!context) {
    throw new Error('useDashboard must be used within a DashboardProvider');
  }
  return context;
}