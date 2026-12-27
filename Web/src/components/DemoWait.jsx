import { useSyncExternalStore } from 'react';
import { isWaiting, subscribe } from '../api/demoWait';
import { Card, NoticeNote } from './ui';

export function DemoWait() {
  const waiting = useSyncExternalStore(subscribe, isWaiting);
  if (!waiting) return null;

  return (
    <Card className="vk-noprint" style={{
      position: 'fixed', zIndex: 55, left: 16,
      top: 'calc(var(--demo-banner-h) + 14px)',
      width: 'min(344px, 100% - 100px)', padding: '12px 14px',
      borderLeft: '3px solid var(--amber)'
    }}>
      <NoticeNote label="WAKING UP THE SERVER…" style={{ lineHeight: 1.5 }}>
        This demo runs on free hosting. After a break, startup can take about a minute.
      </NoticeNote>
    </Card>
  );
}
