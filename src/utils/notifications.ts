export type AppNotificationType = 'success' | 'error' | 'info' | 'warning';

export type AppNotification = {
  title: string;
  message?: string;
  type?: AppNotificationType;
  duration?: number;
};

/** Publica un aviso global desde cualquier cliente de la aplicación. */
export function notify(notification: AppNotification) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<AppNotification>('app:notification', { detail: notification }));
}
