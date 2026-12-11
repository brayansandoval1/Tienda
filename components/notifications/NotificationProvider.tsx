'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import type { AppNotification } from '@/src/utils/notifications';

type NotificationItem = AppNotification & { id: number; type: NonNullable<AppNotification['type']> };

const styles = {
  success: { icon: CheckCircle2, color: 'text-emerald-700', border: 'border-emerald-200' },
  error: { icon: XCircle, color: 'text-rose-700', border: 'border-rose-200' },
  warning: { icon: AlertTriangle, color: 'text-amber-700', border: 'border-amber-200' },
  info: { icon: Info, color: 'text-blue-700', border: 'border-blue-200' },
};

export default function NotificationProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const nextId = useRef(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const handleNotification = (event: Event) => {
      const detail = (event as CustomEvent<AppNotification>).detail;
      if (!detail?.title) return;
      const id = ++nextId.current;
      const item: NotificationItem = { ...detail, id, type: detail.type ?? 'info' };
      setItems((current) => [...current.slice(-3), item]);
      const timer = setTimeout(() => {
        setItems((current) => current.filter((notification) => notification.id !== id));
        timers.current.delete(id);
      }, Math.max(1800, detail.duration ?? 4200));
      timers.current.set(id, timer);
    };
    window.addEventListener('app:notification', handleNotification);
    return () => {
      window.removeEventListener('app:notification', handleNotification);
      timers.current.forEach(clearTimeout);
      timers.current.clear();
    };
  }, []);

  const dismiss = (id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setItems((current) => current.filter((item) => item.id !== id));
  };

  return <>
    {children}
    <div aria-live="polite" aria-relevant="additions removals" className="pointer-events-none fixed right-4 top-4 z-[300] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 sm:right-6 sm:top-6">
      {items.map((item) => {
        const style = styles[item.type];
        const Icon = style.icon;
        return <section key={item.id} role={item.type === 'error' ? 'alert' : 'status'} className={`pointer-events-auto flex items-start gap-3 rounded-2xl border ${style.border} bg-white/95 p-4 text-slate-800 shadow-xl shadow-slate-900/10 backdrop-blur transition-all`}>
          <Icon size={20} className={`mt-0.5 shrink-0 ${style.color}`} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{item.title}</p>
            {item.message && <p className="mt-1 text-sm leading-5 text-slate-600">{item.message}</p>}
          </div>
          <button type="button" onClick={() => dismiss(item.id)} aria-label="Cerrar aviso" className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X size={16} /></button>
        </section>;
      })}
    </div>
  </>;
}
