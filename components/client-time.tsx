'use client';

import React, { useState, useEffect } from 'react';

// Fuso de Brasília — usar em `timeZone` quando a hora tem de ser a do
// escritório, não a do computador de quem olha (2026-12-04: chat interno).
export const BRASILIA_TIME_ZONE = 'America/Sao_Paulo';

export function ClientTime({
  date,
  showTime = true,
  showDate = false,
  timeZone,
}: {
  date: string | Date | undefined;
  showTime?: boolean;
  showDate?: boolean;
  /** Sem valor = fuso do computador (comportamento de sempre). */
  timeZone?: string;
}) {
  const [formatted, setFormatted] = useState<string>('');

  useEffect(() => {
    if (!date) return;
    const d = new Date(date);
    if (isNaN(d.getTime())) return;

    if (showTime && showDate) {
      setFormatted(d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone }));
    } else if (showTime) {
      setFormatted(d.toLocaleTimeString(timeZone ? 'pt-BR' : [], { hour: '2-digit', minute: '2-digit', timeZone }));
    } else {
      setFormatted(d.toLocaleDateString(timeZone ? 'pt-BR' : undefined, { timeZone }));
    }
  }, [date, showTime, showDate, timeZone]);

  return <>{formatted}</>;
}
