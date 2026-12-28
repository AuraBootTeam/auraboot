import { useEffect, useState } from 'react';
import { useSmartText } from '~/utils/i18n';

type ChatComponent = typeof import('../components-internal/AuraBotChat').AuraBotChat;

/** Defer chat renderers until the panel is opened. Preserve drafts and attachments on collapse. */
export function PanelChat({ expanded }: { expanded: boolean }) {
  const text = useSmartText();
  const [Chat, setChat] = useState<ChatComponent | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!expanded || Chat || failed) return;
    let active = true;
    import('../components-internal/AuraBotChat').then(
      ({ AuraBotChat }) => {
        if (active) setChat(() => AuraBotChat);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [expanded, Chat, failed]);

  if (Chat) return <Chat />;
  if (!expanded) return null;
  return (
    <div role="status" className="p-4 text-sm">
      {failed ? (
        <button type="button" onClick={() => setFailed(false)}>
          {text({ 'zh-CN': '聊天加载失败，点击重试', 'en-US': 'Chat failed to load. Retry' })}
        </button>
      ) : (
        text({ 'zh-CN': '正在加载聊天…', 'en-US': 'Loading chat…' })
      )}
    </div>
  );
}
