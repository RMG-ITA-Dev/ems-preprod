import { useState } from 'react';
import { CalendarIcon } from 'lucide-react';
import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useDashboard } from '@/contexts/DashboardContext';
import { getAvailableYears, formatFiscalYear, QuarterType } from '@/lib/fiscalCalculations';

// 261215-horas_usadas (plan_v2 §5): «Todo» y «YTD» pasan a i18n (YTD = acumulado a la semana
// actual, D36) y las fechas se muestran dd/MM/yyyy.
const QUARTERS: { value: QuarterType; labelKey: string | null }[] = [
  { value: 'Q1', labelKey: null },
  { value: 'Q2', labelKey: null },
  { value: 'Q3', labelKey: null },
  { value: 'Q4', labelKey: null },
  { value: 'full', labelKey: 'dashboard.period.fullYear' },
  { value: 'ytd', labelKey: 'dashboard.period.throughCurrentWeek' },
];

export function PeriodSelector() {
  const { t } = useTranslation();
  const {
    period,
    periodType,
    selectedYear,
    selectedQuarter,
    setYear,
    setQuarter,
    setCustomRange,
  } = useDashboard();
  
  const [customStartOpen, setCustomStartOpen] = useState(false);
  const [customEndOpen, setCustomEndOpen] = useState(false);
  const [tempCustomStart, setTempCustomStart] = useState<Date | undefined>();
  const [tempCustomEnd, setTempCustomEnd] = useState<Date | undefined>();
  
  const years = getAvailableYears();
  
  return (
    <div className="flex flex-wrap items-center gap-2 p-2 rounded-lg bg-muted/50 backdrop-blur-sm border border-border/50">
      {/* Year Buttons */}
      <div className="flex items-center gap-1">
        {years.map((year) => (
          <Button
            key={year}
            variant={selectedYear === year && periodType !== 'custom' ? 'default' : 'ghost'}
            size="sm"
            className={cn(
              'h-8 px-3 text-xs font-medium',
              selectedYear === year && periodType !== 'custom' && 'bg-primary text-primary-foreground'
            )}
            onClick={() => setYear(year)}
          >
            {formatFiscalYear(year)}
          </Button>
        ))}
      </div>
      
      {/* Divider */}
      <div className="h-6 w-px bg-border" />
      
      {/* Quarter Buttons */}
      <div className="flex items-center gap-1">
        {QUARTERS.map((q) => (
          <Button
            key={q.value}
            variant={selectedQuarter === q.value && periodType !== 'custom' ? 'secondary' : 'ghost'}
            size="sm"
            className={cn(
              'h-8 px-2 text-xs font-medium',
              selectedQuarter === q.value && periodType !== 'custom' && 'bg-secondary text-secondary-foreground'
            )}
            onClick={() => setQuarter(q.value)}
          >
            {q.labelKey ? t(q.labelKey) : q.value}
          </Button>
        ))}
      </div>
      
      {/* Divider */}
      <div className="h-6 w-px bg-border" />
      
      {/* Custom Date Range - Always show computed dates */}
      <div className="flex items-center gap-1">
        <Popover open={customStartOpen} onOpenChange={setCustomStartOpen}>
          <PopoverTrigger asChild>
            <Button
              variant={periodType === 'custom' ? 'secondary' : 'ghost'}
              size="sm"
              className={cn(
                'h-8 px-2 text-xs font-medium gap-1',
                periodType === 'custom' && 'bg-secondary text-secondary-foreground'
              )}
            >
              <CalendarIcon className="h-3 w-3" />
              {format(period.startDate, 'dd/MM/yyyy')}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <Calendar
              mode="single"
              selected={tempCustomStart || period.startDate}
              onSelect={(date) => {
                setTempCustomStart(date);
                setCustomStartOpen(false);
                if (date) {
                  // Use current period end or temp end as default end
                  const endDate = tempCustomEnd || period.endDate;
                  if (date <= endDate) {
                    setCustomRange(date, endDate);
                  }
                }
              }}
              initialFocus
              className="pointer-events-auto"
            />
          </PopoverContent>
        </Popover>
        
        <span className="text-xs text-muted-foreground">-</span>
        
        <Popover open={customEndOpen} onOpenChange={setCustomEndOpen}>
          <PopoverTrigger asChild>
            <Button
              variant={periodType === 'custom' ? 'secondary' : 'ghost'}
              size="sm"
              className={cn(
                'h-8 px-2 text-xs font-medium',
                periodType === 'custom' && 'bg-secondary text-secondary-foreground'
              )}
            >
              {format(period.endDate, 'dd/MM/yyyy')}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <Calendar
              mode="single"
              selected={tempCustomEnd || period.endDate}
              onSelect={(date) => {
                setTempCustomEnd(date);
                setCustomEndOpen(false);
                if (date) {
                  // Use current period start or temp start as default start
                  const startDate = tempCustomStart || period.startDate;
                  if (startDate <= date) {
                    setCustomRange(startDate, date);
                  }
                }
              }}
              disabled={(date) => {
                const startDate = tempCustomStart || period.startDate;
                return date < startDate;
              }}
              initialFocus
              className="pointer-events-auto"
            />
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}