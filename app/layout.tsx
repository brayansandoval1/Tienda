import type { Metadata } from 'next';
import './globals.css';
import NotificationProvider from '@/components/notifications/NotificationProvider';

export const metadata: Metadata = {
  title: 'RegaloLab | Regalos personalizados en 3D',
  description: 'Diseña regalos únicos, revísalos en 3D y pídelo en minutos.'
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body>
        <NotificationProvider>{children}</NotificationProvider>
      </body>
    </html>
  );
}
