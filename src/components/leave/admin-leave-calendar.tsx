"use client";

import React, { useMemo, useState } from 'react';
import { addMonths, eachDayOfInterval, endOfMonth, format, isSameDay, startOfMonth } from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Card, Button } from '@/components/ui/primitives';
import { formatDate } from '@/lib/date';
import { APPROVED_LEAVE_STATUSES, leaveCategoryName } from '@/lib/leave-export';
import type { LeaveRequest, LeaveType, Profile, PublicHoliday } from '@/lib/types';

interface AdminLeaveCalendarProps {
  profiles: Profile[];
  leaveRequests: LeaveRequest[];
  leaveTypes: LeaveType[];
  publicHolidays: PublicHoliday[];
}

/** Used when a leave has no category (e.g. mandatory closure rows) or the category has no colour. */
const FALLBACK_COLOUR = 'var(--accent)';

/**
 * Admin-only month view of who is away, one row per active employee, each leave coloured by its
 * category. Unlike the shared home calendar, it names the leave type. Pending requests are shown
 * faded so the admin sees what they are about to approve.
 */
export function AdminLeaveCalendar({ profiles, leaveRequests, leaveTypes, publicHolidays }: AdminLeaveCalendarProps) {
  const [monthAnchor, setMonthAnchor] = useState(() => startOfMonth(new Date()));

  const days = useMemo(
    () => eachDayOfInterval({ start: monthAnchor, end: endOfMonth(monthAnchor) }).map(date => ({
      date,
      iso: format(date, 'yyyy-MM-dd'),
    })),
    [monthAnchor]
  );
  const monthFrom = days[0].iso;
  const monthTo = days[days.length - 1].iso;

  const employees = useMemo(
    () => profiles
      .filter(p => p.status === 'active')
      .sort((a, b) => a.last_name.localeCompare(b.last_name)),
    [profiles]
  );

  const leavesByProfile = useMemo(() => {
    const byProfile = new Map<string, LeaveRequest[]>();
    leaveRequests.forEach(r => {
      const shown = APPROVED_LEAVE_STATUSES.includes(r.status) || r.status === 'pending';
      if (!shown || r.end_date < monthFrom || r.start_date > monthTo) return;
      const list = byProfile.get(r.profile_id);
      if (list) {
        list.push(r);
      } else {
        byProfile.set(r.profile_id, [r]);
      }
    });
    return byProfile;
  }, [leaveRequests, monthFrom, monthTo]);

  const holidayByDate = useMemo(
    () => new Map(publicHolidays.map(h => [h.date, h.name_en || h.name_el])),
    [publicHolidays]
  );
  const typeById = useMemo(() => new Map(leaveTypes.map(t => [t.id, t])), [leaveTypes]);
  const usedTypes = useMemo(() => {
    const ids = new Set<string>();
    leavesByProfile.forEach(list => list.forEach(r => ids.add(r.leave_type_id)));
    return leaveTypes.filter(t => ids.has(t.id));
  }, [leavesByProfile, leaveTypes]);

  const today = new Date();

  return (
    <Card className="p-0 overflow-hidden border-slate-200/90 shadow-xs">
      <div className="flex items-center justify-between gap-4 p-4 border-b border-slate-200">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setMonthAnchor(addMonths(monthAnchor, -1))} aria-label="Previous month">
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span className="text-sm font-extrabold text-slate-800 min-w-[140px] text-center">{format(monthAnchor, 'MMMM yyyy')}</span>
          <Button variant="outline" size="sm" onClick={() => setMonthAnchor(addMonths(monthAnchor, 1))} aria-label="Next month">
            <ChevronRight className="w-4 h-4" />
          </Button>
          <Button variant="outline" size="sm" onClick={() => setMonthAnchor(startOfMonth(new Date()))}>Today</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 font-bold">
          {usedTypes.map(t => (
            <span key={t.id} className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: t.colour || FALLBACK_COLOUR }} />
              {t.name_en || t.name_el}
            </span>
          ))}
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm shrink-0 opacity-40 border border-dashed border-slate-500" style={{ backgroundColor: FALLBACK_COLOUR }} />
            Pending
          </span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-slate-50 border-b border-r border-slate-200 p-2 text-left font-extrabold text-slate-600 min-w-[180px]">Employee</th>
              {days.map(d => {
                const isWeekend = d.date.getDay() === 0 || d.date.getDay() === 6;
                return (
                  <th
                    key={d.iso}
                    title={holidayByDate.get(d.iso)}
                    className={`border-b border-r border-slate-200 p-1 font-bold text-[10px] min-w-[30px] ${
                      isSameDay(d.date, today) ? 'bg-cyan-50 text-cyan-800' : isWeekend || holidayByDate.has(d.iso) ? 'bg-slate-100 text-slate-400' : 'bg-slate-50 text-slate-600'
                    }`}
                  >
                    <div>{format(d.date, 'EEEEE')}</div>
                    <div>{format(d.date, 'd')}</div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {employees.length === 0 && (
              <tr>
                <td colSpan={days.length + 1} className="p-8 text-center text-slate-400 font-bold">No active employees.</td>
              </tr>
            )}
            {employees.map(p => {
              const leaves = leavesByProfile.get(p.id) ?? [];
              return (
                <tr key={p.id}>
                  <td className="sticky left-0 z-10 bg-white border-b border-r border-slate-200 p-2 font-extrabold text-slate-800 truncate">
                    {p.last_name} {p.first_name}
                  </td>
                  {days.map(d => {
                    const isWeekend = d.date.getDay() === 0 || d.date.getDay() === 6;
                    const leave = leaves.find(r => r.start_date <= d.iso && r.end_date >= d.iso);
                    const offDay = isWeekend || holidayByDate.has(d.iso);
                    return (
                      <td key={d.iso} className={`p-0 h-9 border-b border-r border-slate-200/60 ${offDay ? 'bg-slate-100/60' : 'bg-white'}`}>
                        {leave && (
                          <div
                            title={`${p.first_name} ${p.last_name}: ${leaveCategoryName(leave, leaveTypes)} (${formatDate(leave.start_date)} to ${formatDate(leave.end_date)}) · ${leave.status}`}
                            className={`h-6 mx-px rounded-sm ${leave.status === 'pending' ? 'opacity-40 border border-dashed border-slate-500' : ''}`}
                            style={{ backgroundColor: typeById.get(leave.leave_type_id)?.colour || FALLBACK_COLOUR }}
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
